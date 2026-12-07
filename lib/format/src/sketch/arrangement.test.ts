import { describe, expect, it } from 'vitest';
import { buildArrangement } from './arrangement';
import { splineShape } from './equivalents';
import { drawn, SketchBuilder } from './fixtures';
import type { Vec2 } from './types';

describe('curve ends', () => {
  it('ends a spline at its own end where a line meets it there', () => {
    // A gear flank: the tip line's contact with it is found a hair before its end.
    const flank: Vec2[] = [
      [18.712, 1.754],
      [19.682, 1.635],
      [20.709, 1.31],
      [21.222, 1.09],
      [21.989, 0.695],
    ];
    const sketch = new SketchBuilder();
    for (const sign of [1, -1]) {
      const ids = flank.map(([x, y], i) => {
        const id = `${sign > 0 ? 'u' : 'l'}${i}`;
        sketch.point(id, x, sign * y);
        return id;
      });
      sketch.add(drawn(`s${sign > 0 ? 'u' : 'l'}`), splineShape(flank.map(([x, y]) => [x, sign * y])), {
        kind: 'points',
        start: ids[0]!,
        end: ids[4]!,
        through: ids.slice(1, 4),
      });
    }
    sketch.line('tip', 'u4', 'l4');
    const arrangement = buildArrangement(sketch.build());
    for (const live of arrangement.curves.filter((c) => c.source.shape.kind === 'nurbs')) {
      const ts = live.edges.flatMap((e) => [e.t0, e.t1]);
      expect(Math.min(...ts)).toBe(live.curve.tMin);
      expect(Math.max(...ts)).toBe(live.curve.tMax);
    }
  });
});
