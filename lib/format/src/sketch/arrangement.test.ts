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

describe('tangent contacts', () => {
  it('meets a tangent line at its own end, not at a tangent point found beside it', () => {
    // A lever: two circles and the lines tangent to both, as solved. Where a line ends
    // on the small circle, the tangent point found from the curves lies 3e-5 mm along.
    const sketch = new SketchBuilder()
      .circle('big', 0, 0, 20)
      .circle('small', 80, 0, 12)
      .segment('upper', [2.000007804281592, 19.89974795777259], [81.2000280602042, 11.93984642512281])
      .segment('lower', [2.0000078093025606, -19.89974795726796], [81.20002806105013, -11.939846425037786]);
    const arrangement = buildArrangement(sketch.build());
    expect(arrangement.vertices).toHaveLength(4);
    for (const live of arrangement.curves) {
      expect(live.edges).toHaveLength(live.source.shape.kind === 'line' ? 1 : 2);
      for (const e of live.edges) expect(live.curve.spanLength(e.t0, e.t1)).toBeGreaterThan(1);
    }
  });
});
