/**
 * After a component is derived into a part, which of its bodies the derive
 * brings in (`insertedItems`): listed from the build the insert made and
 * written into the insert's own undo step. The derive keeps every body
 * where the source's bodies cannot be listed, or once another edit has
 * come after the insert.
 */
import type { EditorCommand } from '@tweakcad/editor';
import type { AppServices } from '../services';
import { shownDisplay } from './commit';
import { insertedItems } from './deriveItems';

/** The derive an insert's commands add, or null for an instance in an assembly. */
export function insertedDerive(commands: readonly EditorCommand[]): string | null {
  for (const c of commands) {
    if (c.type !== 'addFeature') continue;
    const feature = (c as { feature?: { id?: unknown; type?: unknown } }).feature;
    if (feature?.type === 'core.derive' && typeof feature.id === 'string') return feature.id;
  }
  return null;
}

/** Narrows derive `feature` of `part`, just inserted as undo step `label`, to the bodies its operation takes. */
export async function chooseInsertedBodies(
  services: AppServices,
  part: string,
  feature: string,
  operation: string,
  label: string,
): Promise<void> {
  const { editor, client } = services;
  const list = client.deriveSourceBodies;
  if (!list) return;
  const revision = editor.store.revision;
  await shownDisplay(services);
  const found = await list.call(client, { part, feature });
  if (!found || editor.store.revision !== revision || editor.store.undoLabel() !== label) return;
  const chosen = insertedItems(found.bodies, operation);
  if ('all' in chosen.items) return;
  const names = Object.keys(chosen.names).length > 0 ? { names: chosen.names } : {};
  editor.amend(label, () =>
    editor.dispatch({ type: 'replaceInput', feature, pointer: '/items', with: chosen.items, ...names }),
  );
}
