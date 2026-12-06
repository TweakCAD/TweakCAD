/**
 * Which bodies a derive (11.1) brings in, as its panels choose them: the
 * source's bodies listed by name, one choice per name, so the several
 * bodies a component keeps under one name ("Fit") come or stay together.
 * A derive of every body keeps `items` as `{all: {}}`; a choice of some
 * stores their references, written against the source's build.
 */
import { makeSet } from '@tweakcad/format';
import type { Json } from '@tweakcad/editor';
import type { SourceBody } from '@tweakcad/worker/src/v2/service/types';

/** The bodies of one name in the source, and whether the derive brings them in. */
export interface BodyGroup {
  name: string;
  count: number;
  /** Whether the source shows any of them. */
  visible: boolean;
  chosen: boolean;
}

/** A derive's `items` and the name-table entries its references need. */
export interface DeriveItems {
  items: Json;
  names: Json;
}

export const ALL_ITEMS: DeriveItems = { items: { all: {} }, names: {} };

const idOf = (reference: unknown): string => {
  const entity = (reference as { entity?: { id?: unknown } } | null)?.entity;
  return JSON.stringify(entity?.id ?? null);
};

/** The source's bodies grouped by name, in creation order, each group chosen when `items` holds any of its bodies. */
export function bodyGroups(listed: readonly SourceBody[], items: Json): BodyGroup[] {
  const all = 'all' in items;
  const stored = new Set(
    ((items.items as { set?: unknown[] } | undefined)?.set ?? []).map((reference) => idOf(reference)),
  );
  const groups = new Map<string, BodyGroup>();
  for (const body of listed) {
    const chosen = all || stored.has(idOf(body.picked.reference));
    const group = groups.get(body.name);
    if (group) {
      group.count += 1;
      group.visible ||= body.visible;
      group.chosen ||= chosen;
    } else groups.set(body.name, { name: body.name, count: 1, visible: body.visible, chosen });
  }
  return [...groups.values()];
}

/** The `items` that bring in the bodies of the names `chosen`: every body is `{all: {}}`. */
export function itemsOf(listed: readonly SourceBody[], chosen: ReadonlySet<string>): DeriveItems {
  const picked = listed.filter((b) => chosen.has(b.name));
  if (picked.length === listed.length) return ALL_ITEMS;
  return {
    items: { items: makeSet(picked.map((b) => b.picked.reference as Json)) },
    names: Object.assign({}, ...picked.map((b) => b.picked.names)) as Json,
  };
}

/**
 * The bodies a component brings in when it is first derived into a part, by
 * how it meets the part: a cut takes the bodies the component hides (its Fit
 * bodies, the holes and clearances it needs), anything else the bodies it
 * shows. Every body when the component has none of that kind.
 */
export function insertedItems(listed: readonly SourceBody[], operation: string): DeriveItems {
  const wanted = listed.filter((b) => (operation === 'cut' ? !b.visible : b.visible));
  return wanted.length === 0 ? ALL_ITEMS : itemsOf(listed, new Set(wanted.map((b) => b.name)));
}

/** The choice with the group `name` turned on or off; the last chosen group stays chosen. */
export function toggleGroup(
  listed: readonly SourceBody[],
  groups: readonly BodyGroup[],
  name: string,
  on: boolean,
): DeriveItems | null {
  const chosen = new Set(groups.filter((g) => g.chosen).map((g) => g.name));
  if (on) chosen.add(name);
  else chosen.delete(name);
  return chosen.size === 0 ? null : itemsOf(listed, chosen);
}
