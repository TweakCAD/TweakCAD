import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { STANDARD_FRAMES } from './ModelScene';
import { EMPTY_SIZE, originSizes } from './originSize';

const box = (min: [number, number, number], max: [number, number, number]) =>
  new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max));

describe('origin sizes', () => {
  it('are the fixed size, centred, with no bodies', () => {
    const s = originSizes(new THREE.Box3(), STANDARD_FRAMES);
    expect(s.planes.xy).toEqual({
      u: { min: -EMPTY_SIZE / 2, max: EMPTY_SIZE / 2 },
      v: { min: -EMPTY_SIZE / 2, max: EMPTY_SIZE / 2 },
    });
    expect(s.axes.y).toEqual({ min: -EMPTY_SIZE / 2, max: EMPTY_SIZE / 2 });
  });

  it('cover the bodies and the origin, 5 % larger', () => {
    // A 400 tall, 200 wide, 100 deep model standing on the origin.
    const s = originSizes(box([0, 0, 0], [200, 400, 100]), STANDARD_FRAMES);
    expect(s.axes.y.min).toBeCloseTo(-10, 9);
    expect(s.axes.y.max).toBeCloseTo(410, 9);
    expect(s.axes.x.min).toBeCloseTo(-5, 9);
    expect(s.axes.x.max).toBeCloseTo(205, 9);
    // XY: u along +X, v along +Y.
    expect(s.planes.xy.u.max).toBeCloseTo(205, 9);
    expect(s.planes.xy.v.max).toBeCloseTo(410, 9);
  });

  it('follow each plane frame, so a plane whose axis points the other way covers the bodies too', () => {
    // XZ's v points along -Z: bodies at positive Z sit at negative v.
    const s = originSizes(box([0, 0, 0], [10, 10, 100]), STANDARD_FRAMES);
    expect(s.planes.xz.v.min).toBeCloseTo(-102.5, 9);
    expect(s.planes.xz.v.max).toBeCloseTo(2.5, 9);
  });

  it('reach the origin when the bodies stand away from it', () => {
    const s = originSizes(box([100, 100, 100], [150, 150, 150]), STANDARD_FRAMES);
    expect(s.axes.x.min).toBeLessThan(0);
    expect(s.axes.x.max).toBeGreaterThan(150);
  });

  it('give a direction the bodies have no depth in a fifth of the model size', () => {
    // A flat 100 × 100 plate in the XY plane: Z has no extent.
    const s = originSizes(box([-50, -50, 0], [50, 50, 0]), STANDARD_FRAMES);
    expect(s.axes.z.max - s.axes.z.min).toBeCloseTo(20, 9);
    expect(s.axes.z.min).toBeCloseTo(-10, 9);
  });
});
