/**
 * Dimensions (8.2): what a pick of one or two entities dimensions (a
 * line its length, a round curve its size, two entities the distance or
 * angle between them), and where and how a dimension's label shows.
 */
import { isPlainObject } from '@tweakcad/format';
import type { SketchGeometry } from './geometry';
import { operandFor } from './constraints';
import { exprText, isMeasured, operandOf, standardName, standardOf, type Json, type P2 } from './rows';

/** `free` dimensions what was picked; `x` and `y` measure along the sketch axes only. */
export type DimensionMode = 'free' | 'x' | 'y';

export interface DimensionPlan {
  kind: string;
  fields: Json;
  /** The current measure: the dimension's value, so placing it moves nothing. */
  value: number;
}

/** A curve's kind; a projected or intersected curve's is the kind of its built shape. */
const kindOf = (g: SketchGeometry, id: string) => {
  const c = g.curves.get(id);
  return c?.kind === 'external' ? c.shape?.kind : c?.kind;
};
const LINE_LIKE = (g: SketchGeometry, id: string) =>
  kindOf(g, id) === 'line' || standardName(id) === 'x' || standardName(id) === 'y';
const ref = (g: SketchGeometry, id: string) => operandFor(g, id);
const ROUND = (g: SketchGeometry, id: string) => {
  const k = kindOf(g, id);
  return k === 'circle' || k === 'arc';
};

/**
 * Whether the picks are all fixed reference geometry, a projected or
 * intersected curve among them (the rest the sketch's origin and axes). A dimension
 * between them could only measure; it has nothing of the sketch's own to drive.
 */
export function onlyFixed(g: SketchGeometry, picks: readonly string[]): boolean {
  const external = (id: string) => g.curves.get(id)?.kind === 'external';
  return picks.some(external) && picks.every((id) => standardName(id) !== null || external(id));
}

function centerOf(g: SketchGeometry, id: string): string | undefined {
  const row = g.curves.get(id)?.row;
  return row && (row.kind === 'circle' || row.kind === 'arc') ? (row.center as string) : undefined;
}

/** Two points measured along an axis, ordered so the value is positive. */
function alongAxis(g: SketchGeometry, kind: 'distanceX' | 'distanceY', a: string, b: string): DimensionPlan | null {
  const [pa, pb] = [g.point(a), g.point(b)];
  if (!pa || !pb) return null;
  const axis = kind === 'distanceX' ? 0 : 1;
  const [first, second] = pb[axis] >= pa[axis] ? [a, b] : [b, a];
  const value = Math.abs(pb[axis] - pa[axis]);
  return { kind, fields: { a: ref(g, first), b: ref(g, second) }, value };
}

function between(g: SketchGeometry, a: string, b: string): DimensionPlan | null {
  const [pa, pb] = [g.point(a), g.point(b)];
  return pa && pb
    ? { kind: 'distance', fields: { a: ref(g, a), b: ref(g, b) }, value: Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) }
    : null;
}

/**
 * The dimension for one or two picked entities (point or curve ids), or
 * null when they cannot be dimensioned together. An ellipse alone gives its
 * major radius, or its minor radius when `labelAt` lies nearer its minor
 * axis than its major one.
 */
export function planDimension(
  g: SketchGeometry,
  picks: readonly string[],
  mode: DimensionMode,
  labelAt: P2 | null = null,
): DimensionPlan | null {
  const pointOf = (id: string) =>
    g.points.has(id) || standardName(id) === 'origin'
      ? id
      : g.curves.get(id)?.kind === 'point'
        ? (g.curves.get(id)?.row.at as string)
        : undefined;
  if (picks.every((id) => standardName(id) !== null)) return null;
  const axisKind = mode === 'x' ? 'distanceX' : 'distanceY';
  if (picks.length === 1) {
    const id = picks[0] as string;
    const row = g.curves.get(id)?.row;
    if (!row) return null;
    if (row.kind === 'line') {
      const [a, b] = [row.start as string, row.end as string];
      return mode === 'free' ? between(g, a, b) : alongAxis(g, axisKind, a, b);
    }
    if (mode !== 'free') return null;
    if (row.kind === 'ellipse' || row.kind === 'ellipticalArc') {
      const minor = g.minorAxis(id);
      if (minor && labelAt) {
        const d: P2 = [labelAt[0] - minor.center[0], labelAt[1] - minor.center[1]];
        const across = Math.abs(d[0] * minor.dir[0] + d[1] * minor.dir[1]);
        const along = Math.abs(d[0] * minor.dir[1] - d[1] * minor.dir[0]);
        if (across > along) return { kind: 'radius', fields: { curve: ref(g, id) }, value: minor.radius };
      }
      // The major radius: from the centre to the major axis end.
      return between(g, row.center as string, row.majorEnd as string);
    }
    const r = g.radius(id);
    if (r === undefined) return null;
    return row.kind === 'circle'
      ? { kind: 'diameter', fields: { curve: ref(g, id) }, value: 2 * r }
      : { kind: 'radius', fields: { curve: ref(g, id) }, value: r };
  }
  if (picks.length !== 2) return null;
  const [x, y] = picks as [string, string];
  const [px, py] = [pointOf(x), pointOf(y)];
  if (px && py) return mode === 'free' ? between(g, px, py) : alongAxis(g, axisKind, px, py);
  if (mode !== 'free') {
    // Along an axis, a circle or arc stands for its centre.
    const [cx, cy] = [px ?? centerOf(g, x), py ?? centerOf(g, y)];
    return cx && cy ? alongAxis(g, axisKind, cx, cy) : null;
  }
  if (px || py) {
    const [p, curve] = px ? [px, y] : [py as string, x];
    if (!LINE_LIKE(g, curve) && !ROUND(g, curve)) return null;
    const fields = { a: ref(g, p), b: ref(g, curve) };
    const value = g.measure({ kind: 'distance', ...fields });
    return value === null ? null : { kind: 'distance', fields, value };
  }
  if (LINE_LIKE(g, x) && LINE_LIKE(g, y)) {
    const [dx, dy] = [g.direction(x), g.direction(y)];
    if (!dx || !dy) return null;
    const cross = dx[0] * dy[1] - dx[1] * dy[0];
    if (Math.abs(cross) < 1e-9) {
      // Parallel lines: the distance from one to the other, measured from a sketch line's own start.
      const own = (id: string) => g.curves.get(id)?.kind === 'line';
      const [on, other] = own(y) ? [y, x] : [x, y];
      const start = g.curves.get(on)?.row.start as string;
      const fields = { a: ref(g, start), b: ref(g, other) };
      const value = g.measure({ kind: 'distance', ...fields });
      return value === null ? null : { kind: 'distance', fields, value };
    }
    // Counter-clockwise from a to b (8.2), ordered so the angle is positive.
    const [a, b] = cross > 0 ? [x, y] : [y, x];
    const fields = { a: ref(g, a), b: ref(g, b) };
    const value = g.measure({ kind: 'angle', ...fields });
    return value === null ? null : { kind: 'angle', fields, value };
  }
  const [cx, cy] = [centerOf(g, x), centerOf(g, y)];
  if (cx && cy) return between(g, cx, cy);
  const center = cx ?? cy;
  const line = cx ? y : x;
  if (center && LINE_LIKE(g, line)) {
    const fields = { a: ref(g, center), b: ref(g, line) };
    const value = g.measure({ kind: 'distance', ...fields });
    return value === null ? null : { kind: 'distance', fields, value };
  }
  return null;
}

/** A number as a label shows it: at most two decimals, no trailing zeros. */
export function formatNumber(v: number): string {
  const rounded = Math.round(v * 100) / 100;
  return (Object.is(rounded, -0) ? 0 : rounded).toString();
}

/** A measure as expression text, precise to a thousandth: the value a new dimension starts with. */
export function valueText(v: number, angle: boolean): string {
  const rounded = Math.round(v * 1000) / 1000;
  return `${Object.is(rounded, -0) ? 0 : rounded} ${angle ? 'deg' : 'mm'}`;
}

/** What a dimension's label reads, e.g. "40 mm", "R 5 mm", "30°"; a driven one in brackets. */
export function labelText(row: Json, measured: number | null): string {
  const v = measured ?? (typeof row.solved === 'number' ? row.solved : 0);
  const n = formatNumber(Math.abs(v));
  const text =
    row.kind === 'angle'
      ? `${n}°`
      : row.kind === 'radius'
        ? `R ${n} mm`
        : row.kind === 'diameter'
          ? `⌀ ${n} mm`
          : `${n} mm`;
  return isMeasured(row.value) ? `(${text})` : text;
}

/**
 * The expression as its field shows it beside `unit`: a plain number in
 * that unit loses the unit (the field adds it back); anything else stays.
 */
export function fieldText(expression: string, unit: string): string {
  const m = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*([a-z]+)\s*$/i.exec(expression);
  return m && m[2]?.toLowerCase() === unit ? (m[1] as string) : expression;
}

/** The expression a label edits. */
export function labelExpression(row: Json, measured: number | null): string {
  return exprText(row.value) ?? valueText(measured ?? 0, row.kind === 'angle');
}

/** The two directions of an angle, the signed angle from `a` to `b` in radians, and the vertex its arc is drawn about. */
export interface AngleFrame {
  vertex: P2;
  a: P2;
  b: P2;
  theta: number;
}

/**
 * An angle's frame: where its two lines cross or, against the sketch x
 * direction, the line's start. Null for parallel lines, or operands that
 * are not lines.
 */
export function angleFrame(g: SketchGeometry, row: Json): AngleFrame | null {
  const unit = (line: [P2, P2] | undefined): P2 | null => {
    if (!line) return null;
    const n = Math.hypot(line[1][0] - line[0][0], line[1][1] - line[0][1]);
    return n > 0 ? [(line[1][0] - line[0][0]) / n, (line[1][1] - line[0][1]) / n] : null;
  };
  const la = g.operandLine(row.a);
  const a = unit(la);
  const toX = isPlainObject(row.b) && 'sketchX' in row.b;
  const lb = toX ? undefined : g.operandLine(row.b);
  const b: P2 | null = toX ? [1, 0] : unit(lb);
  if (!la || !a || !b) return null;
  const cross = a[0] * b[1] - a[1] * b[0];
  const theta = Math.atan2(cross, a[0] * b[0] + a[1] * b[1]);
  if (Math.abs(theta) < 1e-6) return null;
  if (!lb) return { vertex: la[0], a, b, theta };
  const [pa, pb] = [la[0], lb[0]];
  const s = ((pb[0] - pa[0]) * b[1] - (pb[1] - pa[1]) * b[0]) / cross;
  return { vertex: [pa[0] + a[0] * s, pa[1] + a[1] * s], a, b, theta };
}

/**
 * Which way from the vertex an angle's arc sweeps for a label at `at`: 1
 * from `a` to `b`, -1 from `-a` to `-b` (the same angle, across the vertex).
 */
export function angleSide(frame: AngleFrame, at: P2): 1 | -1 {
  const half = Math.atan2(frame.a[1], frame.a[0]) + frame.theta / 2;
  const w: P2 = [at[0] - frame.vertex[0], at[1] - frame.vertex[1]];
  return w[0] * Math.cos(half) + w[1] * Math.sin(half) >= 0 ? 1 : -1;
}

/** Where a dimension's label is drawn, in sketch coordinates. */
export function labelAnchor(g: SketchGeometry, row: Json): P2 | null {
  const label = row.label;
  if (isPlainObject(label) && isPlainObject(label.at) && Array.isArray(label.at.p)) return label.at.p as unknown as P2;
  const point = (v: unknown) => g.operandPoint(v);
  const curve = (v: unknown) => {
    const o = operandOf(v);
    return o && !o.point ? o.id : undefined;
  };
  const mid = (a: P2, b: P2): P2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  switch (row.kind) {
    case 'distance': {
      const [a, b] = [point(row.a), point(row.b)];
      if (a && b) return mid(a, b);
      const p = a ?? b;
      if (!p) return null;
      // To a sketch axis: the foot on it.
      const axis = standardOf(a ? row.b : row.a);
      if (axis === 'x') return mid(p, [p[0], 0]);
      if (axis === 'y') return mid(p, [0, p[1]]);
      const c = curve(a ? row.b : row.a);
      const shape = c ? g.curves.get(c)?.curve : undefined;
      if (!shape) return null;
      const hit = shape.closest(p as [number, number])[0];
      return hit ? mid(p, shape.point(hit.t)) : p;
    }
    case 'distanceX': {
      const [a, b] = [point(row.a), point(row.b)];
      return a && b ? [(a[0] + b[0]) / 2, Math.min(a[1], b[1]) - 4] : null;
    }
    case 'distanceY': {
      const [a, b] = [point(row.a), point(row.b)];
      return a && b ? [Math.max(a[0], b[0]) + 4, (a[1] + b[1]) / 2] : null;
    }
    case 'length': {
      const c = curve(row.curve);
      return c ? (g.middleOf(c) ?? null) : null;
    }
    case 'radius':
    case 'diameter': {
      const c = curve(row.curve);
      const minor = c && row.kind === 'radius' ? g.minorAxis(c) : undefined;
      if (minor)
        return [
          minor.center[0] + minor.dir[0] * minor.radius * 1.4,
          minor.center[1] + minor.dir[1] * minor.radius * 1.4,
        ];
      const shape = c ? g.curves.get(c)?.shape : undefined;
      const r = c ? g.radius(c) : undefined;
      if (!shape || r === undefined || (shape.kind !== 'circle' && shape.kind !== 'arc')) return null;
      return [shape.center[0] + r * 0.6, shape.center[1] + r * 0.6];
    }
    case 'angle': {
      const a = curve(row.a);
      const b = curve(row.b);
      const ma = a ? g.middleOf(a) : undefined;
      const mb = b ? g.middleOf(b) : undefined;
      // Against an axis or the sketch x direction, beside the line alone.
      const near = ma && mb ? mid(ma, mb) : (ma ?? mb ?? null);
      const frame = near ? angleFrame(g, row) : null;
      if (!near || !frame) return near;
      // On the arc's bisector, as far from the vertex as the lines' middles are.
      const r = Math.hypot(near[0] - frame.vertex[0], near[1] - frame.vertex[1]);
      const half = Math.atan2(frame.a[1], frame.a[0]) + frame.theta / 2;
      const k = angleSide(frame, near) * r;
      return [frame.vertex[0] + k * Math.cos(half), frame.vertex[1] + k * Math.sin(half)];
    }
    default:
      return null;
  }
}
