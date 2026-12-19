/**
 * The app's own keys: Ctrl+Z undo, Ctrl+Y or Ctrl+Shift+Z redo, Ctrl+S save
 * (with Shift, Save As), Ctrl+O open, Ctrl+Alt+N new, the backtick toggles
 * the console, Escape steps back (closes the panel, stops a build of the
 * document that offers Stop, ends the section view, or clears the selection
 * while modelling, the first that applies; in a sketch it stops no build and
 * never leaves the sketch, which Finish Sketch ends),
 * Delete removes the selected features while modelling with no panel open.
 *
 * With the cursor in a text field the Ctrl/Cmd keys still act on the
 * document and Escape still closes an open panel; the other keys (the
 * backtick, Delete, Escape with no panel) are the field's.
 */
export type ShellAction =
  | 'undo'
  | 'redo'
  | 'save'
  | 'saveAs'
  | 'open'
  | 'new'
  | 'console'
  | 'closePanel'
  | 'stopBuild'
  | 'endSection'
  | 'deselect'
  | 'delete';

export interface ShellKey {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export interface ShellState {
  panel: boolean;
  section: boolean;
  sketching: boolean;
  /** A build of the document is running that Stop can end. */
  stoppable?: boolean;
  /** The key goes to a text field. */
  typing?: boolean;
}

/** What a key press does in the shell, or null for a key it leaves alone. */
export function shellAction(e: ShellKey, s: ShellState): ShellAction | null {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && key === 'z' && !e.shiftKey) return 'undo';
  if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) return 'redo';
  if (mod && key === 's') return e.shiftKey ? 'saveAs' : 'save';
  if (mod && key === 'o') return 'open';
  if (mod && e.altKey && key === 'n') return 'new';
  if (s.typing) return e.key === 'Escape' && s.panel ? 'closePanel' : null;
  if (e.key === '`' && !mod) return 'console';
  if (e.key === 'Escape') {
    if (s.panel) return 'closePanel';
    if (s.stoppable && !s.sketching) return 'stopBuild';
    return s.section ? 'endSection' : s.sketching ? null : 'deselect';
  }
  // A panel's picks are shown selected: Delete must not take them out of the document.
  if ((e.key === 'Delete' || e.key === 'Backspace') && !s.sketching && !s.panel) return 'delete';
  return null;
}

/** A key press as the Keyboard settings show it: `mod` is Ctrl, or Cmd on a Mac. */
export interface KeyPress {
  key: string;
  mod?: boolean;
  shift?: boolean;
  alt?: boolean;
}

/** The shell's keys as the Keyboard settings list them; `shellKeys.test.ts` presses each one. */
export const SHELL_SHORTCUTS: readonly { press: KeyPress; action: ShellAction; label: string }[] = [
  { press: { key: 'z', mod: true }, action: 'undo', label: 'Undo' },
  { press: { key: 'y', mod: true }, action: 'redo', label: 'Redo' },
  { press: { key: 'z', mod: true, shift: true }, action: 'redo', label: 'Redo' },
  { press: { key: 's', mod: true }, action: 'save', label: 'Save' },
  { press: { key: 's', mod: true, shift: true }, action: 'saveAs', label: 'Save as' },
  { press: { key: 'o', mod: true }, action: 'open', label: 'Open' },
  { press: { key: 'n', mod: true, alt: true }, action: 'new', label: 'New' },
  { press: { key: '`' }, action: 'console', label: 'Show or hide the console' },
  {
    press: { key: 'Escape' },
    action: 'closePanel',
    label: 'Close the panel, stop the build, end the section view or clear the selection',
  },
  { press: { key: 'Delete' }, action: 'delete', label: 'Delete the selected features' },
];
