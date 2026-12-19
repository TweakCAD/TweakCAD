/**
 * Tangent chains of faces, read from the display mesh, as shell picking
 * takes them. (The tangent chains of edges that fillet and chamfer picking
 * take are read on the body by the worker: `tangentChainBefore`.)
 */
import type { BodyMesh, Display, Key } from '@tweakcad/worker/src/v2/service/types';

type V3 = [number, number, number];

/** The angle within which two face normals at a shared edge count as tangent. */
const TANGENT_DEGREES = 8;

const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * The faces in `face`'s tangent chain, `face` first, read from the display
 * mesh: two faces of a body continue each other when they share at least
 * two mesh points (an edge between them) with normals within a few degrees
 * there. A chain is the faces reached that way, as shell picking takes them.
 */
export function tangentFaces(display: Display | null, face: Key): Key[] {
  for (const d of display?.definitions ?? []) {
    for (const b of d.bodies) {
      const m = b.mesh;
      for (let i = 2; i < m.faces.length; i += 3) if (m.faces[i] === face) return faceChain(m, face);
    }
  }
  return [face];
}

function faceChain(m: BodyMesh, face: Key): Key[] {
  let size = 0;
  for (let i = 0; i < m.positions.length; i++) size = Math.max(size, Math.abs(m.positions[i] as number));
  const step = Math.max(size * 1e-5, 1e-6);
  const cos = Math.cos((TANGENT_DEGREES * Math.PI) / 180);
  // At each mesh point, the faces that have a vertex there, with their normal.
  const at = new Map<string, { face: Key; normal: V3 }[]>();
  for (let i = 0; i + 2 < m.faces.length; i += 3) {
    const first = m.faces[i] as number;
    const count = m.faces[i + 1] as number;
    const key = m.faces[i + 2] as number;
    const seen = new Set<number>();
    for (let t = first; t < first + count; t++) {
      for (let c = 0; c < 3; c++) {
        const v = m.indices[3 * t + c] as number;
        if (seen.has(v)) continue;
        seen.add(v);
        const p = [0, 1, 2].map((k) => Math.round((m.positions[3 * v + k] as number) / step)).join(',');
        const normal: V3 = [m.normals[3 * v] as number, m.normals[3 * v + 1] as number, m.normals[3 * v + 2] as number];
        const list = at.get(p) ?? [];
        list.push({ face: key, normal });
        at.set(p, list);
      }
    }
  }
  // How many points each pair of faces shares with matching normals.
  const smooth = new Map<Key, Map<Key, number>>();
  for (const list of at.values()) {
    for (const a of list) {
      for (const b of list) {
        if (a.face === b.face || dot(a.normal, b.normal) < cos) continue;
        const row = smooth.get(a.face) ?? new Map<Key, number>();
        row.set(b.face, (row.get(b.face) ?? 0) + 1);
        smooth.set(a.face, row);
      }
    }
  }
  const chain: Key[] = [face];
  const queue = [face];
  while (queue.length > 0) {
    for (const [next, shared] of smooth.get(queue.shift() as Key) ?? []) {
      if (shared < 2 || chain.includes(next)) continue;
      chain.push(next);
      queue.push(next);
    }
  }
  return chain;
}
