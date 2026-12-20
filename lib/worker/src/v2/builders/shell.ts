/**
 * `core.shell` (appendix A): each body hollowed through its removed faces,
 * or, with none removed, closed around a sealed void. A wall offset into the
 * body is named `inner` after the face it offsets; with `outside` the offset
 * walls are `inner` too, and with `both` each wall offset out carries on the
 * name of the original face it was offset from. A rim is named after the face
 * removed.
 *
 * A body with an opening is one kernel shell per side. A shell on both sides
 * fuses the inside shell and the outside shell, which meet on the original
 * faces. A closed body is its offset solid less the solid offset the other
 * way: its own faces, or the outside offset, and the void inside it.
 */
import { BooleanOp, JoinType, OcctError, type EvolutionData, type Ray, type RayHit } from 'occt-wasm';
import {
  startFeature,
  type BodyOutcome,
  type FeatureNamer,
  type NamedEntity,
  type OperationHistory,
  type ShapeKey,
  type ShapeRef,
  type SrcFact,
} from '@tweakcad/format';
import { HASH_BOUND } from '@tweakcad/kernel/src/namingAdapter.ts';
import { FeaturePause, LENGTH, registerBuilder, type BuildContext, type Json } from '../context';
import { entitiesOf } from '../references';
import { liveBodies, REFINE_ANGLE, volumeOf, type Live } from '../operation';

const DIRECTION = { type: 'choice', options: ['inside', 'outside', 'both'] } as const;

/** Modelling tolerance of the offset surfaces. */
const TOLERANCE = 1e-3;

/** Volumes that should add up exactly agree to this fraction. */
const VOLUME_MATCH = 1e-6;

/** Wall thicknesses on each side of the original faces; 0 on a side that has no wall. */
interface Walls {
  inside: number;
  outside: number;
}

type Output = { entity: ShapeKey; role: string; src: SrcFact[] };

function resolvedSet(ctx: BuildContext, set: Json, what: string): NamedEntity[] {
  return (set.set as Json[]).flatMap((ref) => {
    if ('inContext' in ref) throw new FeaturePause(`${what} lies in another part`);
    return entitiesOf(ctx, ref, what);
  });
}

/** The kernel's refusal of a result it built but found not to be a valid solid. */
const NOT_VALID = /the result is not a valid solid/;

/**
 * A kernel call; a kernel failure pauses the feature, naming the face it fails at where `at` finds
 * one (`failureAt`); otherwise the kernel could not build this shell, whatever its message says of
 * the depth.
 */
function kernel(call: () => EvolutionData, at?: () => FeaturePause | undefined): EvolutionData {
  try {
    return call();
  } catch (e) {
    if (e instanceof OcctError) {
      const pause = at?.();
      if (pause) throw pause;
      if (NOT_VALID.test(e.message)) throw new FeaturePause(CANNOT);
      throw new FeaturePause('the kernel cannot shell this body at this thickness');
    }
    throw e;
  }
}

const CANNOT = 'the kernel cannot build a valid shell of this body';

/** The pause of a shell too thick for its body, naming the face too tight for it. */
function tooThick(face: ShapeKey): FeaturePause {
  return new FeaturePause('the shell is too thick for this body', [face]);
}

/**
 * The pause of a result the kernel returned but that is not valid or not hollowed: the one
 * `failureAt` found, otherwise one the kernel could not build.
 */
function refused(pause: FeaturePause | undefined): FeaturePause {
  return pause ?? new FeaturePause(CANNOT);
}

/** Points sampled each way over a face's parameter range, its bounds included. */
const SAMPLES = 9;

/**
 * The first of `faces` that bends tighter than `depth` on the side its offset goes: offset into
 * the body (`inward`), a face curving round the material with a radius of at most the depth;
 * offset out, one curving away from it. The curvatures are sampled on a SAMPLES x SAMPLES grid of
 * the face's parameter range, points off the face left out. That is exact for planes, cylinders,
 * spheres and cones (the bounds hold a cone's tightest point) and for a torus's tube; on another
 * surface a bend tighter than the depth between two samples goes unseen, and the shell then
 * pauses as one the kernel could not build.
 */
function tightFace(
  ctx: BuildContext,
  faces: readonly ShapeKey[],
  depth: number,
  inward: boolean,
): ShapeKey | undefined {
  const { kernel: k, adapter } = ctx.ev;
  for (const face of faces) {
    const h = adapter.handleOf(face);
    if (k.surfaceType(h) === 'plane') continue;
    // Curvature follows the surface's own normal; a reversed face's outward normal is its opposite.
    const flip = k.shapeOrientation(h) === 'reversed';
    const b = k.uvBounds(h);
    for (let i = 0; i < SAMPLES; i++) {
      for (let j = 0; j < SAMPLES; j++) {
        const u = b.uMin + ((b.uMax - b.uMin) * i) / (SAMPLES - 1);
        const v = b.vMin + ((b.vMax - b.vMin) * j) / (SAMPLES - 1);
        if (k.classifyPointOnFace(h, u, v) === 'out') continue;
        let c;
        try {
          c = k.surfaceCurvature(h, u, v);
        } catch (e) {
          if (e instanceof OcctError) continue;
          throw e;
        }
        // Against the outward normal, a negative curvature bends round the material.
        const [low, high] = flip ? [-c.max, -c.min] : [c.min, c.max];
        if (inward ? low * depth <= -1 : high * depth >= 1) return face;
      }
    }
  }
  return undefined;
}

/**
 * The first of `faces` whose wall meets another within `depth`: a ray from the face along its
 * normal, into the body when the walls go in (`inward`) and out of it when they go out, reaches
 * another face of `body` within twice the depth, or one of the faces removed (`opened`) within
 * the depth, as no wall grows from those. A face reaching itself is left to `tightFace`: across a
 * round wall that is its curvature, and towards a point (a cone's tip) its walls close up as they
 * should. `everywhere`: every ray meets a wall, itself included, so no void is left. Rays start at
 * the centres of a SAMPLES x SAMPLES grid of each face's parameter range, points off the face left
 * out.
 */
function meetingFace(
  ctx: BuildContext,
  body: Live,
  faces: readonly ShapeKey[],
  opened: readonly ShapeKey[],
  depth: number,
  inward: boolean,
): { face: ShapeKey; everywhere: boolean } | undefined {
  const { kernel: k, adapter } = ctx.ev;
  const open = new Set(opened.flatMap((f) => k.subShapesIndexed(body.handle, adapter.handleOf(f), 'face')));
  const reach = 2 * depth + 2 * TOLERANCE;
  const sense = inward ? -1 : 1;
  const rays: Ray[] = [];
  const from: { face: ShapeKey; index: number }[] = [];
  for (const face of faces) {
    const h = adapter.handleOf(face);
    const index = k.subShapesIndexed(body.handle, h, 'face')[0] ?? -1;
    const b = k.uvBounds(h);
    for (let i = 0; i < SAMPLES; i++) {
      for (let j = 0; j < SAMPLES; j++) {
        const u = b.uMin + ((b.uMax - b.uMin) * (i + 0.5)) / SAMPLES;
        const v = b.vMin + ((b.vMax - b.vMin) * (j + 0.5)) / SAMPLES;
        if (k.classifyPointOnFace(h, u, v) === 'out') continue;
        const p = k.pointOnSurface(h, u, v);
        // The normal of a face of a solid points out of it.
        const n = k.surfaceNormal(h, u, v);
        // Each ray starts a tolerance off its face, so the face itself is not the first one it crosses.
        rays.push({
          origin: {
            x: p.x + sense * TOLERANCE * n.x,
            y: p.y + sense * TOLERANCE * n.y,
            z: p.z + sense * TOLERANCE * n.z,
          },
          direction: { x: sense * reach * n.x, y: sense * reach * n.y, z: sense * reach * n.z },
        });
        from.push({ face, index });
      }
    }
  }
  const hits = rays.length === 0 ? [] : k.castRays(body.handle, rays, TOLERANCE);
  const within = (hit: RayHit | null): hit is RayHit =>
    hit !== null && hit.distance + TOLERANCE <= (open.has(hit.face) ? depth + 2 * TOLERANCE : reach);
  const meets = hits.findIndex((hit, i) => within(hit) && hit.face !== from[i]?.index);
  const first = from[meets];
  return first && { face: first.face, everywhere: hits.every(within) };
}

/**
 * The faces of `faces` whose wall the walls beside it take up whole: at every sample of the face,
 * the point `depth` along its normal, where its wall's surface would lie (into the body when the
 * walls go in, `inward`, out of it when they go out), is no farther than the depth from another of
 * `faces`, so it lies in that face's wall. A nose thinner than twice the depth between two faces
 * meeting at an acute edge loses its own wall that way. Samples are the centres of a SAMPLES x
 * SAMPLES grid of each face's parameter range, points off the face left out. A lone face has no
 * other wall to take its own up.
 */
function vanishingFaces(ctx: BuildContext, faces: readonly ShapeKey[], depth: number, inward: boolean): ShapeKey[] {
  if (faces.length < 2) return [];
  const { kernel: k, adapter } = ctx.ev;
  const sense = inward ? -1 : 1;
  return faces.filter((face) => {
    const h = adapter.handleOf(face);
    const others = k.makeCompound(faces.filter((f) => f !== face).map((f) => adapter.handleOf(f)));
    const b = k.uvBounds(h);
    let samples = 0;
    let taken = 0;
    try {
      for (let i = 0; i < SAMPLES && taken === samples; i++) {
        for (let j = 0; j < SAMPLES && taken === samples; j++) {
          const u = b.uMin + ((b.uMax - b.uMin) * (i + 0.5)) / SAMPLES;
          const v = b.vMin + ((b.vMax - b.vMin) * (j + 0.5)) / SAMPLES;
          if (k.classifyPointOnFace(h, u, v) === 'out') continue;
          const p = k.pointOnSurface(h, u, v);
          const n = k.surfaceNormal(h, u, v);
          const at = k.makeVertex(p.x + sense * depth * n.x, p.y + sense * depth * n.y, p.z + sense * depth * n.z);
          samples += 1;
          if (k.distanceBetween(at, others) <= depth + TOLERANCE) taken += 1;
          k.release(at);
        }
      }
    } finally {
      k.release(others);
    }
    return samples > 0 && taken === samples;
  });
}

/**
 * Why a shell `depth` deep fails on `faces`, naming the face. It is too thick where a face bends
 * tighter than the depth, its wall turned inside out, and where the walls take up the whole body,
 * leaving no void: every face's wall taken up by the others' (`vanishingFaces`), or every ray
 * meeting a wall (`meetingFace`). Where they take up only a part thinner than twice the depth, a
 * shell fills that part, and the kernel cannot: the face whose wall vanishes is named, otherwise
 * the first one whose walls meet another's. Failing all those, the first face the kernel cannot
 * offset on its own (`unoffsetFace`).
 */
function failureAt(
  ctx: BuildContext,
  body: Live,
  faces: readonly ShapeKey[],
  opened: readonly ShapeKey[],
  depth: number,
  inward: boolean,
): FeaturePause | undefined {
  const tight = tightFace(ctx, faces, depth, inward);
  if (tight !== undefined) return tooThick(tight);
  const vanishing = vanishingFaces(ctx, faces, depth, inward);
  const [first] = vanishing;
  if (first !== undefined)
    return vanishing.length === faces.length ? tooThick(first) : new FeaturePause(WALLS_MEET, [first]);
  const meets = meetingFace(ctx, body, faces, opened, depth, inward);
  if (meets !== undefined) return meets.everywhere ? tooThick(meets.face) : new FeaturePause(WALLS_MEET, [meets.face]);
  const unbuilt = unoffsetFace(ctx, body, faces, depth, inward);
  return unbuilt === undefined ? undefined : new FeaturePause(noOffset(ctx, unbuilt), [unbuilt]);
}

/** The words a pause names a face's surface with. */
const SURFACE_WORDS: Readonly<Record<string, string>> = {
  plane: 'flat',
  cylinder: 'cylindrical',
  cone: 'conical',
  sphere: 'spherical',
  torus: 'toroidal',
};

/** The pause of a face the kernel cannot offset, naming its surface; the pause's entity draws it red. */
function noOffset(ctx: BuildContext, face: ShapeKey): string {
  const surface = ctx.ev.adapter.measures(face).surface;
  const kind = (typeof surface === 'string' ? SURFACE_WORDS[surface] : undefined) ?? 'curved';
  return `the kernel cannot offset the ${kind} face drawn red into a wall`;
}

/**
 * The first of `faces` the kernel cannot offset `depth` on its own (`offsetFaces`: the face moved
 * along its normal, into the body when the walls go in, and the faces around it extended to meet
 * it). A shell that fails with no face too tight and no walls meeting fails at such a face. Curved
 * faces are tried first; the kernel offsets a plane exactly. Each try is a kernel offset, so this
 * runs only once the shell has failed.
 */
function unoffsetFace(
  ctx: BuildContext,
  body: Live,
  faces: readonly ShapeKey[],
  depth: number,
  inward: boolean,
): ShapeKey | undefined {
  const { kernel: k, adapter } = ctx.ev;
  const planar = (f: ShapeKey) => k.surfaceType(adapter.handleOf(f)) === 'plane';
  for (const face of [...faces.filter((f) => !planar(f)), ...faces.filter(planar)]) {
    try {
      k.release(k.offsetFaces(body.handle, adapter.handleOf(face), inward ? -depth : depth, TOLERANCE));
    } catch (e) {
      if (e instanceof OcctError) return face;
      throw e;
    }
  }
  return undefined;
}

const WALLS_MEET = 'the kernel cannot shell this body where its walls meet, in a part thinner than twice the thickness';

const NO_WALL = 'the kernel cannot shell this body: it left a face with no wall';

/** What a step's walls are checked against: how deep they lie, which way, and the faces that should get one. */
interface WallCheck {
  depth: number;
  inward: boolean;
  /** The faces offset: all but the ones removed. */
  faces: readonly ShapeKey[];
  /** Why the kernel would fail on them (`failureAt`), for a face left with no wall. */
  failure: () => FeaturePause | undefined;
}

/**
 * Pauses where a face that is offset got no wall, unless the walls beside it take its wall up
 * whole (`vanishingFaces`), as in a part thinner than twice the depth, which the shell fills: the
 * kernel can return a valid solid with part of the body left unhollowed, as a threaded neck closed
 * under its shoulder. The pause is the one `failureAt` finds, otherwise one naming that face.
 * Pauses too where a wall offset from a face does not lie `depth` from it and that face bends
 * tighter than the depth on the side the walls move to (`tightFace`): there the kernel turns the
 * wall inside out (a cylinder of radius 10 offset in by 15 comes back as one of radius 5, facing
 * the wrong way) or leaves it hair-thin, and the solid still checks valid. Elsewhere a wall off
 * the depth is the kernel's approximation of the offset surface, a few hundredths of a millimetre
 * on a freeform face, and stands.
 */
function checkWalls(ctx: BuildContext, history: OperationHistory, check: WallCheck): void {
  const { kernel: k, adapter } = ctx.ev;
  const { depth, inward } = check;
  const bare = check.faces.filter((f) => !(history.facesFromFace.get(f)?.length ?? 0));
  if (bare.length > 0) {
    const taken = new Set(vanishingFaces(ctx, check.faces, depth, inward));
    const [first] = bare.filter((f) => !taken.has(f));
    if (first !== undefined) throw check.failure() ?? new FeaturePause(NO_WALL, [first]);
  }
  const tolerance = 2 * TOLERANCE + 1e-6 * depth;
  for (const [face, walls] of history.facesFromFace) {
    const from = adapter.handleOf(face);
    const off = walls.some((wall) => Math.abs(k.distanceBetween(adapter.handleOf(wall), from) - depth) > tolerance);
    if (off && tightFace(ctx, [face], depth, inward) !== undefined) throw tooThick(face);
  }
}

const near = (a: number, b: number, scale: number) => Math.abs(a - b) <= VOLUME_MATCH * scale;

/** The volume of a valid solid; null for a result the kernel did not make whole. */
function soundVolume(ctx: BuildContext, handle: Live['handle']): number | null {
  const { kernel: k } = ctx.ev;
  try {
    return k.isValid(handle) ? volumeOf(ctx, handle) : null;
  } catch (e) {
    if (e instanceof OcctError) return null;
    throw e;
  }
}

/** The new faces each input face generated, under `role`, named after it. */
function offsetWalls(history: OperationHistory, role: string): Output[] {
  const out: Output[] = [];
  for (const [face, walls] of history.facesFromFace)
    for (const entity of walls) out.push({ entity, role, src: [{ entity: face }] });
  return out;
}

/** The rims an opened face left, each named after it; `rims` learns which removed face each came from. */
function rimsOf(history: OperationHistory, opened: readonly ShapeKey[], rims: Map<ShapeKey, ShapeKey>): Output[] {
  const out: Output[] = [];
  for (const face of opened) {
    for (const entity of history.faces.modified.get(face) ?? []) {
      out.push({ entity, role: 'rim', src: [{ entity: face }] });
      rims.set(entity, face);
    }
  }
  return out;
}

type Continued = { entity: ShapeKey; from: ShapeKey };

/**
 * One kernel step, named; the shell's body stays in the names until a step takes it as its
 * target. A step that offsets faces (`walls`) has its walls checked first (`checkWalls`).
 */
function step(
  ctx: BuildContext,
  namer: FeatureNamer,
  evolution: EvolutionData,
  inputs: OperationHistory['inputs'],
  outputs: (h: OperationHistory) => Output[],
  continued?: (h: OperationHistory) => Continued[],
  walls?: WallCheck,
): Live {
  const history = ctx.ev.adapter.history(evolution, inputs);
  if (walls) checkWalls(ctx, history, walls);
  namer.step(history, {
    outputs: outputs(history),
    dividers: [],
    ...(continued ? { continued: continued(history) } : {}),
  });
  return { shape: history.result, handle: evolution.result };
}

/** A body hollowed through its opened faces, on one side or both. */
function opened(ctx: BuildContext, namer: FeatureNamer, body: Live, faces: readonly ShapeKey[], walls: Walls): Live {
  const { kernel: k, adapter } = ctx.ev;
  const call = (thickness: number) => () =>
    k.shellWithHistory(
      body.handle,
      faces.map((f) => adapter.handleOf(f)),
      thickness,
      TOLERANCE,
      adapter.faceHashes([body.shape]),
      HASH_BOUND,
      JoinType.Intersection,
    );
  // The faces the shell offsets: all but the ones it removes.
  const offsetFaces = adapter.topology(body.shape).faces.filter((f) => !faces.includes(f));
  const shell = (thickness: number) =>
    kernel(call(thickness), () => failureAt(ctx, body, offsetFaces, faces, Math.abs(thickness), thickness > 0));
  const volume = volumeOf(ctx, body.handle);
  const wallsOf = (depth: number, inward: boolean): WallCheck => ({
    depth,
    inward,
    faces: offsetFaces,
    failure: () => failureAt(ctx, body, offsetFaces, faces, depth, inward),
  });
  const rims = new Map<ShapeKey, ShapeKey>();
  let inside: EvolutionData | null = null;
  if (walls.inside > 0) {
    inside = shell(walls.inside);
    // A result that is not valid, or the body unhollowed, is refused here too.
    if ((soundVolume(ctx, inside.result) ?? volume) >= volume)
      throw refused(failureAt(ctx, body, offsetFaces, faces, walls.inside, true));
  }
  const outside = walls.outside > 0 ? shell(-walls.outside) : null;
  if (outside && soundVolume(ctx, outside.result) === null)
    throw refused(failureAt(ctx, body, offsetFaces, faces, walls.outside, false));
  if (!outside || !inside) {
    const only = (inside ?? outside) as EvolutionData;
    return step(
      ctx,
      namer,
      only,
      [{ shape: body.shape, use: 'target' }],
      (h) => [...offsetWalls(h, 'inner'), ...rimsOf(h, faces, rims)],
      undefined,
      inside ? wallsOf(walls.inside, true) : wallsOf(walls.outside, false),
    );
  }

  const a = step(
    ctx,
    namer,
    inside,
    [{ shape: body.shape, use: 'tool' }],
    (h) => [...offsetWalls(h, 'inner'), ...rimsOf(h, faces, rims)],
    undefined,
    wallsOf(walls.inside, true),
  );
  // The walls offset out are left unnamed here: once the fuse takes the original faces away, each carries on the one it was offset from.
  const outerWalls: { original: ShapeKey; walls: readonly ShapeKey[] }[] = [];
  const b = step(
    ctx,
    namer,
    outside,
    [{ shape: body.shape, use: 'target' }],
    (h) => {
      const kept = new Set(h.faces.kept);
      for (const [face, walls] of h.facesFromFace) {
        for (const original of kept.has(face) ? [face] : (h.faces.modified.get(face) ?? []))
          outerWalls.push({ original, walls });
      }
      return rimsOf(h, faces, rims);
    },
    undefined,
    wallsOf(walls.outside, false),
  );
  const fused = kernel(() =>
    k.booleanOp(BooleanOp.Fuse, [a.handle], [b.handle], {
      simplifyAngularTolerance: REFINE_ANGLE,
      inputFaceHashes: adapter.faceHashes([a.shape, b.shape]),
      hashUpperBound: HASH_BOUND,
    }),
  );
  const [va, vb] = [volumeOf(ctx, a.handle), volumeOf(ctx, b.handle)];
  const vf = soundVolume(ctx, fused.result);
  if (vf === null || !near(vf, va + vb, va + vb))
    throw new FeaturePause('the kernel cannot shell this body at this thickness');
  // The two rims of an opening lie in one plane and become one face, named after the face removed.
  return step(
    ctx,
    namer,
    fused,
    [
      { shape: a.shape, use: 'target' },
      { shape: b.shape, use: 'tool' },
    ],
    (h) => {
      const out = new Map<ShapeKey, Output>();
      for (const [from, to] of h.faces.modified) {
        const removed = rims.get(from);
        if (removed !== undefined)
          for (const entity of to) out.set(entity, { entity, role: 'rim', src: [{ entity: removed }] });
      }
      return [...out.values()];
    },
    (h) => {
      const kept = new Set(h.faces.kept);
      return outerWalls.flatMap(({ original, walls }) =>
        walls.flatMap((wall) =>
          (kept.has(wall) ? [wall] : (h.faces.modified.get(wall) ?? [])).map((entity) => ({ entity, from: original })),
        ),
      );
    },
  );
}

/** A body with no opening: hollowed around a sealed void. */
function closed(ctx: BuildContext, namer: FeatureNamer, body: Live, walls: Walls): Live {
  const { kernel: k, adapter } = ctx.ev;
  const call = (distance: number) => () =>
    k.offsetWithHistory(
      body.handle,
      distance,
      TOLERANCE,
      adapter.faceHashes([body.shape]),
      HASH_BOUND,
      JoinType.Intersection,
    );
  const offset = (distance: number) =>
    kernel(call(distance), () =>
      failureAt(ctx, body, adapter.topology(body.shape).faces, [], Math.abs(distance), distance < 0),
    );
  const volume = volumeOf(ctx, body.handle);
  const all = adapter.topology(body.shape).faces;
  const wallsOf = (depth: number, inward: boolean): WallCheck => ({
    depth,
    inward,
    faces: all,
    failure: () => failureAt(ctx, body, all, [], depth, inward),
  });
  const check = (e: EvolutionData, grows: boolean) => {
    const v = soundVolume(ctx, e.result);
    if (v === null || v <= 0 || (grows ? v <= volume : v >= volume))
      throw refused(
        failureAt(ctx, body, adapter.topology(body.shape).faces, [], grows ? walls.outside : walls.inside, !grows),
      );
    return v;
  };

  // The outer solid: the body itself, or its offset out.
  let outer = body;
  let outerVolume = volume;
  if (walls.outside > 0) {
    const out = offset(walls.outside);
    outerVolume = check(out, true);
    // With a wall inside too, this step leaves the body to the next, and each face offset out carries on the face it offsets.
    outer = step(
      ctx,
      namer,
      out,
      [{ shape: body.shape, use: 'tool' }],
      (h) => (walls.inside > 0 ? [] : offsetWalls(h, 'inner')),
      undefined,
      wallsOf(walls.outside, false),
    );
  }
  // The void: the body itself, or its offset in.
  let inner = body;
  let innerVolume = volume;
  if (walls.inside > 0) {
    const into = offset(-walls.inside);
    innerVolume = check(into, false);
    inner = step(
      ctx,
      namer,
      into,
      [{ shape: body.shape, use: walls.outside > 0 ? 'target' : 'tool' }],
      (h) => offsetWalls(h, 'inner'),
      undefined,
      wallsOf(walls.inside, true),
    );
  }

  const cut = kernel(() =>
    k.cutWithHistory(outer.handle, inner.handle, adapter.faceHashes([outer.shape, inner.shape]), HASH_BOUND),
  );
  const left = soundVolume(ctx, cut.result);
  if (
    left === null ||
    k.subShapeCount(cut.result, 'solid') !== 1 ||
    !near(left, outerVolume - innerVolume, outerVolume)
  ) {
    throw new FeaturePause('the kernel cannot shell this body at this thickness');
  }
  // The body is the target of the last step that reads it, so it keeps its name.
  const inputs: OperationHistory['inputs'] =
    walls.inside > 0 && walls.outside > 0
      ? [
          { shape: outer.shape, use: 'target' },
          { shape: inner.shape, use: 'tool' },
        ]
      : [
          { shape: body.shape, use: 'target' },
          { shape: (walls.inside > 0 ? inner : outer).shape, use: 'tool' },
        ];
  return step(ctx, namer, cut, inputs, () => []);
}

registerBuilder('core.shell', (ctx) => {
  const { inputs, id, ordinal, part } = ctx;
  const { adapter, values, names } = ctx.ev;
  const direction = values.literal(inputs.direction, DIRECTION);
  const thickness = values.number(inputs.thickness, LENGTH);
  if (thickness <= 0) throw new FeaturePause('the shell has no thickness');
  let walls: Walls = direction === 'inside' ? { inside: thickness, outside: 0 } : { inside: 0, outside: thickness };
  if (direction === 'both') {
    if (inputs.outsideThickness === undefined)
      throw new FeaturePause('a shell on both sides needs an outside thickness');
    const outside = values.number(inputs.outsideThickness, LENGTH);
    if (outside <= 0) throw new FeaturePause('the shell has no outside thickness');
    walls = { inside: thickness, outside };
  }

  const namer = startFeature(part.state, { feature: id, ordinal }, adapter, names);
  // Each body as a shape of its own; a body sharing a shape with others is divided out first.
  const bodies = liveBodies(ctx, namer, (inputs.bodies as Json).set as Json[]);
  const removed = resolvedSet(ctx, inputs.remove as Json, 'a removed face');
  const ownerOf = new Map<ShapeKey, ShapeRef>();
  for (const face of removed) {
    if (face.kind !== 'face') throw new FeaturePause('a removed entity is not a face');
    const owner = bodies.find((b) => adapter.topology(b.shape).faces.includes(face.key));
    if (!owner) throw new FeaturePause('a removed face is not on a shelled body');
    ownerOf.set(face.key, owner.shape);
  }

  const outcomes: BodyOutcome[] = [];
  const built: { input: ShapeRef; result: Live }[] = [];
  for (const body of bodies) {
    const faces = removed.filter((f) => ownerOf.get(f.key) === body.shape).map((f) => f.key);
    const result = faces.length > 0 ? opened(ctx, namer, body, faces, walls) : closed(ctx, namer, body, walls);
    built.push({ input: body.shape, result });
    for (const solid of adapter.topology(result.shape).solids)
      outcomes.push({ solid: solid.solid, from: { carry: [body.shape] } });
  }
  for (const b of built) {
    part.shapes.delete(b.input);
    part.shapes.set(b.result.shape, b.result.handle);
  }
  part.state = namer.finish(outcomes);
});
