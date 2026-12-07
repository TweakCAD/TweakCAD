import type { GcsWrapper } from '@salusoft89/planegcs';
import { beforeAll, describe, expect, it } from 'vitest';
import { shellAction } from '../app/shellKeys';
import { closeOnEscape, escapeBehind } from '../components/escape';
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

  it('Escape that closes a menu goes no further: the tool and the sketch stay', () => {
    const t = openTestSession(gcs);
    t.session.setTool('line');
    t.click(10, 10);
    const press = () => Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' }) as KeyboardEvent;
    // In the order the keydown reaches them: the menu on the document, then the sketch and the shell on the window.
    let menuOpen = true;
    const listeners = [
      (e: KeyboardEvent) => {
        if (menuOpen) closeOnEscape(e, () => (menuOpen = false));
      },
      (e: KeyboardEvent) => escapeBehind(e, () => t.session.key(e)),
    ];
    const dispatch = (e: KeyboardEvent) => {
      for (const listen of listeners) listen(e);
      return e.defaultPrevented ? null : shellAction(e, { panel: false, section: false, sketching: true });
    };

    expect(dispatch(press())).toBeNull();
    expect(menuOpen).toBe(false);
    expect(t.session.tool).toBe('line');
    // The line's first click still holds: the next click draws it.
    t.click(30, 10);
    expect(t.inputs().curves).toHaveLength(1);
    // The next Escapes step back through the line and the tool, then reach nothing.
    const first = press();
    dispatch(first);
    expect(first.defaultPrevented).toBe(true);
    dispatch(press());
    expect(t.session.tool).toBe('select');
    const spare = press();
    expect(dispatch(spare)).toBeNull();
    expect(spare.defaultPrevented).toBe(false);
  });
});
