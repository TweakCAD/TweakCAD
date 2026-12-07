import { describe, expect, it } from 'vitest';
import { arrangementKept, type Arrangement } from './sketchArrangement';

const shape = (o: Partial<Arrangement> = {}): Arrangement => ({
  lines: new Map(),
  arcs: new Map(),
  crossings: 0,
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
});
