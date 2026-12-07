import type { GcsWrapper } from '@salusoft89/planegcs';
import { beforeAll, describe, expect, it } from 'vitest';
import { shellAction } from '../app/shellKeys';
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

  it('Escape steps back out of the tool, then the selection, and never out of the sketch', () => {
    const t = openTestSession(gcs);
    const escape = { key: 'Escape', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
    const sketching = { panel: false, section: false, sketching: true };
    t.session.setTool('line');
    t.click(10, 10);
    t.click(30, 10);
    expect(t.key('Escape')).toBe(true);
    expect(t.key('Escape')).toBe(true);
    expect(t.session.tool).toBe('select');
    t.session.select([(t.inputs().curves as { id: string }[])[0]?.id as string]);
    expect(t.key('Escape')).toBe(true);
    expect(t.session.getState().selection).toEqual([]);
    // Nothing left for the sketch to step back from: the shell's Escape leaves the sketch open.
    expect(t.key('Escape')).toBe(false);
    expect(shellAction(escape, sketching)).toBeNull();
  });
});
