/**
 * `core.thread` (appendix A) and the thread of a `core.hole`. A cosmetic
 * thread changes no geometry: it is the feature's own output, data on the faces it threads (`PartResult.threads`), and the
 * faces keep their names. A modelled thread cuts the ISO 68-1 groove into
 * the body, and refuses a result that did not lose the groove's volume.
 */
import { OcctError, type ThreadGroove } from 'occt-wasm';
import {
  finest,
  startFeature,
  type EntityKey,
  type FeatureNamer,
  type NamedEntity,
  type ShapeKey,
  type ShapeRef,
  type SrcFact,
} from '@tweakcad/format';
import {
  FLAG,
  FeaturePause,
  LENGTH,
  TEXT,
  add,
  cross,
  dot,
  kv,
  norm,
  registerBuilder,
  scale,
  sub,
  unit,
  type BuildContext,
  type CosmeticThread,
  type Json,
  type V3,
} from '../context';
import { divide, madeHistory, namedBoolean, type Live } from '../operation';
import { entitiesOf } from '../references';
import { isInternalClass, TABLE_PRECISION, threadSize, type ThreadSize } from '../threadTable';

/** Lengths and diameters agree within this (mm). */
const TOLERANCE = 1e-6;

export interface ThreadSpec {
  standard: string;
  class: string;
  internal: boolean;
  size: ThreadSize;
  modelled: boolean;
  /** A left-handed thread; absent or false, right-handed. */
  leftHand?: boolean;
  /** How much smaller across a shaft's thread is made, or bigger a bore's (mm); 0 is the basic size. */
  clearance: number;
}

/** The diameters a thread is made at: the standard's, moved by its clearance, inwards on a shaft, outwards in a bore. */
export function madeSize(spec: ThreadSpec): { major: number; pitchDiameter: number; minor: number } {
  const d = spec.internal ? spec.clearance : -spec.clearance;
  const { major, pitchDiameter, minor } = spec.size;
  return { major: major + d, pitchDiameter: pitchDiameter + d, minor: minor + d };
}

/** An ISO size with its clearance, for messages: `M8`, or `M8 with 0.4 mm clearance`. */
function sizeText(spec: ThreadSpec): string {
  return spec.clearance > 0 ? `${spec.size.designation} with ${spec.clearance} mm clearance` : spec.size.designation;
}

const HAND = { type: 'choice', options: ['right', 'left'] } as const;

/** The standard, designation, class, modelled flag, hand and clearance of a thread, checked against the standard's table. */
export function threadSpec(ctx: BuildContext, t: Json): ThreadSpec {
  const { values } = ctx.ev;
  const standard = values.literal(t.standard, TEXT) as string;
  const cls = values.literal(t.class, TEXT) as string;
  const size = threadSize(standard, values.literal(t.designation, TEXT) as string);
  const leftHand = t.hand !== undefined && values.literal(t.hand, HAND) === 'left';
  const clearance = t.clearance === undefined ? 0 : values.number(t.clearance, LENGTH);
  if (!(clearance >= 0)) throw new FeaturePause('a thread clearance below zero is not allowed');
  return {
    standard,
    class: cls,
    internal: isInternalClass(cls),
    size,
    modelled: values.literal(t.modelled, FLAG) === true,
    leftHand,
    clearance,
  };
}

/** The x direction the kernel gives a frame made from its origin and z alone (OCCT's `gp_Ax3(P, V)`): angle 0 of a groove. */
export function kernelX(z: V3): V3 {
  const [a, b, c] = z;
  const [ax, bx, cx] = [Math.abs(a), Math.abs(b), Math.abs(c)];
  let x: V3;
  if (bx <= ax && bx <= cx) x = ax > cx ? [-c, 0, a] : [c, 0, -a];
  else if (ax <= bx && ax <= cx) x = bx > cx ? [0, -c, b] : [0, c, -b];
  else x = ax > bx ? [-b, a, 0] : [b, -a, 0];
  return unit(x);
}

/** The cylinder the faces share: its axis and radius. Pauses for faces that are not one coaxial cylinder. */
function cylinderOf(ctx: BuildContext, faces: readonly NamedEntity[]): { origin: V3; axis: V3; radius: number } {
  const { adapter } = ctx.ev;
  let found: { origin: V3; axis: V3; radius: number } | undefined;
  for (const face of faces) {
    const { surface } = adapter.faceGeometry(face.key);
    if (surface.kind !== 'cylinder') throw new FeaturePause('a threaded face is not cylindrical');
    const here = {
      origin: [...surface.origin] as V3,
      axis: unit([...surface.axis] as V3),
      radius: surface.radii[0] as number,
    };
    if (!found) {
      found = here;
      continue;
    }
    const off = sub(here.origin, found.origin);
    const across = norm(sub(off, scale(found.axis, dot(off, found.axis))));
    if (
      Math.abs(Math.abs(dot(here.axis, found.axis)) - 1) > 1e-9 ||
      across > TOLERANCE ||
      Math.abs(here.radius - found.radius) > TOLERANCE
    ) {
      throw new FeaturePause('the threaded faces are not one cylinder');
    }
  }
  if (!found) throw new FeaturePause('a thread has no face');
  return found;
}

/** The range the faces' vertices span along `axis` from `origin`. */
function axialRange(ctx: BuildContext, faces: readonly NamedEntity[], origin: V3, axis: V3): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const face of faces) {
    for (const p of ctx.ev.adapter.measures(face.key).vertices ?? []) {
      const t = dot(sub([...p] as V3, origin), axis);
      lo = Math.min(lo, t);
      hi = Math.max(hi, t);
    }
  }
  return [lo, hi];
}

/** Whether the faces are a hole's (their outward normal points at the axis) rather than a shaft's. */
function isHole(ctx: BuildContext, face: NamedEntity, origin: V3, axis: V3): boolean {
  const { adapter } = ctx.ev;
  const sample = adapter.samplePoint(face.key);
  if (sample === null) throw new FeaturePause('a threaded face has no sample point');
  const p = [...sample] as V3;
  const onAxis = add(origin, scale(axis, dot(sub(p, origin), axis)));
  const sign = adapter.side(add(onAxis, scale(sub(p, onAxis), 0.5)), face.key, 'normal');
  if (sign === null || sign === 0) throw new FeaturePause('a threaded face has no defined side');
  return sign === 1;
}

/** Where along the axis the groove's centre sits at angle 0, in pitches: off the seams a cylinder tends to have. */
const PHASE = 0.137;

/**
 * The groove of an ISO 68-1 thread in a cylinder of `radius`. The basic
 * profile's flanks run from the minor to the major radius, a flat of P/8
 * at the major one inside a nut and P/4 at the minor one on a bolt; a cylinder
 * between the two takes the part of the groove it reaches. A clearance moves
 * the whole profile by half of it, towards the axis on a bolt, away in a nut.
 */
export function grooveOf(spec: ThreadSpec, radius: number, length: number): ThreadGroove {
  const { pitch } = spec.size;
  const big = madeSize(spec).major / 2;
  const small = big - (5 * Math.sqrt(3) * pitch) / 16;
  if (spec.internal ? radius >= big - TOLERANCE : radius <= small + TOLERANCE)
    throw new FeaturePause(`an ${sizeText(spec)} thread has no groove in a face of diameter ${2 * radius} mm`);
  const across = (radius - small) / (big - small);
  const common = { pitch, length, coverRadius: radius, phase: PHASE * pitch };
  return spec.internal
    ? {
        ...common,
        rootRadius: big,
        rootHalfWidth: pitch / 16,
        coverHalfWidth: (3 * pitch) / 8 + across * (pitch / 16 - (3 * pitch) / 8),
      }
    : {
        ...common,
        rootRadius: small,
        rootHalfWidth: pitch / 8,
        coverHalfWidth: pitch / 8 + across * ((7 * pitch) / 16 - pitch / 8),
      };
}

/** The groove's volume: its trapezoid swept round its centroid, as many turns as its length holds. */
export function grooveVolume(g: ThreadGroove): number {
  const r = [g.coverRadius, g.rootRadius, g.rootRadius, g.coverRadius] as const;
  const z = [-g.coverHalfWidth, -g.rootHalfWidth, g.rootHalfWidth, g.coverHalfWidth] as const;
  let area = 0;
  let moment = 0;
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    const cross = (r[i] as number) * (z[j] as number) - (r[j] as number) * (z[i] as number);
    area += cross;
    moment += ((r[i] as number) + (r[j] as number)) * cross;
  }
  return Math.abs(area / 2) * 2 * Math.PI * (moment / (3 * area)) * (g.length / g.pitch);
}

/** What the kernel lists, in its order: the groove's strips, each in patches, then its two ends. */
const STRIPS = ['cover', 'flankLow', 'root', 'flankHigh'] as const;

function grooveOutputs(
  ctx: BuildContext,
  shape: ShapeRef,
  tag: string,
  piece: number,
): { entity: ShapeKey; role: string; src: SrcFact[] }[] {
  const { adapter } = ctx.ev;
  const from: SrcFact[] = piece === 0 ? [{ id: tag }] : [{ id: tag }, { index: piece }];
  const ends = ['start', 'end'];
  let strip = -1;
  let index = 0;
  let last: string | undefined;
  return adapter.topology(shape).faces.map((entity) => {
    const surface = adapter.surfaceKind(entity);
    if (surface === 'plane') return { entity, role: ends.shift() as string, src: from };
    if (surface !== last) {
      strip += 1;
      index = 0;
      last = surface;
    }
    return { entity, role: STRIPS[strip] as string, src: [...from, { index: index++ }] };
  });
}

/** A thread's place on its cylinder, as `CosmeticThread` gives it. */
export interface ThreadRun {
  start: V3;
  direction: V3;
  length: number;
  radius: number;
}

/**
 * The groove of `run` cut out of `body`, named as steps of `namer`. A cut
 * the kernel refuses, or one that leaves an invalid solid, pauses.
 */
export function cutThread(
  ctx: BuildContext,
  namer: FeatureNamer,
  body: Live,
  spec: ThreadSpec,
  run: ThreadRun,
  tag: string,
  piece = 0,
): Live {
  const { kernel: k, adapter } = ctx.ev;
  // A face past the crest the clearance gives (a shaft wider than it, a bore narrower) is turned to the crest
  // first; one within a table's last digit of it (a bore at the tabulated minor diameter) is at the crest.
  const made = madeSize(spec);
  const crest = (spec.internal ? made.minor : made.major) / 2;
  const off = TABLE_PRECISION / 2;
  const turn = spec.internal ? run.radius < crest - off : run.radius > crest + off;
  const from = turn ? turned(ctx, namer, body, run, crest, spec.internal, tag, piece) : body;
  const groove = grooveOf(spec, turn ? crest : run.radius, run.length);
  const [ox, oy, oz] = run.start;
  const [dx, dy, dz] = run.direction;
  try {
    const right = k.threadGroove({ x: ox, y: oy, z: oz }, { x: dx, y: dy, z: dz }, groove);
    // A left-handed groove is the right-handed one reflected in a plane through the axis, the one holding angle 0, so it starts as the right-handed one does.
    const handle = spec.leftHand
      ? k.mirror(right, { x: ox, y: oy, z: oz }, kv(cross(run.direction, kernelX(run.direction))))
      : right;
    if (handle !== right) k.release(right);
    const shape = adapter.addShape(handle, `thread:${tag}:${piece}`);
    const outputs = grooveOutputs(ctx, shape, tag, piece);
    namer.step(madeHistory(ctx, shape), { outputs, dividers: [] });
    // Telling each piece of the cylinder from every face of a long groove costs more than the cut.
    const flank = outputs
      .filter((o) => o.role === 'flankLow')
      .map((o) => o.entity)
      .slice(0, 2);
    const { live } = namedBoolean(ctx, namer, 'cut', from, { shape, handle }, 'tool', flank);
    if (!k.isValid(live.handle)) throw new FeaturePause('the kernel could not cut this thread into the body');
    return live;
  } catch (e) {
    if (e instanceof OcctError)
      throw new FeaturePause(`the kernel could not cut this thread into the body: ${e.message}`);
    throw e;
  }
}

/**
 * `body` with the run's cylinder turned to `crest`: the ring between the
 * face and the crest cut away along the run (a solid cylinder of the crest's
 * radius in a bore). The crest's cylinder is named `crest`, the tool's other
 * faces `shoulder` (a ring left where a partial thread ends), as steps of `namer`.
 */
function turned(
  ctx: BuildContext,
  namer: FeatureNamer,
  body: Live,
  run: ThreadRun,
  crest: number,
  internal: boolean,
  tag: string,
  piece: number,
): Live {
  const { kernel: k, adapter } = ctx.ev;
  const local = internal
    ? k.makeCylinder(crest, run.length)
    : (() => {
        // Out past the face by the depth turned, in the air around the shaft.
        const outer = k.makeCylinder(2 * run.radius - crest, run.length);
        const inner = k.makeCylinder(crest, run.length);
        const ring = k.cut(outer, inner);
        k.release(outer);
        k.release(inner);
        return ring;
      })();
  const z = run.direction;
  const x = kernelX(z);
  const y = cross(z, x);
  const [ox, oy, oz] = run.start;
  const handle = k.transform(local, [x[0], y[0], z[0], ox, x[1], y[1], z[1], oy, x[2], y[2], z[2], oz]);
  k.release(local);
  const shape = adapter.addShape(handle, `turn:${tag}:${piece}`);
  const from: SrcFact[] = piece === 0 ? [{ id: tag }] : [{ id: tag }, { index: piece }];
  const outputs = adapter.topology(shape).faces.map((entity) => {
    const surface = adapter.faceGeometry(entity).surface;
    const onCrest = surface.kind === 'cylinder' && Math.abs((surface.radii[0] as number) - crest) < 1e-6;
    return { entity, role: onCrest ? 'crest' : 'shoulder', src: from };
  });
  namer.step(madeHistory(ctx, shape), { outputs, dividers: [] });
  try {
    const { live } = namedBoolean(ctx, namer, 'cut', body, { shape, handle }, 'tool');
    if (!k.isValid(live.handle)) throw new FeaturePause('the kernel could not turn the face to the thread');
    return live;
  } catch (e) {
    if (e instanceof OcctError)
      throw new FeaturePause(`the kernel could not turn the face to the thread: ${e.message}`);
    throw e;
  }
}

/** The body holding `face`, as a shape of its own. */
export function bodyOf(ctx: BuildContext, namer: FeatureNamer, face: NamedEntity): Live {
  const { part, ev } = ctx;
  const solids = ev.adapter.topology(face.body).solids;
  if (solids.length > 1) {
    const holder = solids.find((s) => s.faces.includes(face.key));
    const live = holder && divide(ctx, namer, face.body).get(holder.solid);
    if (!live) throw new FeaturePause('a threaded face is not on a solid');
    return live;
  }
  const handle = part.shapes.get(face.body);
  if (handle === undefined) throw new FeaturePause('a threaded face is not on a live body');
  return { shape: face.body, handle };
}

/** Puts what `cuts` made of each body back in the part, and finishes the feature's names. */
export function finishThreads(ctx: BuildContext, namer: FeatureNamer, cuts: ReadonlyMap<ShapeRef, Live>): void {
  const { part, ev } = ctx;
  const outcomes = [...cuts].flatMap(([from, live]) => {
    part.shapes.delete(from);
    const { solids } = ev.adapter.topology(live.shape);
    if (solids.length > 0) part.shapes.set(live.shape, live.handle);
    return solids.map((s) => ({ solid: s.solid, from: { carry: [from] } }));
  });
  part.state = namer.finish(outcomes);
}

const round = (mm: number): number => Math.round(mm * 1000) / 1000;

const keyOf = (e: NamedEntity): EntityKey => ({ hash: finest(e.ladder), branch: e.branch });

/**
 * A cosmetic thread on `faces`, which must be one cylinder of the size's
 * diameter range and of the class's kind (a capital class in a hole).
 * `from` gives where a partial thread starts; the whole faces otherwise.
 */
export function cosmeticThread(
  ctx: BuildContext,
  spec: ThreadSpec,
  faces: readonly NamedEntity[],
  partial?: { length: number; from: V3 },
): CosmeticThread {
  // A face is sized as the standard sizes it; a clearance turns it to the crest it gives.
  const basic = madeSize({ ...spec, clearance: 0 });
  const cylinder = cylinderOf(ctx, faces);
  const diameter = 2 * cylinder.radius;
  // Outside the range by more than a table's last digit, the diameter rounds to a value other than the limit's.
  if (diameter < basic.minor - TABLE_PRECISION || diameter > basic.major + TABLE_PRECISION) {
    throw new FeaturePause(
      `an ${spec.size.designation} thread fits a face of diameter ${round(basic.minor)} to ${round(basic.major)} mm, not ${round(diameter)} mm`,
    );
  }
  const hole = isHole(ctx, faces[0] as NamedEntity, cylinder.origin, cylinder.axis);
  if (hole !== spec.internal) {
    throw new FeaturePause(
      hole
        ? `class ${spec.class} is for a shaft's thread, and the face is a hole`
        : `class ${spec.class} is for a hole's thread, and the face is a shaft`,
    );
  }
  const [lo, hi] = axialRange(ctx, faces, cylinder.origin, cylinder.axis);
  if (!(hi > lo)) throw new FeaturePause('a threaded face has no length along its axis');
  if (!partial)
    return threadRecord(spec, faces, add(cylinder.origin, scale(cylinder.axis, lo)), cylinder.axis, hi - lo);
  const t = dot(sub(partial.from, cylinder.origin), cylinder.axis);
  const atLo = Math.abs(t - lo) <= TOLERANCE;
  if (!atLo && Math.abs(t - hi) > TOLERANCE) throw new FeaturePause('a thread starts at an end of its faces');
  if (partial.length <= 0 || partial.length > hi - lo + TOLERANCE)
    throw new FeaturePause('the thread is longer than its faces or has no length');
  return atLo
    ? threadRecord(spec, faces, add(cylinder.origin, scale(cylinder.axis, lo)), cylinder.axis, partial.length)
    : threadRecord(
        spec,
        faces,
        add(cylinder.origin, scale(cylinder.axis, hi)),
        scale(cylinder.axis, -1),
        partial.length,
      );
}

/**
 * A hole's thread on its bore, the whole length of the bore from where it
 * starts along `axis`, the hole's direction into the material. Never pauses.
 */
export function boreThread(
  ctx: BuildContext,
  spec: ThreadSpec,
  bores: readonly NamedEntity[],
  at: V3,
  axis: V3,
): CosmeticThread {
  const [lo, hi] = axialRange(ctx, bores, at, axis);
  return threadRecord(spec, bores, add(at, scale(axis, lo)), axis, Math.max(hi - lo, 0));
}

function threadRecord(
  spec: ThreadSpec,
  faces: readonly NamedEntity[],
  start: V3,
  direction: V3,
  length: number,
): CosmeticThread {
  const { size } = spec;
  const { major, pitchDiameter, minor } = madeSize(spec);
  return {
    faces: faces.map(keyOf),
    standard: spec.standard,
    designation: size.designation,
    class: spec.class,
    internal: spec.internal,
    pitch: size.pitch,
    major,
    pitchDiameter,
    minor,
    start,
    direction,
    length,
    ...(spec.leftHand ? { hand: 'left' as const } : {}),
  };
}

function resolved(ctx: BuildContext, ref: Json, what: string): NamedEntity[] {
  if ('inContext' in ref) throw new FeaturePause(`${what} lies in another part`);
  return entitiesOf(ctx, ref, what);
}

/** Where a partial thread starts: the centre of a circular edge of one of its faces. */
function startOf(ctx: BuildContext, ref: Json, faces: readonly NamedEntity[]): V3 {
  const { adapter } = ctx.ev;
  const [edge, ...more] = resolved(ctx, ref, 'the edge a thread starts at');
  if (!edge || more.length > 0 || edge.kind !== 'edge') throw new FeaturePause('a thread starts at one edge');
  const keys = new Set<ShapeKey>(faces.map((f) => f.key));
  const bounds = adapter
    .topology(edge.body)
    .edges.find((e) => e.edge === edge.key)
    ?.faces.some((f) => keys.has(f.face));
  if (!bounds) throw new FeaturePause('the edge a thread starts at does not bound a threaded face');
  const { curve } = adapter.edgeGeometry(edge.key);
  if (curve.kind !== 'circle') throw new FeaturePause('the edge a thread starts at is not a circle');
  return [...curve.center] as V3;
}

registerBuilder('core.thread', (ctx) => {
  const { inputs, id, ordinal, part } = ctx;
  const { adapter, names, values } = ctx.ev;
  const spec = threadSpec(ctx, inputs);
  const faces = ((inputs.faces as Json).set as Json[]).flatMap((ref) => resolved(ctx, ref, 'a threaded face'));
  if (faces.some((f) => f.kind !== 'face')) throw new FeaturePause('a threaded entity is not a face');
  const length = inputs.length as Json;
  const partial =
    'distance' in length
      ? {
          length: values.number((length.distance as Json).d, LENGTH),
          from: startOf(ctx, (length.distance as Json).from as Json, faces),
        }
      : undefined;
  const thread = cosmeticThread(ctx, spec, faces, partial);
  if (!spec.modelled) {
    part.threads.set(id, [thread]);
    return;
  }
  const namer = startFeature(part.state, { feature: id, ordinal }, adapter, names);
  const body = bodyOf(ctx, namer, faces[0] as NamedEntity);
  const live = cutThread(ctx, namer, body, spec, { ...thread, radius: cylinderOf(ctx, faces).radius }, id);
  finishThreads(ctx, namer, new Map([[body.shape, live]]));
});
