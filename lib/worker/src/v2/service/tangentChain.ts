/**
 * Tangent chains on a body, read from its exact geometry. Two edges
 * continue each other when they share an end vertex and leave it in
 * opposite directions, within a degree; two faces do when they share an
 * edge and their normals agree along it, within a degree. A chain is what
 * is reached that way from one edge or face, as fillet and chamfer picking
 * (edges) and shell picking (faces) take them.
 */
import { OcctError, type OcctKernel } from 'occt-wasm';
import type { NamingAdapter } from '@tweakcad/kernel/src/namingAdapter.ts';
import type { ShapeKey, ShapeRef } from '@tweakcad/format';

type V3 = readonly [number, number, number];

/** Two edges whose directions leaving a shared vertex are opposite within this angle continue each other. */
const TANGENT_DEGREES = 1;

const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const far = (a: V3, b: V3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * The edges in `edge`'s tangent chain on body `body`, `edge` first. `step`
 * hears each edge reached, with the edge it was reached from and their
 * common vertex, in the order they are reached.
 */
export function tangentChain(
  k: OcctKernel,
  adapter: NamingAdapter,
  body: ShapeRef,
  edge: ShapeKey,
  step?: (from: ShapeKey, to: ShapeKey, vertex: ShapeKey) => void,
): ShapeKey[] {
  const topology = adapter.topology(body);
  const ends = new Map(topology.edges.map((e) => [e.edge, e]));
  const edgesAt = new Map(topology.vertices.map((v) => [v.vertex, v.edges]));
  const cos = Math.cos((TANGENT_DEGREES * Math.PI) / 180);

  /** The unit direction in which `e` leaves vertex `v`, or null where it has none there (a closed or degenerate edge). */
  const leaving = new Map<string, V3 | null>();
  const out = (e: ShapeKey, v: ShapeKey): V3 | null => {
    const id = `${e}|${v}`;
    if (leaving.has(id)) return leaving.get(id) ?? null;
    let direction: V3 | null = null;
    const range = adapter.edgeRange(e);
    const info = ends.get(e);
    if (range && info && info.form === 'normal' && info.ends.length === 2) {
      const point = adapter.measures(v).point;
      const handle = adapter.handleOf(e);
      const [first, last] = range;
      const start = k.curvePointAtParam(handle, first);
      const finish = k.curvePointAtParam(handle, last);
      if (point) {
        const atStart = far(point, [start.x, start.y, start.z]) <= far(point, [finish.x, finish.y, finish.z]);
        const t = k.curveTangent(handle, atStart ? first : last);
        const along = unit([t.x, t.y, t.z]);
        direction = atStart ? along : [-along[0], -along[1], -along[2]];
      }
    }
    leaving.set(id, direction);
    return direction;
  };

  const chain: ShapeKey[] = [edge];
  const seen = new Set<ShapeKey>([edge]);
  const queue: ShapeKey[] = [edge];
  while (queue.length > 0) {
    const current = queue.shift() as ShapeKey;
    for (const v of ends.get(current)?.ends ?? []) {
      const mine = out(current, v);
      if (!mine) continue;
      for (const other of edgesAt.get(v) ?? []) {
        if (seen.has(other)) continue;
        const theirs = out(other, v);
        if (!theirs || dot(mine, theirs) > -cos) continue;
        seen.add(other);
        chain.push(other);
        queue.push(other);
        step?.(current, other, v);
      }
    }
  }
  return chain;
}

/** Where along a shared edge two faces' normals are compared. */
const ALONG = [0.25, 0.5, 0.75];

/** The faces in `face`'s tangent chain on body `body`, `face` first. */
export function tangentFaceChain(k: OcctKernel, adapter: NamingAdapter, body: ShapeRef, face: ShapeKey): ShapeKey[] {
  const topology = adapter.topology(body);
  const cos = Math.cos((TANGENT_DEGREES * Math.PI) / 180);
  // The edges between two different faces, by face.
  const across = new Map<ShapeKey, { edge: ShapeKey; other: ShapeKey }[]>();
  for (const e of topology.edges) {
    if (e.form !== 'normal' || e.faces.length !== 2) continue;
    const [a, b] = [e.faces[0]?.face, e.faces[1]?.face] as [ShapeKey, ShapeKey];
    if (a === b) continue;
    across.set(a, [...(across.get(a) ?? []), { edge: e.edge, other: b }]);
    across.set(b, [...(across.get(b) ?? []), { edge: e.edge, other: a }]);
  }
  const normalAt = (f: ShapeKey, at: V3): V3 | null => {
    try {
      const handle = adapter.handleOf(f);
      const { u, v } = k.uvFromPoint(handle, { x: at[0], y: at[1], z: at[2] });
      const n = k.surfaceNormal(handle, u, v);
      const l = Math.hypot(n.x, n.y, n.z);
      return l === 0 ? null : [n.x / l, n.y / l, n.z / l];
    } catch (e) {
      // No normal there (a pole, or a point off the face): the faces are not known to meet smoothly.
      if (e instanceof OcctError) return null;
      throw e;
    }
  };
  /** Whether `a` and `b` meet smoothly all along `edge`. Either orientation counts: a face's normal may be read reversed. */
  const smooth = (edge: ShapeKey, a: ShapeKey, b: ShapeKey): boolean => {
    const range = adapter.edgeRange(edge);
    if (!range) return false;
    const handle = adapter.handleOf(edge);
    return ALONG.every((t) => {
      const p = k.curvePointAtParam(handle, range[0] + t * (range[1] - range[0]));
      const at: V3 = [p.x, p.y, p.z];
      const [na, nb] = [normalAt(a, at), normalAt(b, at)];
      return na !== null && nb !== null && Math.abs(dot(na, nb)) >= cos;
    });
  };
  const chain: ShapeKey[] = [face];
  const seen = new Set<ShapeKey>([face]);
  const queue: ShapeKey[] = [face];
  while (queue.length > 0) {
    const current = queue.shift() as ShapeKey;
    for (const { edge, other } of across.get(current) ?? []) {
      if (seen.has(other) || !smooth(edge, current, other)) continue;
      seen.add(other);
      chain.push(other);
      queue.push(other);
    }
  }
  return chain;
}
