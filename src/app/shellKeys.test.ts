import { describe, expect, it } from 'vitest';
import { SHELL_SHORTCUTS, shellAction, type ShellKey, type ShellState } from './shellKeys';

const press = (key: string, mods: Partial<Omit<ShellKey, 'key'>> = {}): ShellKey => ({
  key,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});
const idle: ShellState = { panel: false, section: false, sketching: false };

describe('shell keys', () => {
  it('undoes, redoes and works with files under Ctrl or Cmd', () => {
    expect(shellAction(press('z', { ctrlKey: true }), idle)).toBe('undo');
    expect(shellAction(press('Z', { metaKey: true, shiftKey: true }), idle)).toBe('redo');
    expect(shellAction(press('y', { ctrlKey: true }), idle)).toBe('redo');
    expect(shellAction(press('s', { ctrlKey: true }), idle)).toBe('save');
    expect(shellAction(press('S', { ctrlKey: true, shiftKey: true }), idle)).toBe('saveAs');
    expect(shellAction(press('o', { ctrlKey: true }), idle)).toBe('open');
    expect(shellAction(press('n', { ctrlKey: true, altKey: true }), idle)).toBe('new');
    expect(shellAction(press('n', { ctrlKey: true }), idle)).toBeNull();
  });

  it('toggles the console with the backtick, not with Ctrl held', () => {
    expect(shellAction(press('`'), idle)).toBe('console');
    expect(shellAction(press('`', { ctrlKey: true }), idle)).toBeNull();
  });

  it('steps back with Escape: the panel, then the section view, then the selection, never out of a sketch', () => {
    expect(shellAction(press('Escape'), { panel: true, section: true, sketching: true })).toBe('closePanel');
    expect(shellAction(press('Escape'), { panel: false, section: true, sketching: true })).toBe('endSection');
    expect(shellAction(press('Escape'), { panel: false, section: false, sketching: true })).toBeNull();
    expect(shellAction(press('Escape'), idle)).toBe('deselect');
  });

  it('stops a build that offers Stop with Escape once no panel or sketch takes the key', () => {
    const building: ShellState = { ...idle, stoppable: true };
    // An open panel takes Escape first: it closes, and the build behind it goes on.
    expect(shellAction(press('Escape'), { ...building, panel: true })).toBe('closePanel');
    // In a sketch, Escape stays the sketch's.
    expect(shellAction(press('Escape'), { ...building, sketching: true })).toBeNull();
    // With nothing open, Escape stops the build, before the section view or the selection.
    expect(shellAction(press('Escape'), building)).toBe('stopBuild');
    expect(shellAction(press('Escape'), { ...building, section: true })).toBe('stopBuild');
    // Typing in a field, Escape is the field's.
    expect(shellAction(press('Escape'), { ...building, typing: true })).toBeNull();
  });

  it('deletes selected features while modelling with no panel open only', () => {
    expect(shellAction(press('Delete'), idle)).toBe('delete');
    expect(shellAction(press('Backspace'), idle)).toBe('delete');
    expect(shellAction(press('Delete'), { ...idle, sketching: true })).toBeNull();
    // A panel's picks show selected; Delete leaves them, and the features they name, in the document.
    expect(shellAction(press('Delete'), { ...idle, panel: true })).toBeNull();
    expect(shellAction(press('Backspace'), { ...idle, panel: true })).toBeNull();
    expect(shellAction(press('x'), idle)).toBeNull();
  });

  it('keeps the document keys and closing a panel while typing in a field, and leaves the rest to the field', () => {
    const typing: ShellState = { ...idle, typing: true };
    expect(shellAction(press('s', { ctrlKey: true }), typing)).toBe('save');
    expect(shellAction(press('S', { ctrlKey: true, shiftKey: true }), typing)).toBe('saveAs');
    expect(shellAction(press('o', { metaKey: true }), typing)).toBe('open');
    expect(shellAction(press('n', { ctrlKey: true, altKey: true }), typing)).toBe('new');
    expect(shellAction(press('z', { ctrlKey: true }), typing)).toBe('undo');
    expect(shellAction(press('y', { ctrlKey: true }), typing)).toBe('redo');
    expect(shellAction(press('Escape'), { ...typing, panel: true })).toBe('closePanel');
    expect(shellAction(press('Escape'), { ...typing, section: true })).toBeNull();
    expect(shellAction(press('`'), typing)).toBeNull();
    expect(shellAction(press('Backspace'), typing)).toBeNull();
  });
});

describe('the shell keys the Keyboard settings list', () => {
  it('each do what they are listed as doing, under Ctrl and under Cmd', () => {
    for (const { press: p, action } of SHELL_SHORTCUTS) {
      for (const mod of ['ctrlKey', 'metaKey'] as const) {
        const e = press(p.key, { [mod]: p.mod ?? false, shiftKey: p.shift ?? false, altKey: p.alt ?? false });
        expect(shellAction(e, { panel: action === 'closePanel', section: false, sketching: false })).toBe(action);
      }
    }
  });
});
