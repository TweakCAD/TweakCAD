import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { FrameDisplay } from '@tweakcad/worker/src/v2/service/types';
import { clickedOffset, offsetOf, worldOf } from './facePlacement';
import { quaternionFromAngles } from './placement';

/** Where a placement takes a direction of the derive's frame. */
const turned = (rotation: readonly number[], v: [number, number, number]) =>
  new THREE.Vector3(...v)
    .applyQuaternion(new THREE.Quaternion(...rotation))
    .toArray()
    .map((n) => Math.round(n * 1e9) / 1e9 + 0);
const round = (v: readonly number[]) => v.map((n) => Math.round(n * 1e9) / 1e9 + 0);

// The top face of a plate 6 thick on the ground, and the outer face of a wall at x = 116, as the `plane` mode frames them.
const TOP: FrameDisplay = { origin: [0, 6, 0], x: [1, 0, 0], y: [0, 0, -1], normal: [0, 1, 0] };
const WALL: FrameDisplay = { origin: [116, 0, 0], x: [0, 1, 0], y: [0, 0, 1], normal: [1, 0, 0] };

describe("a derive's frame on a face", () => {
  it('lies at its offset in the face frame, x and y on the face, z along the normal', () => {
    const p = worldOf(TOP, { position: [10, 17, -3.5], rotation: [0, 0, 0, 1] }, false);
    expect(round(p.position)).toEqual([10, 2.5, -17]);
    expect(turned(p.rotation, [0, 0, 1])).toEqual([0, 1, 0]);
    expect(turned(p.rotation, [1, 0, 0])).toEqual([1, 0, 0]);
  });

  it('flipped, its z points into the face', () => {
    const p = worldOf(WALL, { position: [31, -45, 0], rotation: [0, 0, 0, 1] }, true);
    expect(round(p.position)).toEqual([116, 31, -45]);
    expect(turned(p.rotation, [0, 0, 1])).toEqual([-1, 0, 0]);
  });

  it('reads back the offset a world placement makes', () => {
    const offset = { position: [3, -4, 2] as [number, number, number], rotation: quaternionFromAngles(0, 0, 30) };
    for (const flip of [false, true]) {
      const back = offsetOf(WALL, worldOf(WALL, offset, flip), flip);
      expect(round(back.position)).toEqual([3, -4, 2]);
      expect(turned(back.rotation, [1, 0, 0])).toEqual(turned(offset.rotation, [1, 0, 0]));
    }
  });
});

describe('a click on a plane', () => {
  it('puts the frame at the hit point to the whole millimetre, or at the origin without one', () => {
    expect(clickedOffset({ uv: [31.47, 45.46] })).toEqual(['31', '45', '0']);
    expect(clickedOffset({ uv: [-0.4, -12.5] })).toEqual(['0', '-12', '0']);
    expect(clickedOffset(null)).toEqual(['0', '0', '0']);
  });
});
