import { describe, expect, it } from 'vitest';
import { asciiStl, binaryStl } from './stl';

/**
 * A square as two triangles, plus one whose last two corners are separate
 * vertices at the same point, as a tessellation leaves at a sphere's pole.
 */
const mesh = {
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0]),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3, 0, 2, 4]),
};

describe('STL writing', () => {
  it('leaves out a triangle with two equal corners', () => {
    const binary = binaryStl([mesh]);
    const count = new DataView(binary.buffer).getUint32(80, true);
    expect(count).toBe(2);
    expect(binary.length).toBe(84 + 50 * 2);
    expect(asciiStl([mesh]).match(/facet normal/g)).toHaveLength(2);
  });
});
