/**
 * While a feature panel is open nothing is deleted from the document, by any
 * path: the Delete key, a context menu in the timeline or a browser, or an
 * AI tool's command. A panel's picks stand on features, bodies and rows of
 * the document, and are shown selected, so a delete meant for the panel
 * would otherwise take what it picked out from under it. The refusal is set
 * on the editor, which every one of those paths dispatches through.
 */
import type { Editor, EditorCommand } from '@tweakcad/editor';
import type { AppStore } from './appState';

/** The commands that delete a feature, a part or an assembly, or a row of one. */
const DELETES = new Set<EditorCommand['type']>([
  'removeFeature',
  'removePart',
  'removeAssembly',
  'removePartRow',
  'removeAssemblyRow',
]);

export const UNDER_PANEL = 'nothing is deleted while a panel is open: close it first';

/** Why `command` is refused while a panel is open, or null. */
export function refusedUnderPanel(command: EditorCommand): string | null {
  return DELETES.has(command.type) ? UNDER_PANEL : null;
}

/** Refuses deletes on `editor` whenever `app` has a panel open; returns the function that stops following it. */
export function lockUnderPanel(editor: Editor, app: AppStore): () => void {
  let lift: (() => void) | null = null;
  const follow = () => {
    const open = app.getState().panel !== null;
    if (open && !lift) lift = editor.refuse(refusedUnderPanel);
    else if (!open && lift) {
      lift();
      lift = null;
    }
  };
  follow();
  const off = app.subscribe(follow);
  return () => {
    off();
    lift?.();
  };
}
