import { describe, expect, it } from 'vitest';
import { resetUnpacking } from './ViewCubeOverlay';

describe('the view cube', () => {
  it('hands its canvas on with flipping and premultiplying off, as a new renderer on it expects', () => {
    const state = new Map<number, unknown>([
      [0x9240, true],
      [0x9241, true],
    ]);
    resetUnpacking({
      UNPACK_FLIP_Y_WEBGL: 0x9240,
      UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
      pixelStorei: (name: number, value: number | boolean) => void state.set(name, value),
    });
    expect([...state.values()]).toEqual([false, false]);
  });
});
