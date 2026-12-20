/**
 * Writing an assembly edit: the edit is written at once, so nothing that
 * happens while the model builds (another panel, another edit) can drop it;
 * the pose its solve gives (12.2: instance placements and joint states) is
 * then written back into the edit's own undo step once the build of it is
 * shown. So the stored pose is the one the document's joints solve to, and
 * undoing the edit puts the instances back where they were.
 *
 * A drive (Drive Joint) is solved first, as a preview: a drive whose joints
 * cannot all hold is refused before anything is written.
 */
import { CommandError, Editor, formatRefusals, type Doc, type EditorCommand } from '@tweakcad/editor';
import type { Display, Drive } from '@tweakcad/worker/src/v2/service/types';
import { consoleLog } from '../console';
import type { AppServices } from '../services';
import { driveOutcome, solvedCommands } from './assembly';

export type Written = { ok: true } | { ok: false; message: string };

/** Runs `commands` in order on `editor` as one undo step; throws `CommandError` at the first refusal. */
function runAll(editor: Editor, commands: readonly EditorCommand[]): void {
  for (const c of commands) {
    const r = editor.dispatch(c);
    if (!r.ok) throw new CommandError(r.error.code, r.error.message);
  }
}

/** The document `commands` make from `doc`, unchecked, or why they cannot be run. */
export function candidateOf(
  doc: Doc,
  commands: readonly EditorCommand[],
): { ok: true; doc: Doc } | { ok: false; message: string } {
  const scratch = new Editor(doc, { validate: () => [] });
  try {
    scratch.transaction('Preview', () => runAll(scratch, commands));
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  const refusals = formatRefusals(scratch.document);
  if (refusals.length > 0) return { ok: false, message: (refusals[0] as { message: string }).message };
  return { ok: true, doc: scratch.document };
}

/** Waits until the newest requested document is shown, and returns its display. */
export async function shownDisplay(services: AppServices): Promise<Display | null> {
  do await services.scheduler.whenIdle();
  while (services.scheduler.busy);
  return services.display.getState().display;
}

/**
 * Writes `commands` at once as one undo step labelled `label`; `solved`
 * settles once the pose they solve to is written back into that step. The
 * pose comes from the first build of the edited document that is shown;
 * when another edit comes first, the edit's step is left as written and
 * the pose is that edit's to write. A refusal writes nothing.
 */
export function writeSolved(
  services: AppServices,
  label: string,
  commands: readonly EditorCommand[],
): { ok: true; solved: Promise<void> } | { ok: false; message: string } {
  const { editor } = services;
  const candidate = candidateOf(editor.document, commands);
  if (!candidate.ok) return candidate;
  try {
    editor.transaction(label, () => runAll(editor, commands));
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  const assemblies = Array.isArray(editor.document.assemblies) ? editor.document.assemblies.length : 0;
  return { ok: true, solved: assemblies > 0 ? writePose(services, label) : Promise.resolve() };
}

/** Writes the pose of the editor's newest revision into its undo step once its build is shown, if no edit came first. */
function writePose(services: AppServices, label: string): Promise<void> {
  const { editor, display } = services;
  const revision = editor.store.revision;
  return new Promise((resolve) => {
    let offDisplay = () => {};
    let offStore = () => {};
    const done = () => {
      offDisplay();
      offStore();
      resolve();
    };
    const look = () => {
      if (editor.store.revision !== revision) return done();
      const shown = display.getState();
      // A build of it that failed leaves the stored pose; the next solve starts from it.
      if (shown.error !== null && !services.scheduler.busy) return done();
      if (!shown.display || shown.preview || shown.revision !== revision) return;
      if (shown.error === null && !editor.store.inTransaction) {
        const solved = solvedCommands(editor.document, shown.display);
        if (solved.length > 0) {
          try {
            editor.amend(label, () => runAll(editor, solved));
          } catch (e) {
            // A pose the document refuses stays unwritten, and the console says why.
            if (!(e instanceof CommandError)) throw e;
            consoleLog('warn', `${label}: the solved pose could not be written: ${e.message}`, 'assembly');
          }
        }
      }
      done();
    };
    offStore = editor.store.subscribe(look);
    offDisplay = display.subscribe(look);
    look();
  });
}

/** What `commitSolved` returns when it was called off while the solve was waiting. */
export const CANCELLED = 'Cancelled';

/**
 * Writes `commands` as one undo step labelled `label`, with the pose they
 * solve to written back, and settles once both are written (`writeSolved`).
 *
 * A `drive` has the solve hold that joint (Drive Joint): the candidate
 * document is evaluated as a preview first, the pose is read from that
 * preview's display only, and the preview is cleared again afterwards; a
 * drive whose joints cannot all hold is refused, in words, and nothing is
 * written. `live` is asked once its solve is shown: false (the panel that
 * asked was closed) writes nothing.
 */
export async function commitSolved(
  services: AppServices,
  label: string,
  commands: readonly EditorCommand[],
  live: () => boolean = () => true,
  solve: { drive?: Drive } = {},
): Promise<Written> {
  if (!solve.drive) {
    const written = writeSolved(services, label, commands);
    if (!written.ok) return written;
    await written.solved;
    return { ok: true };
  }
  const { editor, scheduler } = services;
  const candidate = candidateOf(editor.document, commands);
  if (!candidate.ok) return candidate;
  const assemblies = Array.isArray(candidate.doc.assemblies) ? candidate.doc.assemblies.length : 0;
  let solved: EditorCommand[] = [];
  try {
    if (assemblies > 0) {
      scheduler.setPreview(candidate.doc, solve);
      const display = await shownDisplay(services);
      if (!live()) return { ok: false, message: CANCELLED };
      // Another preview set while this one waited: its display is not this candidate's.
      if (scheduler.previewDocument !== candidate.doc)
        return { ok: false, message: 'The model changed before it was solved; try again' };
      const state = services.display.getState();
      const refused = display ? driveOutcome(candidate.doc, display, solve.drive).refusal : null;
      if (refused) return { ok: false, message: refused };
      solved =
        display && state.preview && state.error === null ? solvedCommands(candidate.doc, display, solve.drive) : [];
    }
    editor.transaction(label, () => runAll(editor, [...commands, ...solved]));
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  } finally {
    // Only its own preview: another one set meanwhile belongs to whoever set it.
    if (scheduler.previewDocument === candidate.doc) scheduler.setPreview(null);
  }
}
