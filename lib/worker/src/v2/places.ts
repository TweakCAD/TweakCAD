/**
 * What a feature's inputs point at (7.3): points, lines, axes, directions and
 * attached frames, read in the part as it stands before the feature.
 */
import { finest, type NamedEntity } from '@tweakcad/format';
import {
  FLAG,
  FeaturePause,
  LENGTH_VECTOR,
  PLACEMENT,
  TEXT,
  add,
  cross,
  dot,
  norm,
  rotate,
  scale,
  sub,
  unit,
  type BuildContext,
  type ConstructionOutput,
  type Frame,
  type Json,
  type SketchResult,
  type V3,
} from './context';
import { lift } from './profiles';
import { contextPlaces } from './contexts';
import { entitiesOf, inContextOf } from './references';
import { apply, applyVector } from './rigid';

/** What reading a place needs: the evaluation and the part before the feature. */
export type Where = Pick<BuildContext, 'ev' | 'part'>;

/** A line in the part; `direction` is a unit vector. */
export interface Line {
  point: V3;
  direction: V3;
}

/** Below this angle (rad) two directions are parallel. */
const PARALLEL = 1e-9;
/** How far off square (rad) a face may be to the thread axis it ends: kernel geometry of one cut, not a drawn angle. */
const SQUARE = 1e-6;
/** How far (mm) along a thread's axis from a point on its low flank a point is clearly on one side of it. */
const ACROSS_FLANK = 1e-3;

/** The default planes (9.1 `standard`): right-handed, normal = x × y. */
export const STANDARD: Record<string, Frame> = {
  xy: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
  xz: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, -1], normal: [0, 1, 0] },
  yz: { origin: [0, 0, 0], x: [0, 0, -1], y: [0, 1, 0], normal: [1, 0, 0] },
};

/** The default axes, through the origin. */
const STANDARD_AXES: Record<string, V3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

const CONSTRUCTION_KINDS = new Set(['plane', 'axis', 'point', 'frame']);

/**
 * The construction output a reference names, by its feature or by its name
 * (9.1); undefined when it names something else. A construction output that
 * did not build in this evaluation pauses.
 */
export function constructionOf(w: Where, ref: Json): ConstructionOutput | undefined {
  const { part, ev } = w;
  if ('object' in ref) {
    const feature = (ref.object as Json).feature as Json | undefined;
    if (!feature) return undefined;
    return part.construction.get(feature.id as string);
  }
  if ('entity' in ref) {
    const hash = ((ref.entity as Json).id as string[]).at(-1);
    if (hash === undefined) return undefined;
    const output = [...part.construction.values()].find((c) => c.ladder.includes(hash));
    if (output) return output;
    const level = ev.names.get(hash) as Json | undefined;
    // A construction output's name is its kind as role, with no `src`; a sketch point has its row as `src`.
    const construction =
      level &&
      CONSTRUCTION_KINDS.has(level.kind as string) &&
      level.role === level.kind &&
      ((level.src as Json[] | undefined) ?? []).length === 0;
    if (construction) throw new FeaturePause(`the construction ${String(level.kind)} is gone`);
  }
  return undefined;
}

/** The one model entity a reference resolves to; `what` names it in pauses. */
export function entityOf(w: Where, ref: Json, what: string): NamedEntity {
  const found = entitiesOf(w, ref, what);
  if (found.length !== 1) throw new FeaturePause(`${what} names several entities`);
  return found[0] as NamedEntity;
}

/** The sketch row a reference names (a curve or a point by its root), or undefined for model geometry. */
export function sketchRowOf(
  w: Where,
  ref: Json,
): { sketch: SketchResult; kind: 'curve' | 'point'; id: string } | undefined {
  const record = ref.entity as Json | undefined;
  if (!record || (record.id as string[]).length === 0) return undefined;
  const level = w.ev.names.get(finest(record.id as string[])) as Json | undefined;
  const first = (level?.src as Json[] | undefined)?.[0];
  if (!level || (level.kind !== 'curve' && level.kind !== 'point') || !first || !('id' in first)) return undefined;
  if (contextPlaces.has(w.part))
    throw new FeaturePause('sketch geometry of another part is not built yet in a captured context');
  const sketch = w.part.sketches.get((level.feature as Json).id as string);
  if (!sketch) throw new FeaturePause('the referenced sketch did not build');
  return { sketch, kind: level.kind, id: (first.id as Json).id as string };
}

/** The point a reference names: the origin, a construction point or frame, a sketch point, a vertex or a circular edge's centre. */
export function pointAt(w: Where, ref: Json): V3 {
  const opened = inContextOf(w, ref);
  if (opened)
    return 'standard' in opened.ref
      ? apply(opened.placement, pointAt(opened.w, opened.ref))
      : pointAt(opened.w, opened.ref);
  if ('standard' in ref) {
    if ((ref.standard as Json).name === 'origin') return [0, 0, 0];
    throw new FeaturePause('this default geometry is not a point');
  }
  const output = constructionOf(w, ref);
  if (output) {
    if (output.kind !== 'point' && output.kind !== 'frame')
      throw new FeaturePause(`a construction ${output.kind} is not a point`);
    return output.frame.origin;
  }
  const row = sketchRowOf(w, ref);
  if (row) {
    const p = row.kind === 'point' ? row.sketch.solved.points.find((q) => q.id === row.id) : undefined;
    if (!p) throw new FeaturePause('the referenced sketch geometry is not a point in this build');
    return lift(row.sketch.frame, [p.x, p.y]);
  }
  const entity = entityOf(w, ref, 'a point');
  const m = w.ev.adapter.measures(entity.key);
  if (entity.kind === 'vertex' && m.point) return m.point as V3;
  if (entity.kind === 'edge' && m.curve === 'circle') {
    // An arc's centre too: the 9.7 measures give a centre to closed edges only.
    const curve = w.ev.adapter.edgeGeometry(entity.key).curve;
    if (curve.kind === 'circle') return curve.center as V3;
  }
  throw new FeaturePause('a point names something that is not a point or a circle');
}

/** A point (7.3): a position in the part, or what a reference names. */
export function pointOf(w: Where, point: Json): V3 {
  if ('at' in point) return w.ev.values.literal((point.at as Json).v, LENGTH_VECTOR) as V3;
  return pointAt(w, (point.of as Json).ref as Json);
}

/**
 * The straight line a reference names, directed from its start: a default or
 * construction axis, a sketch line or a straight edge. With `round`, also the
 * axis of a circular edge (through its centre) or of a cylindrical, conical
 * or toroidal face (as the `faceAxis` mode puts it), signed so its first
 * component off 0 is positive.
 */
export function lineOf(w: Where, ref: Json, round = false): Line {
  const opened = inContextOf(w, ref);
  if (opened) {
    const line = lineOf(opened.w, opened.ref, round);
    return 'standard' in opened.ref
      ? { point: apply(opened.placement, line.point), direction: applyVector(opened.placement, line.direction) }
      : line;
  }
  if ('standard' in ref) {
    const direction = STANDARD_AXES[(ref.standard as Json).name as string];
    if (!direction) throw new FeaturePause('this default geometry is not an axis');
    return { point: [0, 0, 0], direction };
  }
  const output = constructionOf(w, ref);
  if (output) {
    if (output.kind !== 'axis') throw new FeaturePause(`a construction ${output.kind} is not an axis`);
    return { point: output.frame.origin, direction: output.frame.normal };
  }
  const row = sketchRowOf(w, ref);
  if (row) {
    const lines = row.kind === 'curve' ? (row.sketch.lines.get(row.id) ?? []) : [];
    if (lines.length !== 1)
      throw new FeaturePause(`the axis names ${lines.length === 0 ? 'no line' : 'a divided line'} in this build`);
    const [start, end] = lines[0] as (typeof lines)[number];
    const [a, b] = [lift(row.sketch.frame, start), lift(row.sketch.frame, end)];
    if (norm(sub(b, a)) === 0) throw new FeaturePause('the axis line has no length');
    return { point: a, direction: unit(sub(b, a)) };
  }
  const entity = entityOf(w, ref, 'an axis');
  if (round && entity.kind === 'face') return faceAxisOf(w, entity);
  if (entity.kind !== 'edge')
    throw new FeaturePause(
      round
        ? 'an axis names something that is not a line, a circular edge or a round face'
        : 'an axis names something that is not a line',
    );
  const geometry = w.ev.adapter.edgeGeometry(entity.key);
  const curve = geometry.curve;
  if (round && curve.kind === 'circle')
    return { point: curve.center as V3, direction: canonicalSign(unit(curve.axis as V3)) };
  if (curve.kind !== 'line')
    throw new FeaturePause(
      round
        ? 'an axis names an edge that is neither straight nor circular'
        : 'an axis names an edge that is not straight',
    );
  const start = geometry.start as V3;
  return { point: start, direction: unit(sub(geometry.end as V3, start)) };
}

/**
 * An axis (7.3): along a straight reference or the axis of a round one (a
 * circular edge, a cylindrical, conical or toroidal face), or through a
 * point in a direction.
 */
export function axisOf(w: Where, axis: Json): Line {
  const { values } = w.ev;
  if ('along' in axis) {
    const along = axis.along as Json;
    const line = lineOf(w, along.ref as Json, true);
    return values.literal(along.reversed, FLAG) === true ? { ...line, direction: scale(line.direction, -1) } : line;
  }
  const through = axis.through as Json;
  return { point: pointOf(w, through.point as Json), direction: directionOf(w, through.direction as Json) };
}

/**
 * A frame with origin `origin` and z along `z` (a unit vector): x is the
 * part's x axis projected onto the plane normal to z, or its y axis when x
 * is within 1e-9 rad of z (7.3: a face's `plane` frame, `twoPoints`, `alongLine`).
 */
export function frameAlong(origin: V3, z: V3): Frame {
  const partX: V3 = [1, 0, 0];
  const axis: V3 = norm(cross(partX, z)) <= PARALLEL ? [0, 1, 0] : partX;
  const x = unit(sub(axis, scale(z, dot(axis, z))));
  return { origin, x, y: cross(z, x), normal: z };
}

/** The frame of a planar face by the `plane` mode: z its outward normal, origin and x the part's projected onto it. */
export function faceFrameOf(w: Where, ref: Json, what = 'a face'): Frame {
  const face = entityOf(w, ref, what);
  if (face.kind !== 'face') throw new FeaturePause('a plane support names something that is not a face');
  const m = w.ev.adapter.measures(face.key);
  if (m.surface !== 'plane') throw new FeaturePause('a curved face is not a plane');
  const normal = m.normal as V3;
  return frameAlong(scale(normal, dot(m.centroid as V3, normal)), normal);
}

/**
 * `base` with its origin moved to `origin` (a point, 7.3) projected onto its
 * plane and its x along `xAxis` (a direction) projected onto it, each when
 * given: an attached frame's `origin` (in the `plane` mode) and `xAxis`, and
 * the `faceFrame` of a hole on a face.
 */
export function steeredFrame(w: Where, base: Frame, origin?: Json, xAxis?: Json): Frame {
  let f = base;
  if (origin !== undefined) {
    const p = pointOf(w, origin);
    f = { ...f, origin: sub(p, scale(f.normal, dot(sub(p, f.origin), f.normal))) };
  }
  if (xAxis !== undefined) {
    const d = directionOf(w, xAxis);
    const along = sub(d, scale(f.normal, dot(d, f.normal)));
    if (norm(along) < PARALLEL) throw new FeaturePause('the x direction is along the plane normal');
    const x = unit(along);
    f = { ...f, x, y: cross(f.normal, x) };
  }
  return f;
}

/**
 * The frame of a hole on a face (appendix A `core.hole`): the `plane` mode's
 * on it, steered by the hole's optional `faceFrame` (an origin and an x
 * direction, written when the face was clicked), so the frame follows the
 * face as it tilts rather than flipping where the face's normal passes
 * through the part's x axis.
 */
export function holeFaceFrameOf(w: Where, face: Json, faceFrame: Json | undefined, what = 'a face'): Frame {
  const base = faceFrameOf(w, face, what);
  return faceFrame
    ? steeredFrame(w, base, faceFrame.origin as Json | undefined, faceFrame.xAxis as Json | undefined)
    : base;
}

/** The frame of the `plane` mode on a default plane, a construction plane or a planar face. */
export function planeFrameOf(w: Where, support: Json): Frame {
  const opened = inContextOf(w, support);
  if (opened) {
    const f = planeFrameOf(opened.w, opened.ref);
    if (!('standard' in opened.ref)) return f;
    const p = opened.placement;
    return {
      origin: apply(p, f.origin),
      x: applyVector(p, f.x),
      y: applyVector(p, f.y),
      normal: applyVector(p, f.normal),
    };
  }
  if ('standard' in support) {
    const frame = STANDARD[(support.standard as Json).name as string];
    if (!frame) throw new FeaturePause('the support of a plane frame is not a plane');
    return frame;
  }
  const output = constructionOf(w, support);
  if (output) {
    if (output.kind !== 'plane') throw new FeaturePause('the support of a plane frame is not a plane');
    return output.frame;
  }
  if ('object' in support) throw new FeaturePause('the plane support did not build');
  return faceFrameOf(w, support);
}

/** `v` with the sign that makes its first component off 0 (beyond 1e-9) positive. */
function canonicalSign(v: V3): V3 {
  const first = v.find((c) => Math.abs(c) > 1e-9) ?? 0;
  return first < 0 ? scale(v, -1) : v;
}

/**
 * The `midplane` mode: halfway between two parallel planes (normals within
 * 1e-9 rad, either sense), z the first's normal; otherwise the plane through
 * their line of intersection bisecting the angle between them, z along
 * n1 − n2 (between two faces of a body, the bisector that runs through it).
 * The origin is the part origin projected onto it and x as for a face.
 */
export function midplaneOf(a: Frame, b: Frame): Frame {
  const [n1, n2] = [a.normal, b.normal];
  if (norm(cross(n1, n2)) <= PARALLEL) {
    const z = n1;
    const level = (dot(a.origin, z) + dot(b.origin, z)) / 2;
    return frameAlong(scale(z, level), z);
  }
  const z = unit(sub(n1, n2));
  // A point on the line of intersection: n1·p = d1 and n2·p = d2.
  const u = cross(n1, n2);
  const [d1, d2] = [dot(a.origin, n1), dot(b.origin, n2)];
  const p = scale(cross(sub(scale(n2, d1), scale(n1, d2)), u), 1 / dot(u, u));
  return frameAlong(scale(z, dot(p, z)), z);
}

/**
 * The axis of a cylindrical, conical or toroidal face (the `faceAxis`
 * mode): through the point of the axis nearest the face's centre of mass,
 * directed so its first component off 0 is positive.
 */
function faceAxisOf(w: Where, face: NamedEntity): Line {
  if (face.kind !== 'face') throw new FeaturePause('the axis support is not a face');
  const surface = w.ev.adapter.faceGeometry(face.key).surface;
  if (surface.kind !== 'cylinder' && surface.kind !== 'cone' && surface.kind !== 'torus')
    throw new FeaturePause('the face has no axis: it is not a cylinder, a cone or a torus');
  const direction = canonicalSign(unit(surface.axis as V3));
  const centroid = w.ev.adapter.measures(face.key).centroid as V3;
  const origin = surface.origin as V3;
  return { point: add(origin, scale(direction, dot(sub(centroid, origin), direction))), direction };
}

/** The centre the `center` mode puts its origin at: a circular edge's (an arc's too), or a spherical or toroidal face's. */
function centerOf(w: Where, ref: Json): V3 {
  const entity = entityOf(w, ref, 'a centre');
  if (entity.kind === 'edge') {
    const curve = w.ev.adapter.edgeGeometry(entity.key).curve;
    if (curve.kind === 'circle') return curve.center as V3;
    throw new FeaturePause('the edge is not circular');
  }
  if (entity.kind === 'face') {
    const surface = w.ev.adapter.faceGeometry(entity.key).surface;
    if (surface.kind === 'sphere' || surface.kind === 'torus') return surface.origin as V3;
    throw new FeaturePause('the face is not a sphere or a torus');
  }
  throw new FeaturePause('a centre names something that is not a circular edge, a sphere or a torus');
}

/**
 * The `faceCenter` frame of a flat face: as `plane`'s, with the origin at the
 * centre of the area the face's outer loop bounds, its holes filled, so it
 * stays at the face's centre wherever the face goes. Where a modelled thread
 * runs out through the face (a threaded shaft's tip), the thread notches
 * its outer loop and pulls that centre off the thread's axis; the origin is
 * then the centre of the loop's largest round edge centred in its plane
 * (the crest's or the root's arc), which is on the axis.
 */
function faceCenterOf(w: Where, ref: Json): Frame {
  const face = entityOf(w, ref, 'a face');
  if (face.kind !== 'face' || w.ev.adapter.measures(face.key).surface !== 'plane')
    throw new FeaturePause('the face is not flat: a face centre is on a flat face');
  const frame = planeFrameOf(w, ref);
  return { ...frame, origin: threadTipCentre(w, face, frame) ?? (w.ev.adapter.outerCentroid(face.key) as V3) };
}

/** The roles of a modelled thread's faces (9.4). */
const THREAD_ROLES = new Set(['flankLow', 'flankHigh', 'root', 'cover', 'crest']);

/** Whether an entity is named as a face of a modelled thread. */
function onThread(w: Where, entity: NamedEntity): boolean {
  return entity.ladder.some((hash) => THREAD_ROLES.has(String((w.ev.names.get(hash) as Json | undefined)?.role)));
}

/**
 * On a flat face whose outer loop borders a modelled thread, the centre of
 * that loop's largest circular edge centred in the face's plane; undefined
 * on any other face, or where no such edge is left.
 */
function threadTipCentre(w: Where, face: NamedEntity, frame: Frame): V3 | undefined {
  const { adapter } = w.ev;
  const outer = adapter.faceGeometry(face.key).loops[0] ?? [];
  const faces = new Map(adapter.topology(face.body).edges.map((e) => [e.edge, e.faces]));
  let threaded = false;
  let round: { center: V3; radius: number } | undefined;
  for (const { edge } of outer) {
    threaded ||= (faces.get(edge) ?? []).some(({ face: f }) => {
      const other = f === face.key ? undefined : w.part.state.get(f);
      return other !== undefined && onThread(w, other);
    });
    const curve = adapter.edgeGeometry(edge).curve;
    if (curve.kind !== 'circle' || Math.abs(dot(sub(curve.center as V3, frame.origin), frame.normal)) >= 1e-6) continue;
    if (!round || curve.radius > round.radius) round = { center: curve.center as V3, radius: curve.radius };
  }
  return threaded ? round?.center : undefined;
}

/** What finding a thread reads: the name table, the adapter, and the build's named entities. */
export interface ThreadScope {
  names: Where['ev']['names'];
  adapter: Where['ev']['adapter'];
  state: Where['part']['state'];
}

const threadScope = (w: Where): ThreadScope => ({ names: w.ev.names, adapter: w.ev.adapter, state: w.part.state });

/**
 * A thread name's level (9.4): the feature and copy chain that cut the
 * thread, and its first item (the hole position or thread feature) where
 * the name has items; null off a thread. Pieces of the threaded cylinder a
 * cut divides share a name without items.
 */
function threadLevel(t: ThreadScope, entity: NamedEntity): { cut: string; run?: string } | null {
  let found: { cut: string; run?: string } | null = null;
  for (const hash of entity.ladder) {
    const level = t.names.get(hash) as Json | undefined;
    if (!level || !THREAD_ROLES.has(String(level.role))) continue;
    const cut = JSON.stringify([level.feature, level.chain]);
    if (Array.isArray(level.src) && level.src.length > 0) return { cut, run: JSON.stringify(level.src[0]) };
    found ??= { cut };
  }
  return found;
}

/** A modelled thread: its axis, and how far its faces reach along it from `point`. */
export interface ThreadRun extends Line {
  lo: number;
  hi: number;
}

/**
 * The modelled thread a face lies on (the `threadAxis` mode): its axis,
 * from a round face of it (the face itself, a round face of its run, or
 * the round face of its cut nearest it), directed out of the end the
 * thread starts from (`outOfStart`), and how far the faces of that thread in the face's body reach along
 * it from `point`. The thread's faces are those its feature cut (in the
 * same copy) for the same run (hole position or thread feature); a face
 * whose name has no run is the thread's where it lies around that axis,
 * within one and a half times the round face's radius of it.
 */
function threadOf(t: ThreadScope, face: NamedEntity): ThreadRun {
  if (face.kind !== 'face') throw new FeaturePause('a thread axis names something that is not a face');
  const level = threadLevel(t, face);
  if (level === null) throw new FeaturePause('the face is not a face of a modelled thread');
  const { adapter } = t;
  const cut = adapter.topology(face.body).faces.flatMap((key) => {
    const entity = key === face.key ? face : t.state.get(key);
    const other = entity ? threadLevel(t, entity) : null;
    return entity && other?.cut === level.cut ? [{ entity, run: other.run }] : [];
  });
  const round = (f: NamedEntity) => adapter.surfaceKind(f.key) === 'cylinder';
  const centre = adapter.measures(face.key).centroid as V3;
  const distance = (f: NamedEntity) => norm(sub(adapter.measures(f.key).centroid as V3, centre));
  const axisFace = round(face)
    ? face
    : (cut.find((c) => round(c.entity) && level.run !== undefined && c.run === level.run)?.entity ??
      cut
        .filter((c) => round(c.entity))
        .map((c) => c.entity)
        .sort((a, b) => distance(a) - distance(b))[0]);
  if (!axisFace) throw new FeaturePause('the thread has no round face left to give its axis');
  const canonical = cylinderAxis(t, axisFace);
  const surface = adapter.faceGeometry(axisFace.key).surface;
  const reach = 1.5 * (surface.kind === 'cylinder' ? (surface.radii[0] as number) : 0);
  const off = (v: V3) => {
    const d = sub(v, canonical.point);
    return norm(sub(d, scale(canonical.direction, dot(d, canonical.direction))));
  };
  const mine = cut.filter(({ entity, run }) =>
    run !== undefined && level.run !== undefined
      ? run === level.run
      : ((adapter.measures(entity.key).vertices ?? []) as V3[]).every((v) => off(v) <= reach),
  );
  const axis = outOfStart(
    t,
    canonical,
    mine.map((m) => m.entity),
  );
  const along = mine.flatMap(({ entity }) =>
    ((adapter.measures(entity.key).vertices ?? []) as V3[]).map((v) => dot(sub(v, axis.point), axis.direction)),
  );
  if (along.length === 0) throw new FeaturePause('the thread has no length along its axis');
  return { ...axis, lo: Math.min(...along), hi: Math.max(...along) };
}

/**
 * A thread's axis directed out of the end its groove starts from, against
 * the direction it was cut in (a hole's entry, opposite the drill
 * direction; a thread's start edge; the low end of a full-length thread
 * along its cylinder's axis): a low flank (9.4 `flankLow`) of the thread
 * faces that direction, its outward normal pointing along it. Signed as
 * `faceAxis` signs it where no low flank is left.
 */
function outOfStart(t: ThreadScope, axis: Line, faces: readonly NamedEntity[]): Line {
  for (const face of faces) {
    if (!face.ladder.some((hash) => (t.names.get(hash) as Json | undefined)?.role === 'flankLow')) continue;
    const p = t.adapter.samplePoint(face.key) as V3 | null;
    const side = p && t.adapter.side(add(p, scale(axis.direction, ACROSS_FLANK)), face.key, 'normal');
    if (side === 1) return { point: axis.point, direction: scale(axis.direction, -1) };
    if (side === -1) return axis;
  }
  return axis;
}

/** A cylinder face's axis, as `faceAxisOf` gives it. */
function cylinderAxis(t: ThreadScope, face: NamedEntity): Line {
  const surface = t.adapter.faceGeometry(face.key).surface;
  if (surface.kind !== 'cylinder') throw new FeaturePause('the face is not a cylinder');
  const direction = canonicalSign(unit(surface.axis as V3));
  const centroid = t.adapter.measures(face.key).centroid as V3;
  const origin = surface.origin as V3;
  return { point: add(origin, scale(direction, dot(sub(centroid, origin), direction))), direction };
}

/**
 * The modelled thread a shown face or edge lies on, for a pick (the
 * `threadAxis` mode's first support is one of `face`'s): a face its own
 * name puts on a thread; an edge's face that is; or a face beside a thread
 * face (across an edge) lying within the thread's length along its axis, a
 * piece of the threaded bore or shaft between its turns. Null for anything
 * else, a round face past the thread's ends among them.
 */
export function threadAround(t: ThreadScope, entity: NamedEntity): (ThreadRun & { face: NamedEntity }) | null {
  const edges = t.adapter.topology(entity.body).edges;
  const at = (key: number) => (key === entity.key ? entity : t.state.get(key));
  const named = (key: number) => {
    const e = at(key);
    return e && e.kind === 'face' && threadLevel(t, e) ? e : undefined;
  };
  // A face of a thread, or one beside it lying within the thread's length.
  const onFace = (face: NamedEntity): (ThreadRun & { face: NamedEntity }) | null => {
    if (named(face.key)) return { ...threadOf(t, face), face };
    const beside = edges
      .filter((e) => e.faces.some((f) => f.face === face.key))
      .flatMap((e) => e.faces.map((f) => f.face))
      .map(named)
      .find((f) => f !== undefined);
    if (!beside) return null;
    const run = threadOf(t, beside);
    const along = ((t.adapter.measures(face.key).vertices ?? []) as V3[]).map((v) =>
      dot(sub(v, run.point), run.direction),
    );
    const within = along.length > 0 && Math.min(...along) >= run.lo - 1e-6 && Math.max(...along) <= run.hi + 1e-6;
    return within ? { ...run, face: beside } : null;
  };
  try {
    if (entity.kind === 'face') return onFace(entity);
    if (entity.kind !== 'edge') return null;
    const faces = (edges.find((e) => e.edge === entity.key)?.faces ?? []).flatMap((f) => {
      const e = at(f.face);
      return e ? [e] : [];
    });
    const face = faces.find((f) => named(f.key));
    if (face) return { ...threadOf(t, face), face };
    for (const f of faces) {
      const found = onFace(f);
      if (found) return found;
    }
    return null;
  } catch (e) {
    if (e instanceof FeaturePause) return null;
    throw e;
  }
}

/**
 * The `threadAxis` frame: on the axis of the modelled thread its first
 * support lies on, at the middle of the thread's length, z along the axis
 * out of the end the thread starts from (a tapped hole's entry), so Face to
 * face brings a screw in through it as a pick on the rim's circle does; or, with a flat face square to the axis as its second
 * support (the face a hole's thread opens through, or its floor), where
 * the axis meets that face, z its outward normal (a plain bore's rim, as a
 * pick on its circle gives).
 */
function threadAxisFrame(w: Where, supports: readonly Json[]): Frame {
  if (supports.length !== 1 && supports.length !== 2)
    throw new FeaturePause('the threadAxis mode takes 1 or 2 supports');
  const thread = threadOf(threadScope(w), entityOf(w, supports[0] as Json, 'a face'));
  if (supports.length === 1)
    return frameAlong(add(thread.point, scale(thread.direction, (thread.lo + thread.hi) / 2)), thread.direction);
  const plane = planeFrameOf(w, supports[1] as Json);
  const along = dot(thread.direction, plane.normal);
  if (norm(cross(thread.direction, plane.normal)) > SQUARE)
    throw new FeaturePause("the flat face is not square to the thread's axis");
  const t = dot(sub(plane.origin, thread.point), plane.normal) / along;
  return { ...plane, origin: add(thread.point, scale(thread.direction, t)) };
}

/**
 * The `edgeMidpoint` frame of a straight edge: origin its midpoint, z along
 * it from its start, so it stays at the edge's middle wherever the edge goes.
 */
function edgeMidpointOf(w: Where, ref: Json): Frame {
  const edge = entityOf(w, ref, 'an edge');
  if (edge.kind !== 'edge') throw new FeaturePause('an edge midpoint names something that is not an edge');
  const geometry = w.ev.adapter.edgeGeometry(edge.key);
  if (geometry.curve.kind !== 'line')
    throw new FeaturePause('the edge is not straight: an edge midpoint is on a straight edge');
  const [start, end] = [geometry.start as V3, geometry.end as V3];
  return frameAlong(scale(add(start, end), 0.5), unit(sub(end, start)));
}

/** The frame an attachment mode (7.3) makes from its supports, before `xAxis`, `offset` and `flip`. */
function modeFrame(w: Where, mode: unknown, supports: readonly Json[]): Frame {
  const count = (n: number) => {
    if (supports.length !== n) throw new FeaturePause(`the ${String(mode)} mode takes ${n} supports`);
  };
  switch (mode) {
    case 'plane':
      count(1);
      return planeFrameOf(w, supports[0] as Json);
    case 'planeAtPoint': {
      count(2);
      const base = planeFrameOf(w, supports[0] as Json);
      const p = pointAt(w, supports[1] as Json);
      return { ...base, origin: sub(p, scale(base.normal, dot(sub(p, base.origin), base.normal))) };
    }
    case 'threePoints': {
      count(3);
      const [p1, p2, p3] = supports.map((s) => pointAt(w, s)) as [V3, V3, V3];
      const z = cross(sub(p2, p1), sub(p3, p1));
      if (norm(sub(p2, p1)) === 0 || norm(z) <= PARALLEL * norm(sub(p2, p1)) * norm(sub(p3, p1))) {
        throw new FeaturePause('the three points of the frame are collinear');
      }
      const x = unit(sub(p2, p1));
      const normal = unit(z);
      return { origin: p1, x, y: cross(normal, x), normal };
    }
    case 'twoPoints': {
      count(2);
      const [p1, p2] = supports.map((s) => pointAt(w, s)) as [V3, V3];
      if (norm(sub(p2, p1)) === 0) throw new FeaturePause('the two points of the frame coincide');
      return frameAlong(p1, unit(sub(p2, p1)));
    }
    case 'point':
      count(1);
      return { origin: pointAt(w, supports[0] as Json), x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] };
    case 'alongLine': {
      count(1);
      const line = lineOf(w, supports[0] as Json);
      return frameAlong(line.point, line.direction);
    }
    case 'midplane': {
      count(2);
      return midplaneOf(planeFrameOf(w, supports[0] as Json), planeFrameOf(w, supports[1] as Json));
    }
    case 'faceAxis': {
      count(1);
      const axis = faceAxisOf(w, entityOf(w, supports[0] as Json, 'a face'));
      return frameAlong(axis.point, axis.direction);
    }
    case 'center':
      count(1);
      return { origin: centerOf(w, supports[0] as Json), x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] };
    case 'faceCenter':
      count(1);
      return faceCenterOf(w, supports[0] as Json);
    case 'edgeMidpoint':
      count(1);
      return edgeMidpointOf(w, supports[0] as Json);
    case 'threadAxis':
      return threadAxisFrame(w, supports);
    default:
      throw new FeaturePause(`the ${String(mode)} attachment mode is not built yet`);
  }
}

/** An attached frame (7.3). */
export function frameOf(w: Where, frame: Json): Frame {
  const { values } = w.ev;
  const placement = (v: unknown) => values.literal(v, PLACEMENT) as { position: V3; rotation: number[] };
  const apply = (base: Frame, p: { position: V3; rotation: number[] }): Frame => {
    const toWorld = (local: V3) =>
      add(add(scale(base.x, local[0]), scale(base.y, local[1])), scale(base.normal, local[2]));
    const turn = (axis: V3) => toWorld(rotate(p.rotation, axis));
    return {
      origin: add(base.origin, toWorld(p.position)),
      x: turn([1, 0, 0]),
      y: turn([0, 1, 0]),
      normal: turn([0, 0, 1]),
    };
  };
  if ('fixed' in frame) return apply(STANDARD.xy as Frame, placement((frame.fixed as Json).placement));
  const attach = frame.attach as Json;
  const mode = values.literal(attach.mode, TEXT);
  if (attach.origin !== undefined && mode !== 'plane') throw new FeaturePause('an origin steers the plane mode only');
  const base = steeredFrame(
    w,
    modeFrame(w, mode, attach.support as Json[]),
    attach.origin as Json | undefined,
    attach.xAxis as Json | undefined,
  );
  let f = apply(base, placement(attach.offset));
  if (values.literal(attach.flip, FLAG) === true) f = { ...f, y: scale(f.y, -1), normal: scale(f.normal, -1) };
  return f;
}

/** The normal a reference names: a sketch's, a construction plane's, or a planar face's outward normal. */
function normalOf(w: Where, ref: Json): V3 {
  const opened = inContextOf(w, ref);
  if (opened)
    return 'standard' in opened.ref
      ? applyVector(opened.placement, normalOf(opened.w, opened.ref))
      : normalOf(opened.w, opened.ref);
  const feature = ((ref.object as Json | undefined)?.feature as Json | undefined)?.id as string | undefined;
  const sketch = feature === undefined ? undefined : w.part.sketches.get(feature);
  if (sketch) return sketch.frame.normal;
  if ('standard' in ref) {
    const frame = STANDARD[(ref.standard as Json).name as string];
    if (!frame) throw new FeaturePause('this default geometry has no normal');
    return frame.normal;
  }
  const output = constructionOf(w, ref);
  if (output) {
    if (output.kind !== 'plane') throw new FeaturePause(`a construction ${output.kind} has no normal`);
    return output.frame.normal;
  }
  // A feature reference that found neither a sketch nor a construction output names one that did not build.
  if (feature !== undefined)
    throw new FeaturePause('the sketch or construction feature this direction uses did not build');
  return faceFrameOf(w, ref).normal;
}

/** A direction (7.3). */
export function directionOf(w: Where, direction: Json): V3 {
  const { values } = w.ev;
  const tag = Object.keys(direction)[0] as string;
  const d = direction[tag] as Json;
  const signed = (v: V3) => (values.literal(d.reversed, FLAG) === true ? scale(v, -1) : v);
  switch (tag) {
    case 'normal':
      return signed(normalOf(w, d.ref as Json));
    case 'along':
      return signed(lineOf(w, d.ref as Json, true).direction);
    case 'vector': {
      const v = values.literal(d.v, LENGTH_VECTOR) as V3;
      if (norm(v) === 0) throw new FeaturePause('the direction is a zero vector');
      return signed(unit(v));
    }
    case 'axis': {
      const axis = values.literal(d.axis, { type: 'choice', options: ['x', 'y', 'z'] }) as string;
      return signed(STANDARD_AXES[axis] as V3);
    }
    default:
      throw new FeaturePause('this direction form is not built yet');
  }
}
