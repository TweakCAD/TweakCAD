/**
 * What the browser does beyond selecting: a new part from its header, a
 * derived component copied, and the groups its rows are drawn in (a part's
 * derived components, the bodies of an import that made several).
 */
import { isPlainObject } from '@tweakcad/format';
import type { CommandResult, Editor, Json } from '@tweakcad/editor';
import { emptyPart } from './document';
import { findFeature, partOfFeature, type FeatureRow } from './features';
import { newPart, open } from './assembly/commands';
import { nextPartName } from './assembly/assembly';
import { shownAssembly } from './assembly/focus';
import { newTarget, writeFeature } from './modeling/feature';
import { deriveDesignation } from './assembly/derive';
import type { AppServices } from './services';
import { select, type SelectionItem } from './selection';

/**
 * New Part from the browser: with an assembly shown, a part placed in it and
 * edited there (as ASSEMBLE ▸ New Part, which tells of a refusal itself:
 * null); otherwise an empty part added to the document and opened.
 */
export async function addPart(services: AppServices, folder?: string): Promise<CommandResult | null> {
  const { editor, app } = services;
  const before = new Set(partIds(editor.document));
  let result: CommandResult | null;
  if (shownAssembly(editor.document, app.getState().focus)) {
    await newPart(services);
    result = null;
  } else {
    const id = editor.newId('part');
    result = editor.dispatch({ type: 'addPart', part: emptyPart(id, nextPartName(editor.document)) });
    if (result.ok) open(services, { part: id });
  }
  // A part made from a folder's menu goes into that folder, in the same undo step.
  const made = partIds(editor.document).filter((p) => !before.has(p));
  if (folder !== undefined && made.length > 0) {
    const label = editor.store.undoLabel() ?? 'New Part';
    const filed = editor.amend(label, () => editor.dispatch({ type: 'moveToFolder', items: made, folder }));
    if (!filed.ok) return filed;
  }
  return result;
}

function partIds(doc: Json): string[] {
  return Array.isArray(doc.parts) ? (doc.parts as Json[]).map((p) => p.id as string) : [];
}

/** `inputs` with a fresh id for every value object and for the derive's own instance. */
export function freshInputs(inputs: Json, newId: (kind: string) => string): Json {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!isPlainObject(v)) return v;
    const out: Json = {};
    for (const [k, x] of Object.entries(v)) out[k] = walk(x);
    if (typeof v.id === 'string' && 'def' in v) out.id = newId('val');
    return out;
  };
  const copy = walk(inputs) as Json;
  if (typeof copy.instance === 'string') copy.instance = newId('inst');
  return copy;
}

/**
 * Another copy of a derived component in its part: the same source,
 * placement, overrides and operation, named as the part's next of its kind
 * ("Bracket 2" after "Bracket 1"), at the rollback marker.
 */
export function duplicateDerive(editor: Editor, feature: string): CommandResult {
  const row = findFeature(editor.document, feature);
  const part = partOfFeature(editor.document, feature);
  if (!row || row.type !== 'core.derive' || !part || !isPlainObject(row.inputs)) {
    return { ok: false, error: { code: 'not-found', message: 'Only a derived component can be duplicated' } };
  }
  // A derive named by its component's designation keeps the name; any other is numbered on ("Derive 2" → "Derive 3").
  const name = String(row.name ?? 'Derive');
  const designation = deriveDesignation(editor.document, row.inputs);
  const base = /^(.*\S)\s+\d+$/.exec(name)?.[1] ?? name;
  const target = newTarget(editor, part, base);
  return writeFeature(
    editor,
    target,
    'core.derive',
    {
      ok: true,
      inputs: freshInputs(row.inputs, (kind) => editor.newId(kind)),
      names: {},
      ...(designation && name.startsWith(designation) ? { name } : {}),
    },
    base,
  );
}

/** A part's derived components, composites' members included. */
export function componentsOf(rows: readonly FeatureRow[]): FeatureRow[] {
  return rows.flatMap((r) => [...(r.type === 'core.derive' ? [r] : []), ...componentsOf(r.children)]);
}

/** The row of feature `id` among `rows`, composites' members included. */
export function rowOf(rows: readonly FeatureRow[], id: string): FeatureRow | undefined {
  for (const r of rows) {
    if (r.id === id) return r;
    const inner = rowOf(r.children, id);
    if (inner) return inner;
  }
  return undefined;
}

/**
 * The bodies list in its drawn order: each body alone, except the bodies of
 * an import that made several, which go together under the import, at the
 * place of its first.
 */
export function bodyGroups<B extends { feature: string }>(
  rows: readonly FeatureRow[],
  bodies: readonly B[],
): ({ body: B } | { feature: FeatureRow; bodies: B[] })[] {
  const counts = new Map<string, number>();
  for (const b of bodies) counts.set(b.feature, (counts.get(b.feature) ?? 0) + 1);
  const out: ({ body: B } | { feature: FeatureRow; bodies: B[] })[] = [];
  const groups = new Map<string, B[]>();
  for (const b of bodies) {
    const row = (counts.get(b.feature) ?? 0) > 1 ? rowOf(rows, b.feature) : undefined;
    if (row?.type !== 'core.import') {
      out.push({ body: b });
      continue;
    }
    const group = groups.get(row.id);
    if (group) group.push(b);
    else {
      const members = [b];
      groups.set(row.id, members);
      out.push({ feature: row, bodies: members });
    }
  }
  return out;
}

/** What a click on a body row does: one row selected or toggled, or with Shift a range of rows. */
export type BodyRowClick<T> = { one: T; toggle: boolean; anchor: T } | { range: T[]; anchor: T };

/**
 * A click on body row `row` of a list shown in `order` (rows by their
 * identity, which outlives a rebuild's keys): with Shift, every row from
 * `anchor` (the row clicked last without Shift) to this one, both included,
 * the anchor staying; with no anchor in the list, this row alone. Otherwise
 * one row, toggled with Ctrl, which becomes the anchor.
 */
export function bodyRowClick<T>(
  order: readonly T[],
  anchor: T | null,
  row: T,
  mods: { shift: boolean; toggle: boolean },
): BodyRowClick<T> {
  if (!mods.shift) return { one: row, toggle: mods.toggle, anchor: row };
  const from = anchor === null ? -1 : order.indexOf(anchor);
  const to = order.indexOf(row);
  if (from < 0 || to < 0) return { range: [row], anchor: row };
  return { range: order.slice(Math.min(from, to), Math.max(from, to) + 1), anchor: anchor as T };
}

/**
 * A click on a body row of `rows` (as shown, by id and display key): the
 * anchor to keep (an id), and with Shift the keys of the range. The anchor
 * is an id because a rebuild (a panel's preview) gives every body a new key.
 */
export function bodyRowsClick(
  rows: readonly { id: string; key: number }[],
  anchor: string | null,
  row: { id: string; key: number },
  mods: { shift: boolean; toggle: boolean },
): { anchor: string; range: number[] | null } {
  const click = bodyRowClick(
    rows.map((r) => r.id),
    anchor,
    row.id,
    mods,
  );
  const range = 'range' in click ? rows.filter((r) => click.range.includes(r.id)).map((r) => r.key) : null;
  return { anchor: click.anchor, range };
}

/** A selection with the bodies `keys` added, each once. */
export function withRange<I extends object>(items: readonly I[], keys: readonly number[]): (I | { key: number })[] {
  const has = (k: number) => items.some((i) => 'key' in i && (i as { key: unknown }).key === k && !('instance' in i));
  return [...items, ...keys.filter((k) => !has(k)).map((key) => ({ key }))];
}

/**
 * The bodies a body row's context menu acts on: every selected body of the
 * part (`partKeys`, in browser order) when the row clicked is selected, the
 * selection kept; otherwise the clicked body alone, which becomes the selection.
 */
export function contextBodies(
  selected: ReadonlySet<number>,
  partKeys: readonly number[],
  clicked: number,
): { keys: number[]; keep: boolean } {
  if (!selected.has(clicked)) return { keys: [clicked], keep: false };
  return { keys: partKeys.filter((k) => selected.has(k)), keep: true };
}

/**
 * The selection a right-click on a browser row makes, so the row's menu acts
 * on it: the row alone. While a panel takes the browser's clicks, a
 * right-click only opens the menu and leaves the panel's picks as they are.
 */
export function menuSelect(services: Pick<AppServices, 'app' | 'selection'>, item: SelectionItem): void {
  if (services.app.getState().treeClicks) return;
  select(services.selection, item);
}
