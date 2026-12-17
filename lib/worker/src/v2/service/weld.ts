/**
 * The clean-up every mesh export (STL, 3MF) shares before writing: a
 * tessellation can repeat a corner, as at a sphere's pole, and a triangle
 * with two equal corners is a zero-area facet slicers report as an error.
 */

/**
 * A mesh with coincident vertices merged, so faces share the vertices along
 * their common edges and a slicer reads a closed surface. Triangles that
 * collapse to a line or a point are dropped; `kept` gives each remaining
 * triangle's index in the input.
 */
export function weldMesh(
  positions: Float32Array,
  indices: Uint32Array,
): { vertices: Float32Array; triangles: Uint32Array; kept: number[] } {
  const remap = new Uint32Array(positions.length / 3);
  const indexOf = new Map<string, number>();
  const out: number[] = [];
  for (let v = 0; v < remap.length; v++) {
    const x = positions[3 * v] ?? 0;
    const y = positions[3 * v + 1] ?? 0;
    const z = positions[3 * v + 2] ?? 0;
    // Number formatting maps -0 and 0 to the same key.
    const key = `${x},${y},${z}`;
    let idx = indexOf.get(key);
    if (idx === undefined) {
      idx = out.length / 3;
      indexOf.set(key, idx);
      out.push(x, y, z);
    }
    remap[v] = idx;
  }
  const tris: number[] = [];
  const kept: number[] = [];
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = remap[indices[i] ?? 0] ?? 0;
    const b = remap[indices[i + 1] ?? 0] ?? 0;
    const c = remap[indices[i + 2] ?? 0] ?? 0;
    if (a !== b && b !== c && a !== c) {
      tris.push(a, b, c);
      kept.push(i / 3);
    }
  }
  return { vertices: new Float32Array(out), triangles: new Uint32Array(tris), kept };
}
