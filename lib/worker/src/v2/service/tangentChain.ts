/**
 * The tangent chain of an edge of a body, read from the body's exact
 * geometry: two edges continue each other when they share an end vertex
 * and leave it in opposite directions, within a degree. A chain is the
 * edges reached that way from one edge, as fillet and chamfer picking takes
 * them.
 */
import type { OcctKernel } from 'occt-wasm';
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

/** The edges in `edge`'s tangent chain on body `body`, `edge` first. */
export function tangentChain(k: OcctKernel, adapter: NamingAdapter, body: ShapeRef, edge: ShapeKey): ShapeKey[] {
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
      }
    }
  }
  return chain;
}
