/**
 * A shape's mesh with a triangle range for every face.
 *
 * The kernel's mesher can report success and leave a face without triangles:
 * a small cone that closes to a point does so at every angular deflection up
 * to 0.5 rad, and meshing it on its own at a looser angle gives a sliver at
 * best. The body then shows a hole, and an STL or 3MF written from the mesh
 * is open. `meshWhole` fills such a face from the border its neighbours'
 * triangles leave around it, with a fan from the face's apex when it has one
 * (the straight lines of a cone run from there to its border, so the fan lies
 * on the surface) and from the border's centre otherwise. Each fan triangle
 * runs its border edge against the neighbour's, so the filled mesh is closed
 * and faces out like the rest. A fan whose area is far from the face's own is
 * not used, and the face stays empty.
 */
import type { Mesh, OcctKernel, ShapeHandle, TessellateOptions } from 'occt-wasm';
import { HASH_BOUND } from '@tweakcad/kernel/src/namingAdapter.ts';

/** A mesh with its face groups, and the faces still without triangles. */
export interface WholeMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** [index start, index count, face hash] per face group, as the kernel gives them. */
  faceGroups: Int32Array;
  /** Each group's face, by its index in the shape's faces. */
  faceGroupsIndexed: Int32Array;
  triangleCount: number;
  /** Faces the mesher left empty that no fan could fill. */
  unfilled: number;
}

/** Grid that border points are matched on, in millimetres: two faces' copies of a shared edge point agree far closer. */
const WELD = 1e-4;
/** A fan's area must lie within this factor of the face's own area. */
const AREA_FACTOR = 2;

/** `shape` meshed with `options`, every face given triangles that the mesher's border allows. */
export function meshWhole(k: OcctKernel, shape: ShapeHandle, options: TessellateOptions): WholeMesh {
  const m: Mesh = k.meshShape(shape, options);
  const groups = m.faceGroups ?? new Int32Array(0);
  const indexed = m.faceGroupsIndexed ?? new Int32Array(0);
  const whole = (extra?: Fill, unfilled = 0): WholeMesh => ({
    positions: extra ? concat(m.positions, extra.positions) : m.positions,
    normals: extra ? concat(m.normals, extra.normals) : m.normals,
    indices: extra ? concat(m.indices, extra.indices) : m.indices,
    faceGroups: extra ? concat(groups, Int32Array.from(extra.groups)) : groups,
    faceGroupsIndexed: extra ? concat(indexed, Int32Array.from(extra.indexed)) : indexed,
    triangleCount: m.triangleCount + (extra ? extra.indices.length / 3 : 0),
    unfilled,
  });

  const covered = new Set<number>();
  for (let i = 0; i < indexed.length; i++) if ((groups[i * 3 + 1] as number) > 0) covered.add(indexed[i] as number);
  if (covered.size >= k.subShapeCount(shape, 'face')) return whole();

  const faces = k.getSubShapes(shape, 'face');
  try {
    const empty = faces.map((face, index) => ({ face, index })).filter((f) => !covered.has(f.index));
    if (empty.length === 0) return whole();
    const border = openBorder(m);
    const fill = new Fill(m.positions.length / 3, m.indices.length);
    let unfilled = 0;
    for (const { face, index } of empty) {
      if (!fan(k, face, index, border, fill, options)) unfilled++;
    }
    return fill.indices.length > 0 ? whole(fill, unfilled) : whole(undefined, unfilled);
  } finally {
    for (const face of faces) k.release(face);
  }
}

/** Triangles added to a mesh, after its own vertices and indices. */
class Fill {
  positions: number[] = [];
  normals: number[] = [];
  indices: number[] = [];
  groups: number[] = [];
  indexed: number[] = [];
  constructor(
    private readonly vertexBase: number,
    private readonly indexBase: number,
  ) {}

  /** One face's triangles, each with its own three vertices and its flat normal. */
  add(triangles: readonly Triangle[], hash: number, faceIndex: number): void {
    const start = this.indexBase + this.indices.length;
    for (const t of triangles) {
      const n = normal(t);
      for (const p of t) {
        this.indices.push(this.vertexBase + this.positions.length / 3);
        this.positions.push(p[0], p[1], p[2]);
        this.normals.push(n[0], n[1], n[2]);
      }
    }
    this.groups.push(start, triangles.length * 3, hash);
    this.indexed.push(faceIndex);
  }
}

type Point = readonly [number, number, number];
type Triangle = readonly [Point, Point, Point];

/** The mesh's edges that only one triangle uses, each as that triangle runs it. */
function openBorder(m: Mesh): { from: Point; to: Point }[] {
  const ids = new Map<string, number>();
  const points: Point[] = [];
  const id = (v: number): number => {
    const p: Point = [m.positions[v * 3] as number, m.positions[v * 3 + 1] as number, m.positions[v * 3 + 2] as number];
    const key = `${Math.round(p[0] / WELD)},${Math.round(p[1] / WELD)},${Math.round(p[2] / WELD)}`;
    let n = ids.get(key);
    if (n === undefined) {
      n = points.length;
      ids.set(key, n);
      points.push(p);
    }
    return n;
  };
  const uses = new Map<string, { a: number; b: number; count: number }>();
  for (let t = 0; t + 2 < m.indices.length; t += 3) {
    const tri = [id(m.indices[t] as number), id(m.indices[t + 1] as number), id(m.indices[t + 2] as number)];
    for (let e = 0; e < 3; e++) {
      const a = tri[e] as number;
      const b = tri[(e + 1) % 3] as number;
      if (a === b) continue;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      const use = uses.get(key);
      if (use) use.count++;
      else uses.set(key, { a, b, count: 1 });
    }
  }
  const out: { from: Point; to: Point }[] = [];
  for (const { a, b, count } of uses.values()) {
    if (count === 1) out.push({ from: points[a] as Point, to: points[b] as Point });
  }
  return out;
}

/**
 * Fills `face` with a fan over the border edges that lie on it; false when
 * none do, or the fan's area does not match the face's.
 */
function fan(
  k: OcctKernel,
  face: ShapeHandle,
  faceIndex: number,
  border: readonly { from: Point; to: Point }[],
  fill: Fill,
  options: TessellateOptions,
): boolean {
  const box = k.getBoundingBox(face);
  const slack = Math.max(options.linearDeflection ?? 0.1, 1e-3);
  const inside = (p: Point) =>
    p[0] >= box.xmin - slack &&
    p[0] <= box.xmax + slack &&
    p[1] >= box.ymin - slack &&
    p[1] <= box.ymax + slack &&
    p[2] >= box.zmin - slack &&
    p[2] <= box.zmax + slack;
  const edges = border.filter((e) => inside(e.from) && inside(e.to));
  if (edges.length === 0) return false;

  const centre = apex(k, face) ?? middle(edges);
  const triangles: Triangle[] = [];
  let area = 0;
  for (const { from, to } of edges) {
    // The neighbour runs this edge from -> to; the face next to it runs it to -> from.
    const t: Triangle = [to, from, centre];
    const a = triangleArea(t);
    if (a <= 1e-12) continue;
    triangles.push(t);
    area += a;
  }
  const own = k.getSurfaceArea(face);
  if (triangles.length === 0 || area > own * AREA_FACTOR || area < own / AREA_FACTOR) return false;
  fill.add(triangles, k.hashCode(face, HASH_BOUND), faceIndex);
  return true;
}

/** The point a face closes to: the vertex of its degenerate edge, if it has one. */
function apex(k: OcctKernel, face: ShapeHandle): Point | undefined {
  const edges = k.getSubShapes(face, 'edge');
  try {
    for (const edge of edges) {
      if (k.getLength(edge) > 1e-9) continue;
      const vertices = k.getSubShapes(edge, 'vertex');
      try {
        const v = vertices[0];
        if (v === undefined) continue;
        const p = k.vertexPosition(v);
        return [p.x, p.y, p.z];
      } finally {
        for (const v of vertices) k.release(v);
      }
    }
    return undefined;
  } finally {
    for (const edge of edges) k.release(edge);
  }
}

function middle(edges: readonly { from: Point; to: Point }[]): Point {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const { from } of edges) {
    x += from[0];
    y += from[1];
    z += from[2];
  }
  return [x / edges.length, y / edges.length, z / edges.length];
}

function cross(t: Triangle): Point {
  const [a, b, c] = t;
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  return [
    (u[1] as number) * (v[2] as number) - (u[2] as number) * (v[1] as number),
    (u[2] as number) * (v[0] as number) - (u[0] as number) * (v[2] as number),
    (u[0] as number) * (v[1] as number) - (u[1] as number) * (v[0] as number),
  ];
}

function triangleArea(t: Triangle): number {
  const c = cross(t);
  return Math.hypot(c[0], c[1], c[2]) / 2;
}

function normal(t: Triangle): Point {
  const c = cross(t);
  const length = Math.hypot(c[0], c[1], c[2]) || 1;
  return [c[0] / length, c[1] / length, c[2] / length];
}

function concat<T extends Float32Array | Uint32Array | Int32Array>(a: T, b: ArrayLike<number>): T {
  const out = new (a.constructor as new (length: number) => T)(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}
