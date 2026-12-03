import type { GcsWrapper } from '@salusoft89/planegcs';
import { beforeAll, describe, expect, it } from 'vitest';
import { SKETCH_KEYS, sketchKeyFor } from './session';
import { openTestSession } from './testKit';
import { loadTestSolver } from './testSetup';

let gcs: GcsWrapper;
beforeAll(async () => {
  gcs = await loadTestSolver();
});

describe('sketch keys', () => {
  it('pick the tool each letter names, with or without Shift', () => {
    for (const [key, target] of Object.entries(SKETCH_KEYS)) {
      if (target === 'construction') continue;
      const t = openTestSession(gcs);
      expect(t.key(key)).toBe(true);
      expect(t.session.tool).toBe(target);
      const shifted = openTestSession(gcs);
      shifted.key(key.toUpperCase(), { shiftKey: true });
      expect(shifted.session.tool).toBe(target);
    }
  });

  it('turn construction on and off with its letter', () => {
    const t = openTestSession(gcs);
    const before = t.session.getState().construction;
    t.key(sketchKeyFor('construction')?.toLowerCase() as string);
    expect(t.session.getState().construction).toBe(!before);
  });

  it('give each tool one letter, as the ribbon shows it', () => {
    expect(sketchKeyFor('line')).toBe('L');
    expect(sketchKeyFor('construction')).toBe('X');
    expect(sketchKeyFor('spline')).toBeUndefined();
    expect(new Set(Object.values(SKETCH_KEYS)).size).toBe(Object.keys(SKETCH_KEYS).length);
  });
});
