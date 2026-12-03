/**
 * Every keyboard shortcut, grouped, for the Keyboard settings. The rows are
 * read from the definitions the keys run from (the shell's keys, the
 * modelling tools' letters, the sketch's key map), so the list holds what
 * works and changes with it.
 */
import { SKETCH_KEYS } from '../sketcher';
import { getSaasState, isSaasAvailable } from '../storage/saasState';
import { modelToolGroups, sketchToolLabel } from './modeling/ribbons';
import { SHELL_SHORTCUTS, type KeyPress } from './shellKeys';

export interface ShortcutRow {
  /** The keys pressed together, as shown: e.g. ["Ctrl", "Shift", "S"]. */
  keys: string[];
  label: string;
}

export interface ShortcutGroup {
  title: string;
  rows: ShortcutRow[];
}

const KEY_NAMES: Record<string, string> = { Escape: 'Esc', '`': '`', Delete: 'Delete', Enter: 'Enter' };

/** A press's keys by name, with the Mac's Cmd and Option where `mac`. */
export function keyNames(press: KeyPress, mac: boolean): string[] {
  const keys: string[] = [];
  if (press.mod) keys.push(mac ? 'Cmd' : 'Ctrl');
  if (press.shift) keys.push('Shift');
  if (press.alt) keys.push(mac ? 'Option' : 'Alt');
  keys.push(KEY_NAMES[press.key] ?? press.key.toUpperCase());
  return keys;
}

export function shortcutGroups(mac: boolean): ShortcutGroup[] {
  const row = (press: KeyPress, label: string): ShortcutRow => ({ keys: keyNames(press, mac), label });
  const general = [
    ...SHELL_SHORTCUTS.map((s) => row(s.press, s.label)),
    row({ key: 's' }, 'Open the toolbox at the pointer'),
  ];
  // The component catalogue is the site's: its key works only where there is one.
  if (isSaasAvailable(getSaasState())) general.push(row({ key: 'i', mod: true }, 'Show or hide the components'));
  const modelling = modelToolGroups()
    .flatMap((g) => g.tools)
    .filter((t) => t.shortcut && (!t.available || t.available()))
    .map((t) => row({ key: t.shortcut as string }, t.label));
  const sketch = [
    ...Object.entries(SKETCH_KEYS).map(([key, target]) =>
      row({ key }, target === 'construction' ? 'Construction on or off' : sketchToolLabel(target)),
    ),
    row({ key: 'e' }, 'Extrude the selected profiles'),
    row({ key: 'Enter' }, 'Finish the spline, or confirm the offset'),
    row({ key: 'Delete' }, 'Delete the selection'),
    row({ key: 'Escape' }, 'Cancel the step in progress, then the tool, then the selection'),
  ];
  return [
    { title: 'General', rows: general },
    { title: 'Modelling', rows: modelling },
    { title: 'Sketch', rows: sketch },
  ];
}
