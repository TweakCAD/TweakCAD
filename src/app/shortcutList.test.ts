import { describe, expect, it } from 'vitest';
import { SKETCH_KEYS } from '../sketcher';
import { modelToolGroups } from './modeling/ribbons';
import { keyNames, shortcutGroups } from './shortcutList';

describe('the shortcut list', () => {
  it('names Ctrl and Alt, or Cmd and Option on a Mac', () => {
    expect(keyNames({ key: 's', mod: true, shift: true }, false)).toEqual(['Ctrl', 'Shift', 'S']);
    expect(keyNames({ key: 'n', mod: true, alt: true }, true)).toEqual(['Cmd', 'Option', 'N']);
    expect(keyNames({ key: 'Escape' }, false)).toEqual(['Esc']);
  });

  it('lists general, modelling and sketch keys', () => {
    expect(shortcutGroups(false).map((g) => g.title)).toEqual(['General', 'Modelling', 'Sketch']);
  });

  it('lists every modelling tool letter the ribbon offers, by the tool name', () => {
    const modelling = shortcutGroups(false).find((g) => g.title === 'Modelling')?.rows ?? [];
    const offered = modelToolGroups()
      .flatMap((g) => g.tools)
      .filter((t) => t.shortcut && (!t.available || t.available()));
    expect(modelling).toEqual(offered.map((t) => ({ keys: [t.shortcut], label: t.label })));
    expect(modelling).toContainEqual({ keys: ['E'], label: 'Extrude' });
  });

  it('lists every sketch letter the session answers', () => {
    const sketch = shortcutGroups(false).find((g) => g.title === 'Sketch')?.rows ?? [];
    for (const key of Object.keys(SKETCH_KEYS)) expect(sketch.some((r) => r.keys[0] === key.toUpperCase())).toBe(true);
    expect(sketch).toContainEqual({ keys: ['L'], label: 'Line' });
    expect(sketch).toContainEqual({ keys: ['X'], label: 'Construction on or off' });
  });
});
