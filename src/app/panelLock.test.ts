import { describe, expect, it } from 'vitest';
import { Editor, seededIds } from '@tweakcad/editor';
import { DocBuilder } from '@tweakcad/worker/src/v2/docBuilder';
import { createAppStore } from './appState';
import { lockUnderPanel, UNDER_PANEL } from './panelLock';

/** A plate: a sketch and the extrude made from it. */
function plate(): { editor: Editor; extrude: string } {
  const d = new DocBuilder();
  const s = d.sketch('xy', (x) => x.rect(0, 0, 60, 40));
  const extrude = d.extrude({ sketch: s.feature, profiles: [s.region([1, 1])], sides: [{ distance: '10 mm' }] });
  return { editor: new Editor(d.document(), { ids: seededIds(3) }), extrude };
}

describe('nothing is deleted from under an open panel', () => {
  it('refuses a delete by any path while a panel is open, and allows it once the panel closes', () => {
    const { editor, extrude } = plate();
    const app = createAppStore();
    const stop = lockUnderPanel(editor, app);
    app.setState({ panel: { kind: 'core.fillet' } as never });
    // A context menu or an AI tool dispatches the same command as the Delete key.
    expect(editor.dispatch({ type: 'removeFeature', feature: extrude })).toEqual({
      ok: false,
      error: { code: 'not-allowed', message: UNDER_PANEL },
    });
    // The panel's own edits go through.
    expect(editor.dispatch({ type: 'renameFeature', feature: extrude, name: 'Plate' }).ok).toBe(true);
    app.setState({ panel: null });
    expect(editor.dispatch({ type: 'removeFeature', feature: extrude }).ok).toBe(true);
    editor.undo();
    // Stopped, it no longer follows panels.
    stop();
    app.setState({ panel: { kind: 'core.fillet' } as never });
    expect(editor.dispatch({ type: 'removeFeature', feature: extrude }).ok).toBe(true);
  });
});
