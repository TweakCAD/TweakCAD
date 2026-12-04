/**
 * `meshWhole` on the real kernel, with a mesher that leaves one face without
 * triangles as the kernel's sometimes does: the face is filled, the mesh is
 * closed, it faces out, and it holds the solid's volume.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OcctKernel, type Mesh, type ShapeHandle, type TessellateOptions } from 'occt-wasm';
import { meshWhole, type WholeMesh } from './meshFill';

let k: OcctKernel;

beforeAll(async () => {
  k = await OcctKernel.init();
});
afterAll(() => {
  k.releaseAll();
});

const DISPLAY: TessellateOptions = { linearDeflection: 0.05, angularDeflection: 0.1 };

/** The kernel, its mesher dropping the triangles of the face at `dropped` in `getSubShapes(shape, 'face')`. */
function dropping(dropped: number): OcctKernel {
  return new Proxy(k, {
    get(target, prop, receiver) {
      if (prop !== 'meshShape') {
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return (shape: ShapeHandle, options?: TessellateOptions): Mesh => {
        const m = target.meshShape(shape, options);
        const groups = m.faceGroups as Int32Array;
        const indexed = m.faceGroupsIndexed as Int32Array;
        const indices: number[] = [];
        const keptGroups: number[] = [];
        const keptIndexed: number[] = [];
        for (let i = 0; i < indexed.length; i++) {
          const [start, count, hash] = [
            groups[i * 3] as number,
            groups[i * 3 + 1] as number,
            groups[i * 3 + 2] as number,
          ];
          if (indexed[i] === dropped) continue;
          keptGroups.push(indices.length, count, hash);
          keptIndexed.push(indexed[i] as number);
          for (let j = start; j < start + count; j++) indices.push(m.indices[j] as number);
        }
        return {
          ...m,
          indices: Uint32Array.from(indices),
          triangleCount: indices.length / 3,
          faceGroups: Int32Array.from(keptGroups),
          faceGroupsIndexed: Int32Array.from(keptIndexed),
          faceCount: keptIndexed.length,
        };
      };
    },
  });
}

/** Edges used by other than two triangles, once points that coincide are taken as one. */
function unpairedEdges(m: WholeMesh): number {
  const ids = new Map<string, number>();
  const id = (v: number) => {
    const key = [0, 1, 2].map((c) => Math.round((m.positions[v * 3 + c] as number) * 1e4)).join(',');
    if (!ids.has(key)) ids.set(key, ids.size);
    return ids.get(key) as number;
  };
  const uses = new Map<string, number>();
  for (let t = 0; t < m.indices.length; t += 3) {
    const tri = [0, 1, 2].map((c) => id(m.indices[t + c] as number));
    for (let e = 0; e < 3; e++) {
      const [a, b] = [tri[e] as number, tri[(e + 1) % 3] as number];
      if (a === b) continue;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  }
  return [...uses.values()].filter((n) => n !== 2).length;
}

/** The volume a mesh encloses, positive when its triangles face out. */
function volume(m: WholeMesh): number {
  let v = 0;
  const p = (i: number) => [0, 1, 2].map((c) => m.positions[(m.indices[i] as number) * 3 + c] as number);
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [p(t), p(t + 1), p(t + 2)] as [number[], number[], number[]];
    v +=
      ((a[0] as number) * ((b[1] as number) * (c[2] as number) - (b[2] as number) * (c[1] as number)) -
        (a[1] as number) * ((b[0] as number) * (c[2] as number) - (b[2] as number) * (c[0] as number)) +
        (a[2] as number) * ((b[0] as number) * (c[1] as number) - (b[1] as number) * (c[0] as number))) /
      6;
  }
  return v;
}

/** The triangles a mesh gives the face at `index`. */
function trianglesOf(m: WholeMesh, index: number): number {
  let n = 0;
  for (let i = 0; i < m.faceGroupsIndexed.length; i++) {
    if (m.faceGroupsIndexed[i] === index) n += (m.faceGroups[i * 3 + 1] as number) / 3;
  }
  return n;
}

function faceIndex(shape: ShapeHandle, kind: string): number {
  return k.getSubShapes(shape, 'face').findIndex((f) => k.surfaceType(f) === kind);
}

describe('meshWhole', () => {
  it('leaves a mesh with every face as the kernel gave it', () => {
    const box = k.makeBox(10, 20, 30);
    const m = meshWhole(k, box, DISPLAY);
    expect(m.unfilled).toBe(0);
    expect(m.triangleCount).toBe(12);
    expect(unpairedEdges(m)).toBe(0);
  });

  it('fills a cone left empty with a fan from its apex: closed, facing out, its volume', () => {
    const cone = k.makeCone(5, 0, 10);
    const index = faceIndex(cone, 'cone');
    expect(index).toBeGreaterThanOrEqual(0);
    const broken = meshWhole(dropping(index), cone, DISPLAY);
    expect(broken.unfilled).toBe(0);
    expect(trianglesOf(broken, index)).toBeGreaterThan(0);
    expect(unpairedEdges(broken)).toBe(0);
    // A fan has no inner points, so it lies a little inside a curved face: within 1 % of the solid.
    expect(Math.abs(volume(broken) / k.getVolume(cone) - 1)).toBeLessThan(0.01);
  });

  it('fills a flat face left empty with a fan from its border', () => {
    const box = k.makeBox(10, 20, 30);
    const index = faceIndex(box, 'plane');
    const broken = meshWhole(dropping(index), box, DISPLAY);
    expect(broken.unfilled).toBe(0);
    expect(trianglesOf(broken, index)).toBeGreaterThan(0);
    expect(unpairedEdges(broken)).toBe(0);
    expect(volume(broken)).toBeCloseTo(6000, 3);
  });

  it('fills an empty face of a pin with a pointed end, between its cylinder and its cone', () => {
    const pin = k.fuse(k.makeCylinder(2, 10), k.translate(k.makeCone(2, 0, 3), 0, 0, 10));
    const index = faceIndex(pin, 'cone');
    const broken = meshWhole(dropping(index), pin, DISPLAY);
    expect(broken.unfilled).toBe(0);
    expect(unpairedEdges(broken)).toBe(0);
    expect(Math.abs(volume(broken) / k.getVolume(pin) - 1)).toBeLessThan(0.01);
  });
});
