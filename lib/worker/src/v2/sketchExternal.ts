/**
 * External curves of a sketch (8.1 `external`): model geometry brought into
 * the sketch plane, resolved in the part as it stands before the sketch.
 *
 * - `project` takes one edge (a face is projected as one row per edge of its
 *   boundary) and projects it along the sketch normal: a line
 *   stays a line, a circle or an ellipse becomes a circle, an ellipse or an
 *   arc of one, and a B-spline the B-spline over its projected poles (a
 *   parallel projection is affine, so all of these are exact).
 * - `intersect` takes a face or a body and cuts it with the sketch plane; the
 *   kernel keeps the section's analytic curves.
 * - `silhouette` takes a cylinder, cone or sphere face and finds where its
 *   surface turns away from the sketch normal: the generators of a cylinder
 *   or cone, a sphere's great circle, each trimmed to the face.
 *
 * Every curve runs in its format direction: a line from its end smaller by
 * x, then y, in the sketch frame (9.7's writing order), circles, ellipses and
 * their arcs counter-clockwise, an open B-spline from its smaller end and a
 * closed one counter-clockwise. A row that cannot be built (its external
 * link broken) is left out and named, and its sketch pauses (`sketch.ts`).
 *
 * An `intersect` or `silhouette` row follows its curve by `along`: the names
 * of the faces the curve lies on and of those at its ends, so a parameter
 * that moves the curves or adds others leaves each row on its own curve.
 */
import type { OcctKernel, ShapeHandle } from 'occt-wasm';
import { finest, prepareCurve, type CurveShape, type NamedEntity, type NamedState, type Vec2 } from '@tweakcad/format';
import { curveFacts } from '@tweakcad/kernel/src/namingAdapterGeometry.ts';
import { NamingAdapterError, type NamingAdapter } from '@tweakcad/kernel/src/namingAdapter.ts';
import {
  FLAG,
  FeaturePause,
  add,
  cross,
  dot,
  kv,
  norm,
  scale,
  sub,
  unit,
  type BuildContext,
  type Frame,
  type Json,
  type V3,
} from './context';
import { entityOf } from './places';
import { inContextOf } from './references';
import { segment } from './curveEdges';

/**
 * The pause of an edge whose projection along the sketch normal is no curve:
 * it projects to a point, or lies edge-on to the plane. A projected face
 * leaves such edges out.
 */
export class NoProjectedCurve extends FeaturePause {}

/** One external row as built in this evaluation. */
export interface ExternalCurve {
  id: string;
  shape: CurveShape;
  /** Whether it bounds regions: `defining` and not construction. */
  bounds: boolean;
}

/** A curve in the part, in a form a parallel projection maps exactly. */
type Curve3 =
  | { kind: 'line'; a: V3; b: V3 }
  /** P(t) = center + u cos t + v sin t over t0..t1 (u and v conjugate radii). */
  | { kind: 'conic'; center: V3; u: V3; v: V3; t0: number; t1: number; closed: boolean }
  | {
      kind: 'nurbs';
      degree: number;
      poles: V3[];
      weights: number[];
      knots: number[];
      multiplicities: number[];
      periodic: boolean;
    };

const TAU = 2 * Math.PI;

/** Within rounding of each other, relative to their size. */
const level = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * (1 + Math.max(Math.abs(a), Math.abs(b)));

/** Orders sketch-plane points by x, then y, equal within rounding. */
function comparePoints(a: Vec2, b: Vec2): number {
  if (!level(a[0], b[0])) return a[0] - b[0];
  if (!level(a[1], b[1])) return a[1] - b[1];
  return 0;
}

const angleMod = (t: number) => ((t % TAU) + TAU) % TAU;

/** The exact curve of a kernel edge, over its own parameter range. */
function edgeCurve(k: OcctKernel, edge: ShapeHandle): Curve3 {
  const kind = k.curveType(edge);
  const { first, last } = k.curveParameters(edge);
  const at = (t: number): V3 => {
    const p = k.curvePointAtParam(edge, t);
    return [p.x, p.y, p.z];
  };
  let facts;
  try {
    facts = curveFacts(k, edge, kind);
  } catch (e) {
    if (e instanceof NamingAdapterError) throw new FeaturePause(`the kernel gives no exact data for a ${kind} edge`);
    throw e;
  }
  const closed = k.curveIsClosed(edge);
  switch (facts.kind) {
    case 'line':
      return { kind: 'line', a: at(first), b: at(last) };
    case 'circle':
    case 'ellipse': {
      const center = facts.center as V3;
      const axis = facts.axis as V3;
      const [x, radii] =
        facts.kind === 'circle'
          ? [unit(sub(at(first), center)), [facts.radius, facts.radius]]
          : [facts.major as V3, facts.radii];
      const u = scale(x, radii[0] as number);
      const v = scale(cross(axis, x), radii[1] as number);
      // The parameter of a point on the curve, counted from u.
      const param = (p: V3) => {
        const d = sub(p, center);
        return Math.atan2(dot(d, v) / dot(v, v), dot(d, u) / dot(u, u));
      };
      const t0 = param(at(first));
      if (closed) return { kind: 'conic', center, u, v, t0, t1: t0 + TAU, closed };
      const sweep = angleMod(param(at(last)) - t0);
      return { kind: 'conic', center, u, v, t0, t1: t0 + (sweep > 0 ? sweep : TAU), closed };
    }
    case 'bspline': {
      let data = k.getNurbsCurveData(edge);
      const knots = data.knots;
      const [k0, kn] = [knots[0] as number, knots[knots.length - 1] as number];
      const slack = 1e-12 * (kn - k0);
      if (first > k0 + slack || last < kn - slack) {
        // A trimmed edge of a longer curve: its own stretch, exactly.
        if (data.periodic) throw new FeaturePause('a trimmed periodic B-spline edge is not projected yet');
        const weights = data.weights.length > 0 ? data.weights : data.poles.filter((_, i) => i % 3 === 0).map(() => 1);
        const full = k.makeBSplineEdge(data.poles, weights, data.knots, data.multiplicities, data.degree, false);
        data = k.getNurbsCurveData(segment(k, full, k0, kn, first, last));
      }
      const poles: V3[] = [];
      for (let i = 0; i + 2 < data.poles.length; i += 3)
        poles.push([data.poles[i] as number, data.poles[i + 1] as number, data.poles[i + 2] as number]);
      return {
        kind: 'nurbs',
        degree: data.degree,
        poles,
        weights: data.weights.length === poles.length ? [...data.weights] : poles.map(() => 1),
        knots: [...data.knots],
        multiplicities: [...data.multiplicities],
        periodic: data.periodic,
      };
    }
  }
}

/** Projects part points and vectors into the sketch frame. */
function projector(frame: Frame) {
  return {
    point: (p: V3): Vec2 => {
      const d = sub(p, frame.origin);
      return [dot(d, frame.x), dot(d, frame.y)];
    },
    vector: (v: V3): Vec2 => [dot(v, frame.x), dot(v, frame.y)],
  };
}

const cross2 = (a: Vec2, b: Vec2) => a[0] * b[1] - a[1] * b[0];
const dot2 = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const len2 = (a: Vec2) => Math.hypot(a[0], a[1]);

/** A projected conic in principal form: P(t) = c + A cos(t − s) + B sin(t − s), |A| ≥ |B|. */
function principal(c: Vec2, u: Vec2, v: Vec2) {
  const s0 = 0.5 * Math.atan2(2 * dot2(u, v), dot2(u, u) - dot2(v, v));
  const along = (s: number): [Vec2, Vec2] => [
    [u[0] * Math.cos(s) + v[0] * Math.sin(s), u[1] * Math.cos(s) + v[1] * Math.sin(s)],
    [-u[0] * Math.sin(s) + v[0] * Math.cos(s), -u[1] * Math.sin(s) + v[1] * Math.cos(s)],
  ];
  let s = s0;
  let [a, b] = along(s);
  if (len2(a) < len2(b)) {
    s = s0 + Math.PI / 2;
    [a, b] = along(s);
  }
  const point = (t: number): Vec2 => [
    c[0] + u[0] * Math.cos(t) + v[0] * Math.sin(t),
    c[1] + u[1] * Math.cos(t) + v[1] * Math.sin(t),
  ];
  return { major: a, minor: len2(b), point };
}

/** The end of an ellipse's major axis the format starts it from: the one with the larger x, then the larger y. */
function majorEnd(c: Vec2, a: Vec2): Vec2 {
  const p: Vec2 = [c[0] + a[0], c[1] + a[1]];
  const q: Vec2 = [c[0] - a[0], c[1] - a[1]];
  return comparePoints(p, q) >= 0 ? p : q;
}

function reversedNurbs(shape: Extract<CurveShape, { kind: 'nurbs' }>): Extract<CurveShape, { kind: 'nurbs' }> {
  const [k0, kn] = [shape.knots[0] as number, shape.knots[shape.knots.length - 1] as number];
  return {
    ...shape,
    poles: [...shape.poles].reverse(),
    weights: [...shape.weights].reverse(),
    knots: shape.knots.map((t) => k0 + kn - t).reverse(),
    multiplicities: [...shape.multiplicities].reverse(),
  };
}

/** The signed area a closed curve encloses, by a fine polygon: positive when it runs counter-clockwise. */
function signedArea(shape: CurveShape): number {
  const curve = prepareCurve(shape, true);
  if (!curve) return 0;
  const steps = 1024;
  let sum = 0;
  let p = curve.point(curve.tMin);
  for (let i = 1; i <= steps; i++) {
    const q = curve.point(curve.tMin + ((curve.tMax - curve.tMin) * i) / steps);
    sum += cross2(p, q) / 2;
    p = q;
  }
  return sum;
}

/** A part curve projected along the sketch normal, in its format direction. */
function project(frame: Frame, c: Curve3): CurveShape {
  const to = projector(frame);
  switch (c.kind) {
    case 'line': {
      const [a, b] = [to.point(c.a), to.point(c.b)];
      if (comparePoints(a, b) === 0) throw new NoProjectedCurve('the edge projects to a point');
      return comparePoints(a, b) < 0 ? { kind: 'line', start: a, end: b } : { kind: 'line', start: b, end: a };
    }
    case 'conic': {
      const [center, u, v] = [to.point(c.center), to.vector(c.u), to.vector(c.v)];
      const turn = cross2(u, v);
      if (Math.abs(turn) <= 1e-9 * norm(c.u) * norm(c.v))
        throw new NoProjectedCurve('the curve lies edge-on to the sketch plane and projects to a line');
      const { major, minor, point } = principal(center, u, v);
      const radius = len2(major);
      const round = level(radius, minor);
      if (c.closed) {
        return round
          ? { kind: 'circle', center, radius: (radius + minor) / 2 }
          : { kind: 'ellipse', center, majorEnd: majorEnd(center, major), minorRadius: minor };
      }
      // Counter-clockwise in the sketch: along the parameter when the projection keeps its turn.
      const [start, end] = turn > 0 ? [point(c.t0), point(c.t1)] : [point(c.t1), point(c.t0)];
      return round
        ? { kind: 'arc', center, start, end }
        : { kind: 'ellipticalArc', center, majorEnd: majorEnd(center, major), minorRadius: minor, start, end };
    }
    case 'nurbs': {
      const shape: Extract<CurveShape, { kind: 'nurbs' }> = {
        kind: 'nurbs',
        degree: c.degree,
        poles: c.poles.map(to.point),
        weights: c.weights,
        knots: c.knots,
        multiplicities: c.multiplicities,
        periodic: c.periodic,
      };
      const curve = prepareCurve(shape, false);
      if (!curve) throw new NoProjectedCurve('the edge projects to a point');
      const [a, b] = [curve.point(curve.tMin), curve.point(curve.tMax)];
      if (c.periodic || comparePoints(a, b) === 0) return signedArea(shape) >= 0 ? shape : reversedNurbs(shape);
      return comparePoints(a, b) < 0 ? shape : reversedNurbs(shape);
    }
  }
}

/** A curve's start and end in its format direction, for ordering several. */
function endsOf(shape: CurveShape): [Vec2, Vec2] {
  switch (shape.kind) {
    case 'line':
    case 'arc':
    case 'ellipticalArc':
      return [shape.start, shape.end];
    case 'circle': {
      const p: Vec2 = [shape.center[0] + shape.radius, shape.center[1]];
      return [p, p];
    }
    case 'ellipse':
      return [shape.majorEnd, shape.majorEnd];
    default: {
      const curve = prepareCurve(shape, false);
      if (!curve) throw new FeaturePause('an external curve has no extent');
      return [curve.point(curve.tMin), curve.point(curve.tMax)];
    }
  }
}

/** A curve of the part with the kernel edge it came from. */
interface Sourced {
  curve: Curve3;
  edge: ShapeHandle;
}

/** The curves of a compound of edges, in the part. */
function edgesOf(k: OcctKernel, compound: ShapeHandle): Sourced[] {
  return k.getSubShapes(compound, 'edge').map((edge) => ({ curve: edgeCurve(k, edge), edge }));
}

/** Where a cylinder, cone or sphere face turns away from the view along `n`, trimmed to the face. */
function silhouetteOf(ctx: BuildContext, face: NamedEntity, n: V3): Sourced[] {
  const { kernel: k, adapter } = ctx.ev;
  if (face.kind !== 'face') throw new FeaturePause('a silhouette is taken of a face');
  const s = adapter.faceGeometry(face.key).surface;
  const handle = adapter.handleOf(face.key);
  if (s.kind === 'sphere') return edgesOf(k, k.sectionPlane(handle, kv(s.origin as V3), kv(n)));
  if (s.kind === 'cylinder') {
    // The two generators whose normal is square to the view lie in the plane through the axis and the view.
    const axis = unit(s.axis as V3);
    const across = sub(n, scale(axis, dot(n, axis)));
    if (norm(across) <= 1e-9) return [];
    return edgesOf(k, k.sectionPlane(handle, kv(s.origin as V3), kv(unit(across))));
  }
  if (s.kind === 'cone') {
    const axis = unit(s.axis as V3);
    const x = unit(s.x as V3);
    const y = cross(axis, x);
    const half = ((s.halfAngle ?? 0) * Math.PI) / 180;
    const apex = sub(s.origin as V3, scale(axis, (s.radii[0] as number) / Math.tan(half)));
    // A generator's normal is square to the view where cos α (cos θ x·n + sin θ y·n) = sin α a·n.
    const [xn, yn] = [dot(x, n), dot(y, n)];
    const rho = Math.hypot(xn, yn);
    const rhs = rho === 0 ? Infinity : (Math.tan(half) * dot(axis, n)) / rho;
    if (!(Math.abs(rhs) < 1)) return [];
    const phi = Math.atan2(yn, xn);
    const out: Sourced[] = [];
    for (const theta of [phi + Math.acos(rhs), phi - Math.acos(rhs)]) {
      const g = add(
        scale(axis, Math.cos(half)),
        scale(add(scale(x, Math.cos(theta)), scale(y, Math.sin(theta))), Math.sin(half)),
      );
      const normal = cross(g, n);
      if (norm(normal) <= 1e-9) throw new FeaturePause('the view runs along a generator of the cone');
      for (const s of edgesOf(k, k.sectionPlane(handle, kv(apex), kv(unit(normal))))) {
        const c = s.curve;
        if (c.kind === 'line' && norm(cross(unit(sub(c.b, c.a)), g)) <= 1e-7) out.push(s);
      }
    }
    return out;
  }
  throw new FeaturePause(`the silhouette of a ${s.kind} face is not built yet`);
}

/**
 * The part curves an external row's mode makes from its source, with the
 * source and the state it lies in: the part, or for an `inContext` source
 * the context's captured geometry, already placed in the part's frame (12.4).
 */
function sourceCurves(
  ctx: BuildContext,
  row: Json,
  mode: string,
  frame: Frame,
): { source: NamedEntity; state: NamedState; curves: Sourced[] } {
  const { kernel: k, adapter } = ctx.ev;
  const opened = inContextOf(ctx, row.source as Json);
  const where = opened?.w ?? ctx;
  const ref = opened?.ref ?? (row.source as Json);
  if (!('entity' in ref)) throw new FeaturePause('an external curve takes a model entity as its source');
  const source = entityOf(where, ref, 'the source');
  const state = where.part.state;
  switch (mode) {
    case 'project': {
      if (source.kind !== 'edge')
        throw new FeaturePause(
          'a projected curve takes one edge; a face is projected as one row per edge of its boundary',
        );
      const edge = adapter.handleOf(source.key);
      return { source, state, curves: [{ curve: edgeCurve(k, edge), edge }] };
    }
    case 'intersect':
      return { source, state, curves: sectionOf(k, adapter.handleOf(source.key), source.kind, frame) };
    case 'silhouette':
      return { source, state, curves: silhouetteOf(ctx, source, frame.normal) };
    default:
      throw new FeaturePause(`the external mode ${mode} is not built yet`);
  }
}

/** A face or a body cut by the sketch plane, within its bounds. */
function sectionOf(k: OcctKernel, handle: ShapeHandle, kind: string, frame: Frame): Sourced[] {
  if (kind !== 'face' && kind !== 'body') throw new FeaturePause('an intersection takes a face or a body');
  return edgesOf(k, k.sectionPlane(handle, kv(frame.origin), kv(frame.normal)));
}

/** Curves in the order `index` counts them (8.1): by start point, then end point. */
function sortedByEnds<T extends { shape: CurveShape }>(items: readonly T[]): (T & { ends: [Vec2, Vec2] })[] {
  return items
    .map((item) => ({ ...item, ends: endsOf(item.shape) }))
    .sort((a, b) => comparePoints(a.ends[0], b.ends[0]) || comparePoints(a.ends[1], b.ends[1]));
}

/** Where a curve lies in the part: the faces it lies on, and the faces at each end besides those. */
interface Lies {
  on: NamedEntity[];
  /** Empty for a closed curve. */
  ends: NamedEntity[][];
}

/**
 * Finds where curves lie among the faces of `source`'s body: a face holds a
 * point within 1e-6 of the source's size.
 */
function placer(k: OcctKernel, adapter: NamingAdapter, state: NamedState, source: NamedEntity) {
  const faces = [...state.entities.values()]
    .filter((e) => e.kind === 'face' && e.body === source.body)
    .map((face) => {
      const handle = adapter.handleOf(face.key);
      return { face, handle, box: k.getBoundingBox(handle, { precise: false }) };
    });
  const b = k.getBoundingBox(adapter.handleOf(source.key), { precise: false });
  const tolerance = 1e-6 * Math.max(Math.hypot(b.xmax - b.xmin, b.ymax - b.ymin, b.zmax - b.zmin), 1) + 1e-9;
  const at = (p: V3): NamedEntity[] => {
    const vertex = k.makeVertex(p[0], p[1], p[2]);
    return faces
      .filter(({ box, handle }) => {
        const outside =
          p[0] < box.xmin - tolerance ||
          p[0] > box.xmax + tolerance ||
          p[1] < box.ymin - tolerance ||
          p[1] > box.ymax + tolerance ||
          p[2] < box.zmin - tolerance ||
          p[2] > box.zmax + tolerance;
        return !outside && k.distanceBetween(vertex, handle) <= tolerance;
      })
      .map(({ face }) => face);
  };
  return (edge: ShapeHandle): Lies => {
    const { first, last } = k.curveParameters(edge);
    const point = (t: number): V3 => {
      const q = k.curvePointAtParam(edge, t);
      return [q.x, q.y, q.z];
    };
    // Faces holding two inner points: one point alone could fall where the curve only touches a face.
    const third = at(point(first + (last - first) / 3));
    const on = at(point(first + (2 * (last - first)) / 3)).filter((f) => third.includes(f));
    if (k.curveIsClosed(edge)) return { on, ends: [] };
    const besides = (p: V3) => at(p).filter((f) => !on.includes(f));
    return { on, ends: [besides(point(first)), besides(point(last))] };
  };
}

/** A set of face names as `along` writes it: each face's finest name, sorted. */
function namesOf(faces: readonly NamedEntity[]): string[] {
  const names = faces.map((f) => {
    if (f.ladder.length === 0) throw new FeaturePause('a face the curve lies on has no name yet');
    return finest(f.ladder);
  });
  return [...new Set(names)].sort();
}

/** Where a curve lies, as `along` writes it: the two end sets in canonical order. */
function alongKey(lies: Lies): { on: string[]; ends: string[][] } {
  const ends = lies.ends.map(namesOf).sort((a, b) => {
    const [x, y] = [JSON.stringify(a), JSON.stringify(b)];
    return x < y ? -1 : x > y ? 1 : 0;
  });
  return { on: namesOf(lies.on), ends };
}

/** Whether a face carries a written name: at any level of its ladder, or as an alias. */
const answersTo = (face: NamedEntity, hash: string) =>
  face.ladder.includes(hash) || face.aliases.some((a) => a.hash === hash);

/** Whether faces answer to a written set of names: each face to one of the names, each name to one of the faces. */
function answer(faces: readonly NamedEntity[], names: readonly string[]): boolean {
  return (
    names.every((h) => faces.some((f) => answersTo(f, h))) && faces.every((f) => names.some((h) => answersTo(f, h)))
  );
}

/** Whether a curve's ends meet the faces a row's `along` names at its ends, either way round. */
function endsAlong(lies: Lies, ends: readonly string[][]): boolean {
  if (lies.ends.length !== ends.length) return false;
  const [p, q] = lies.ends;
  const [x, y] = ends;
  if (!p || !q || !x || !y) return true;
  return (answer(p, x) && answer(q, y)) || (answer(p, y) && answer(q, x));
}

/**
 * The curve a row's `along` follows (8.1): the one curve lying on the faces
 * `on` names when it was the only one there; otherwise, there being still
 * `n` curves on those faces, the one numbered `index` (by start point, then
 * end point) among those ending at the faces `ends` names.
 */
function followed(along: Json, curves: readonly { shape: CurveShape; lies: Lies }[]): CurveShape {
  const on = (along.on as Json).set as string[];
  const ends = (along.ends as Json[]).map((e) => e.set as string[]);
  const n = along.n as number;
  const lying = sortedByEnds(curves.filter((c) => answer(c.lies.on, on)));
  if (lying.length === 0)
    throw new FeaturePause('the sketch plane no longer cuts the faces the curve lay on: reconnect the external curve');
  if (lying.length !== n)
    throw new FeaturePause(
      `the faces the curve lay on now give ${lying.length} curves, not ${n}: reconnect the external curve`,
    );
  if (n === 1) return (lying[0] as { shape: CurveShape }).shape;
  const chosen = lying.filter((c) => endsAlong(c.lies, ends))[along.index as number];
  if (!chosen)
    throw new FeaturePause('the curves on the faces it lay on now end at other faces: reconnect the external curve');
  return chosen.shape;
}

/**
 * The curves an `intersect` row takes from a model face or body, in the
 * sketch frame and in the order `index` counts them, each with the `along`
 * an editor writes for it (8.1): `n` counts the curves on the same faces,
 * `index` numbers the curve among those of them that also end at the same faces.
 */
export function externalIntersections(
  k: OcctKernel,
  adapter: NamingAdapter,
  state: NamedState,
  source: NamedEntity,
  frame: Frame,
): { shape: CurveShape; along: Json }[] {
  const place = placer(k, adapter, state, source);
  const curves = sortedByEnds(
    sectionOf(k, adapter.handleOf(source.key), source.kind, frame).map((s) => {
      const lies = alongKey(place(s.edge));
      if (lies.on.length === 0) throw new FeaturePause('a curve of the section lies on no face of the source');
      return { shape: project(frame, s.curve), lies, on: JSON.stringify(lies.on), key: JSON.stringify(lies) };
    }),
  );
  return curves.map((c) => {
    const alike = curves.filter((d) => d.key === c.key);
    return {
      shape: c.shape,
      along: {
        on: { set: c.lies.on },
        ends: c.lies.ends.map((set) => ({ set })),
        n: curves.filter((d) => d.on === c.on).length,
        index: alike.indexOf(c),
      },
    };
  });
}

/** The curve a `project` row takes from a model edge, in the sketch frame. */
export function externalProjection(k: OcctKernel, handle: ShapeHandle, kind: string, frame: Frame): CurveShape {
  if (kind !== 'edge') throw new FeaturePause('project takes an edge or a face');
  return project(frame, edgeCurve(k, handle));
}

/**
 * The curve an `intersect` or `silhouette` row without `along` selects: by
 * `index` among the curves sorted by start point, then end point, provided
 * there are still `count` of them and the selected one starts nearest `near`
 * (8.1), shared with others or not.
 */
function selected(row: Json, shapes: CurveShape[]): CurveShape {
  if (row.index === undefined)
    throw new FeaturePause('an intersect or silhouette row carries along, or index, count and near');
  const count = row.count as number;
  if (shapes.length !== count)
    throw new FeaturePause(`the source now yields ${shapes.length} curves, not ${count}: reconnect the external curve`);
  const sorted = sortedByEnds(shapes.map((shape) => ({ shape })));
  const index = row.index as number;
  const chosen = sorted[index];
  if (!chosen) throw new FeaturePause('the external curve selects a curve past the last');
  const near = row.near as Vec2;
  const far = (p: Vec2) => Math.hypot(p[0] - near[0], p[1] - near[1]);
  // Curves of a closed outline share their starts (two lines leave a rectangle's corner): the one `index` selects
  // need only be among those starting nearest `near`, as the sort by end point orders them the same each time.
  const best = Math.min(...sorted.map((s) => far(s.ends[0])));
  if (!level(far(chosen.ends[0]), best))
    throw new FeaturePause('the curves of the source changed order: reconnect the external curve');
  return chosen.shape;
}

/** An external row that could not be built: its id, its name as the sketch browser gives it, and why. */
export interface BrokenExternal {
  id: string;
  name: string;
  message: string;
}

/**
 * Every external row of a sketch, built in the sketch frame, and the rows
 * that cannot be built. A row is named as the sketch browser names it:
 * "Projected curve" and its place among the sketch's external rows.
 */
export function buildExternals(ctx: BuildContext, frame: Frame): { built: ExternalCurve[]; broken: BrokenExternal[] } {
  const { values } = ctx.ev;
  const out: ExternalCurve[] = [];
  const broken: BrokenExternal[] = [];
  let number = 0;
  for (const row of ctx.inputs.curves as Json[]) {
    if (row.kind !== 'external') continue;
    const id = row.id as string;
    number++;
    try {
      const mode = values.literal(row.mode, {
        type: 'choice',
        options: ['project', 'intersect', 'silhouette'],
      }) as string;
      const several = mode !== 'project';
      if (!several && (row.index !== undefined || row.along !== undefined))
        throw new FeaturePause('a projected curve carries no along, index, count or near');
      const { source, state, curves } = sourceCurves(ctx, row, mode, frame);
      const shapes = curves.map((c) => project(frame, c.curve));
      let shape = shapes[0] as CurveShape;
      if (several && row.along !== undefined) {
        const place = placer(ctx.ev.kernel, ctx.ev.adapter, state, source);
        const placed = curves.map((c, i) => ({ shape: shapes[i] as CurveShape, lies: place(c.edge) }));
        shape = followed(row.along as Json, placed);
      } else if (several) shape = selected(row, shapes);
      const bounds = values.literal(row.defining, FLAG) === true && values.literal(row.construction, FLAG) !== true;
      out.push({ id, shape, bounds });
    } catch (e) {
      if (!(e instanceof FeaturePause)) throw e;
      broken.push({ id, name: `Projected curve ${number}`, message: e.message });
    }
  }
  return { built: out, broken };
}
