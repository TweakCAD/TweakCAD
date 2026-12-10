import { describe, expect, it } from 'vitest';
import { matchLoops, startedAt, type Loop, type V2 } from './loftMatch';

/** A w × h rectangle's corners from (−w/2, −h/2) anticlockwise, turned by `turn` degrees, and its edge midpoints. */
function rectangle(w: number, h: number, turn = 0, first = 0): Loop {
  const a = (turn * Math.PI) / 180;
  const rot = ([x, y]: V2): V2 => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
  const base: V2[] = [
    [-w / 2, -h / 2],
    [w / 2, -h / 2],
    [w / 2, h / 2],
    [-w / 2, h / 2],
  ];
  const corners = [...base.slice(first), ...base.slice(0, first)].map(rot);
  const between = corners.map((p, i) => {
    const q = corners[(i + 1) % 4] as V2;
    return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] as V2;
  });
  return { corners, between };
}

describe('matching loft sections', () => {
  it('pairs the same rectangle corner for corner, however its frame is turned', () => {
    // In its own frame a section on a turned plane is not turned at all.
    for (const first of [0, 1, 2, 3]) {
      const [, start] = matchLoops([rectangle(40, 20), rectangle(40, 20, 0, first)]);
      expect(startedAt(rectangle(40, 20, 0, first), start!).corners[0]).toEqual([-20, -10]);
    }
  });

  it('pairs a rectangle turned in its own frame with the corners it turned from, up to a quarter turn', () => {
    expect(matchLoops([rectangle(40, 20), rectangle(40, 20, 30)])[1]).toEqual({ offset: 0, reversed: false });
    expect(matchLoops([rectangle(40, 20), rectangle(40, 20, -30)])[1]).toEqual({ offset: 0, reversed: false });
  });

  it('runs a section drawn the other way round against its order', () => {
    const drawn = rectangle(40, 20);
    const backwards: Loop = {
      corners: [...drawn.corners].reverse(),
      between: [...drawn.between].reverse().map((_, i, all) => all[(i + 1) % 4] as V2),
    };
    const [, start] = matchLoops([drawn, backwards]);
    expect(start!.reversed).toBe(true);
    expect(startedAt(backwards, start!)).toEqual(drawn);
  });

  it('pairs sections of different sizes by shape, not by distance', () => {
    expect(matchLoops([rectangle(40, 20), rectangle(8, 4, 0, 2)])[1]).toEqual({ offset: 2, reversed: false });
  });
});
