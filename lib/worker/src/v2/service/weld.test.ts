import { describe, expect, it } from 'vitest';
import { weldMesh } from './weld';

/** Two triangles of a square, each with its own copy of the shared corners, as a display mesh gives them. */
const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0]);

describe('mesh welding', () => {
  it('welds coincident vertices and drops collapsed triangles', () => {
    const welded = weldMesh(positions, new Uint32Array([0, 1, 2, 3, 4, 5, 0, 3, 1]));
    expect(welded.vertices.length / 3).toBe(4);
    expect([...welded.triangles]).toEqual([0, 1, 2, 0, 2, 3]);
    expect(welded.kept).toEqual([0, 1]);
  });
});
