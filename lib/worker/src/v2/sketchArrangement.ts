/**
 * The drawn arrangement of a sketch that a solve keeps: which way each line
 * runs, how far each arc sweeps, where the curves of one outline cross each
 * other, and which side of a line, circle or arc each point held at a
 * distance from it is on. A dimension moved to a new value is solved in steps, each
 * checked against the step before (`arrangementKept`), so the sketch moves
 * to the value continuously and does not jump to a mirrored or folded
 * solution that meets the same constraints.
 */
import {
  ValuePause,
  contactsBetween,
  prepareCurve,
  regionTolerance,
  type Curve,
  type CurveShape,
  type ValueEvaluator,
} from '@tweakcad/format';
import { FeaturePause } from './context';
import { curveGeometry, curveReader } from './sketchCurves';
import type { ExternalCurve } from './sketchExternal';

type Json = Record<string, unknown>;
type P2 = readonly [number, number];

const FLAG = { type: 'boolean' } as const;
const TAU = 2 * Math.PI;
/** The most an arc's sweep may change in one step before it counts as turned over. */
const ARC_TURN = Math.PI / 2;

export interface Arrangement {
  /** Each line's direction, unit length; a line of no length has none. */
  lines: Map<string, P2>;
  /** Each arc's sweep, counter-clockwise from its start to its end. */
  arcs: Map<string, number>;
  /** Where two boundary curves of one connected outline cross, away from their ends. */
  crossings: number;
  /**
   * By constraint id, the side a distance or offset holds a point on: left
   * (1) or right (-1) of a line as it runs, outside (1) or inside (-1) a
   * circle or arc. The solver holds these distances unsigned, so either side
   * meets them; a point on the curve has no side.
   */
  sides: Map<string, 1 | -1>;
}

function flagOn(values: ValueEvaluator, v: unknown): boolean {
  try {
    return values.literal(v, FLAG) === true;
  } catch (e) {
    // A flag that does not evaluate pauses where the sketch is built.
    if (e instanceof ValuePause) return false;
    throw e;
  }
}

/** Which side of `s` the point `p` is on (`Arrangement.sides`), or 0 within `tol` of it. */
function sideOf(p: P2, s: CurveShape, tol: number): 1 | -1 | 0 {
  let h: number;
  if (s.kind === 'line') {
    const [dx, dy] = [s.end[0] - s.start[0], s.end[1] - s.start[1]];
    const n = Math.hypot(dx, dy);
    if (n === 0) return 0;
    h = (dx * (p[1] - s.start[1]) - dy * (p[0] - s.start[0])) / n;
  } else if (s.kind === 'circle' || s.kind === 'arc') {
    const r = s.kind === 'circle' ? s.radius : Math.hypot(s.start[0] - s.center[0], s.start[1] - s.center[1]);
    h = Math.hypot(p[0] - s.center[0], p[1] - s.center[1]) - r;
  } else return 0;
  return Math.abs(h) <= tol ? 0 : h > 0 ? 1 : -1;
}

/** The ends a curve row joins others at. */
function endsOf(row: Json): string[] {
  return typeof row.start === 'string' && typeof row.end === 'string' ? [row.start, row.end] : [];
}

/**
 * The arrangement of a sketch's rows at their stored point positions and
 * curve variables, with `externals` where they were built. Curves that cannot
 * be read are left out.
 */
export function arrangementOf(
  inputs: Json,
  values: ValueEvaluator,
  externals: readonly ExternalCurve[] = [],
): Arrangement {
  const points = new Map<string, P2>();
  let extent = 0;
  for (const p of (inputs.points as Json[] | undefined) ?? []) {
    const at: P2 = [p.x as number, p.y as number];
    points.set(p.id as string, at);
    extent = Math.max(extent, Math.abs(at[0]), Math.abs(at[1]));
  }
  const read = curveReader(values, points, () => undefined);
  const lines = new Map<string, P2>();
  const arcs = new Map<string, number>();
  const shapes = new Map<string, CurveShape>();
  const boundary: { id: string; curve: Curve; component: string }[] = [];

  // Outlines: curves joined end to end.
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    while (parent.has(root) && parent.get(root) !== root) root = parent.get(root) as string;
    parent.set(id, root);
    return root;
  };
  const rows = ((inputs.curves as Json[] | undefined) ?? []).filter((c) => c.kind !== 'external' && c.kind !== 'point');
  for (const row of rows) {
    const [a, b] = endsOf(row);
    if (a !== undefined && b !== undefined) parent.set(find(a), find(b));
  }

  for (const row of rows) {
    let shape;
    try {
      shape = curveGeometry(row, read)?.shape;
    } catch (e) {
      // A curve that cannot be read pauses where the sketch is built; it has no arrangement to keep.
      if (e instanceof FeaturePause || e instanceof ValuePause) continue;
      throw e;
    }
    if (!shape) continue;
    const id = row.id as string;
    shapes.set(id, shape);
    if (shape.kind === 'line') {
      const [dx, dy] = [shape.end[0] - shape.start[0], shape.end[1] - shape.start[1]];
      const n = Math.hypot(dx, dy);
      if (n > 0) lines.set(id, [dx / n, dy / n]);
    } else if (shape.kind === 'arc') {
      const from = Math.atan2(shape.start[1] - shape.center[1], shape.start[0] - shape.center[0]);
      const to = Math.atan2(shape.end[1] - shape.center[1], shape.end[0] - shape.center[0]);
      const sweep = (((to - from) % TAU) + TAU) % TAU;
      arcs.set(id, sweep === 0 ? TAU : sweep);
    }
    if (flagOn(values, row.construction)) continue;
    const curve = prepareCurve(shape, row.kind === 'arc' && row.start === row.end);
    const [end] = endsOf(row);
    if (curve) boundary.push({ id, curve, component: end === undefined ? id : find(end) });
  }

  const tol = regionTolerance(extent);
  const awayFromEnds = (c: Curve, t: number) => {
    if (c.closed) return true;
    const p = c.point(t);
    const [s, e] = [c.point(c.tMin), c.point(c.tMax)];
    return Math.hypot(p[0] - s[0], p[1] - s[1]) > tol && Math.hypot(p[0] - e[0], p[1] - e[1]) > tol;
  };
  let crossings = 0;
  for (let i = 0; i < boundary.length; i++) {
    const a = boundary[i] as (typeof boundary)[number];
    for (let j = i + 1; j < boundary.length; j++) {
      const b = boundary[j] as (typeof boundary)[number];
      if (a.component !== b.component) continue;
      for (const [s, t] of contactsBetween(a.curve, b.curve, tol))
        if (awayFromEnds(a.curve, s) && awayFromEnds(b.curve, t)) crossings++;
    }
  }

  // The sides distances and offsets hold points on; the sketch's origin and axes stand at their places.
  for (const e of externals) shapes.set(e.id, e.shape);
  const AXES: Record<string, CurveShape> = {
    x: { kind: 'line', start: [0, 0], end: [1, 0] },
    y: { kind: 'line', start: [0, 0], end: [0, 1] },
  };
  const pointAt = (v: unknown): P2 | undefined => {
    const o = (v ?? {}) as Json;
    if ('sketchStandard' in o) return (o.sketchStandard as Json).name === 'origin' ? [0, 0] : undefined;
    return 'point' in o ? points.get((o.point as Json).id as string) : undefined;
  };
  const curveAt = (v: unknown): CurveShape | undefined => {
    const o = (v ?? {}) as Json;
    if ('sketchStandard' in o) return AXES[(o.sketchStandard as Json).name as string];
    const ref = (o.curve ?? o.external) as Json | undefined;
    return ref ? shapes.get(ref.id as string) : undefined;
  };
  const sides = new Map<string, 1 | -1>();
  for (const c of (inputs.constraints as Json[] | undefined) ?? []) {
    if (!flagOn(values, c.active)) continue;
    let at: [P2 | undefined, CurveShape | undefined] = [undefined, undefined];
    if (c.kind === 'distance') {
      at = pointAt(c.a) ? [pointAt(c.a), curveAt(c.b)] : [pointAt(c.b), curveAt(c.a)];
    } else if (c.kind === 'offset') {
      // The solver holds an offset line by its start's distance from the other.
      const [from, line] = [curveAt(c.a), curveAt(c.b)];
      if (from?.kind === 'line' && line?.kind === 'line') at = [line.start, from];
    }
    const [p, s] = at;
    const side = p && s ? sideOf(p, s, tol) : 0;
    if (side !== 0) sides.set(c.id as string, side);
  }
  return { lines, arcs, crossings, sides };
}

/**
 * Whether `after` keeps the arrangement of `before`: no line runs the other
 * way, no arc's sweep jumps by a quarter turn or more, no outline crosses
 * itself in more places, and no point held at a distance is on the other
 * side of what it is held from.
 */
export function arrangementKept(before: Arrangement, after: Arrangement): boolean {
  for (const [id, d] of before.lines) {
    const e = after.lines.get(id);
    if (e && d[0] * e[0] + d[1] * e[1] < 0) return false;
  }
  for (const [id, sweep] of before.arcs) {
    const next = after.arcs.get(id);
    if (next !== undefined && Math.abs(next - sweep) >= ARC_TURN) return false;
  }
  for (const [id, side] of before.sides) {
    const next = after.sides.get(id);
    if (next !== undefined && next !== side) return false;
  }
  return after.crossings <= before.crossings;
}
