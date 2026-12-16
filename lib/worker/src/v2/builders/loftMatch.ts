/**
 * Which corner of each closed loft section starts it, and which way it runs,
 * so that the loft pairs the sections corner to corner as they are drawn.
 * Each section is read in its own plane's frame, centred and scaled to unit
 * size, and each one after the first starts and runs as lands closest to the
 * one before it. A section on a plane turned about the loft's axis turns its
 * frame with it, so the pairing follows the turn, however far, rather than
 * jumping to whichever corners lie nearest in space once the turn passes the
 * point where other corners come closer.
 */

export type V2 = readonly [number, number];

/** A closed section in its own plane's frame: its corners in order round it, and a point partway along the edge after each. */
export interface Loop {
  corners: readonly V2[];
  between: readonly V2[];
}

/** Where a section starts, as the index of its first corner, and whether it runs against its order. */
export interface Start {
  offset: number;
  reversed: boolean;
}

/** `loop`'s points centred on their mean and scaled to a mean squared distance of 1. */
function normalised(loop: Loop): Loop {
  const all = [...loop.corners, ...loop.between];
  const cx = all.reduce((s, p) => s + p[0], 0) / all.length;
  const cy = all.reduce((s, p) => s + p[1], 0) / all.length;
  const size = Math.sqrt(all.reduce((s, p) => s + (p[0] - cx) ** 2 + (p[1] - cy) ** 2, 0) / all.length) || 1;
  const map = (p: V2): V2 => [(p[0] - cx) / size, (p[1] - cy) / size];
  return { corners: loop.corners.map(map), between: loop.between.map(map) };
}

/** `loop` started at `start`: its corners, and the point on the edge after each, in the order it then runs. */
export function startedAt(loop: Loop, start: Start): Loop {
  const n = loop.corners.length;
  const at = (i: number) => ((i % n) + n) % n;
  const corners: V2[] = [];
  const between: V2[] = [];
  for (let j = 0; j < n; j++) {
    if (start.reversed) {
      corners.push(loop.corners[at(start.offset - j)] as V2);
      between.push(loop.between[at(start.offset - 1 - j)] as V2);
    } else {
      corners.push(loop.corners[at(start.offset + j)] as V2);
      between.push(loop.between[at(start.offset + j)] as V2);
    }
  }
  return { corners, between };
}

function distance(a: Loop, b: Loop): number {
  let sum = 0;
  for (let j = 0; j < a.corners.length; j++) {
    const [p, q] = [a.corners[j] as V2, b.corners[j] as V2];
    const [u, v] = [a.between[j] as V2, b.between[j] as V2];
    sum += (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (u[0] - v[0]) ** 2 + (u[1] - v[1]) ** 2;
  }
  return sum;
}

/** Below this, two starts land equally close and the first one tried is kept. */
const TIE = 1e-9;

/**
 * The start of each of `loops`, which all have the same number of corners:
 * the first as it is, each other one where it lands closest to the one
 * before it as that one starts. Of starts that land equally close, the one
 * nearest its own order is kept.
 */
export function matchLoops(loops: readonly Loop[]): Start[] {
  const starts: Start[] = [];
  let before: Loop | undefined;
  for (const loop of loops) {
    const own = normalised(loop);
    let best: Start = { offset: 0, reversed: false };
    if (before) {
      let closest = Number.POSITIVE_INFINITY;
      for (const reversed of [false, true]) {
        for (let offset = 0; offset < own.corners.length; offset++) {
          const d = distance(startedAt(own, { offset, reversed }), before);
          if (d < closest - TIE) [closest, best] = [d, { offset, reversed }];
        }
      }
    }
    starts.push(best);
    before = startedAt(own, best);
  }
  return starts;
}
