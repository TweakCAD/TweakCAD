import { describe, expect, it } from 'vitest';
import { glyphAxes, glyphLines } from './jointGlyph';

const lengthOf = (l: { from: number[]; to: number[] }) => Math.hypot(...l.from.map((v, i) => (l.to[i] ?? 0) - v));

describe('joint glyph', () => {
  it('names what each axis of the frame does: a slider slides, a revolute turns, a pin-slot both, a rigid joint nothing', () => {
    expect(glyphAxes(['tz'])).toEqual([{ axis: 'z', slides: true, turns: false }]);
    expect(glyphAxes(['rz'])).toEqual([{ axis: 'z', slides: false, turns: true }]);
    expect(glyphAxes(['tz', 'rz'])).toEqual([{ axis: 'z', slides: true, turns: true }]);
    expect(glyphAxes(['tx', 'rz'])).toEqual([
      { axis: 'x', slides: true, turns: false },
      { axis: 'z', slides: false, turns: true },
    ]);
    expect(glyphAxes([])).toEqual([]);
  });

  it('draws a triad, a moving axis through the origin, arrowheads where it slides and a ring where it turns', () => {
    // A rigid joint: the triad only, a quarter of the size.
    const rigid = glyphLines([], 20);
    expect(rigid).toHaveLength(3);
    expect(rigid.map(lengthOf)).toEqual([5, 5, 5]);

    // A slider along y: the y axis from -20 to 20 with two arrowheads of two strokes each.
    const slider = glyphLines(['ty'], 20).slice(3);
    expect(slider[0]).toEqual({ from: [0, -20, 0], to: [0, 20, 0], axis: 'y' });
    expect(slider).toHaveLength(5);
    expect(slider.slice(1).every((l) => Math.abs(l.from[1]!) === 20 && Math.abs(l.to[1]!) < 20)).toBe(true);

    // A revolute about z: the z axis and a ring a third of the size round it, in the xy plane.
    const revolute = glyphLines(['rz'], 30).slice(3);
    expect(revolute[0]).toEqual({ from: [0, 0, -30], to: [0, 0, 30], axis: 'z' });
    const ring = revolute.slice(1);
    expect(ring).toHaveLength(32);
    expect(ring.every((l) => Math.abs(Math.hypot(l.from[0]!, l.from[1]!) - 10) < 1e-9 && l.from[2] === 0)).toBe(true);
  });
});
