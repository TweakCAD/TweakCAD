import { describe, expect, it } from 'vitest';
import { ValueEvaluator } from '@tweakcad/format';
import { arrangementKept, arrangementOf, type Arrangement } from './sketchArrangement';

const shape = (o: Partial<Arrangement> = {}): Arrangement => ({
  lines: new Map(),
  arcs: new Map(),
  crossings: 0,
  sides: new Map(),
  ...o,
});

describe('arrangementKept', () => {
  it('keeps lines turning less than a right angle, arcs sweeping a little more or less, and no new crossings', () => {
    const before = shape({ lines: new Map([['l', [1, 0]]]), arcs: new Map([['a', 1]]) });
    const after = shape({ lines: new Map([['l', [0.1, 0.995]]]), arcs: new Map([['a', 1.5]]) });
    expect(arrangementKept(before, after)).toBe(true);
  });

  it('loses it when a line runs the other way, an arc turns over or an outline crosses itself', () => {
    const before = shape({ lines: new Map([['l', [0, 1]]]), arcs: new Map([['a', 1]]) });
    expect(arrangementKept(before, shape({ lines: new Map([['l', [0, -1]]]) }))).toBe(false);
    expect(arrangementKept(before, shape({ arcs: new Map([['a', 2 * Math.PI - 1]]) }))).toBe(false);
    expect(arrangementKept(before, shape({ ...before, crossings: 1 }))).toBe(false);
  });

  it('loses it when a point held at a distance goes to the other side, and keeps it when the point lands on the curve', () => {
    const before = shape({ sides: new Map([['d', 1]]) });
    expect(arrangementKept(before, shape({ sides: new Map([['d', -1]]) }))).toBe(false);
    expect(arrangementKept(before, shape({ sides: new Map([['d', 1]]) }))).toBe(true);
    expect(arrangementKept(before, shape())).toBe(true);
  });
});

describe('arrangementOf', () => {
  let n = 0;
  const val = (text: string) => ({ id: `val_${++n}`, def: { expr: { text, grammar: 1, refs: {} } } });
  const values = (s: object) =>
    new ValueEvaluator({ parts: [{ timeline: [{ inputs: s }], configurations: [] }], assemblies: [] } as never);
  const sidesAt = (px: number, py: number) => {
    const s = inputs(px, py);
    return arrangementOf(s, values(s)).sides;
  };
  const inputs = (px: number, py: number) => ({
    points: [
      { id: 'pt_a', x: 3, y: -37 },
      { id: 'pt_b', x: 3, y: -3 },
      { id: 'pt_c', x: 20, y: 0 },
      { id: 'pt_p', x: px, y: py },
    ],
    curves: [
      { id: 'crv_l', kind: 'line', start: 'pt_a', end: 'pt_b', construction: val('false') },
      { id: 'crv_c', kind: 'circle', center: 'pt_c', radius: 5, construction: val('false') },
    ],
    constraints: [
      {
        id: 'con_o',
        kind: 'distance',
        active: val('true'),
        a: { sketchStandard: { name: 'origin' } },
        b: { curve: { id: 'crv_l' } },
      },
      {
        id: 'con_p',
        kind: 'distance',
        active: val('true'),
        a: { curve: { id: 'crv_c' } },
        b: { point: { id: 'pt_p' } },
      },
      {
        id: 'con_x',
        kind: 'distance',
        active: val('true'),
        a: { point: { id: 'pt_p' } },
        b: { sketchStandard: { name: 'x' } },
      },
      {
        id: 'con_off',
        kind: 'distance',
        active: val('false'),
        a: { point: { id: 'pt_p' } },
        b: { curve: { id: 'crv_l' } },
      },
    ],
  });

  it('records the side of the line, circle or axis each distance holds a point on', () => {
    // The origin left of the upward line, the point inside the circle and above the x axis; the inactive one has none.
    expect(sidesAt(20, 4)).toEqual(
      new Map([
        ['con_o', 1],
        ['con_p', -1],
        ['con_x', 1],
      ]),
    );
    expect(sidesAt(40, -4)).toEqual(
      new Map([
        ['con_o', 1],
        ['con_p', 1],
        ['con_x', -1],
      ]),
    );
    // On the circle it has no side.
    expect(sidesAt(23, 4).has('con_p')).toBe(false);
  });
});
