/**
 * Whether two stored references name the same thing, as a pick list, a
 * colour or a name on a body tells its references apart.
 */
import type { Json } from '@tweakcad/editor';

/** The value at a path of JSON, or undefined. */
function at(root: unknown, ...path: string[]): unknown {
  let v = root;
  for (const k of path) {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return undefined;
    v = (v as Record<string, unknown>)[k];
  }
  return v;
}

/** Whether two `side` lists agree: equal, or one of them empty (a pick that needed none). */
function agree(a: unknown, b: unknown): boolean {
  const empty = (v: unknown) => !Array.isArray(v) || v.length === 0;
  return empty(a) || empty(b) || JSON.stringify(a) === JSON.stringify(b);
}

/** The side of each split a `branch` list records, and the piece number where it has one, by the split's id. */
function branchSides(branch: unknown): Map<string, { side: string; piece: unknown }> {
  const out = new Map<string, { side: string; piece: unknown }>();
  if (!Array.isArray(branch)) return out;
  for (const b of branch as { split?: { id?: unknown }; side?: unknown; piece?: unknown }[]) {
    if (typeof b?.split?.id === 'string') out.set(b.split.id, { side: JSON.stringify(b.side ?? []), piece: b.piece });
  }
  return out;
}

/**
 * Whether two `branch` lists put the entity on the same side of every split
 * both record, and on the same piece where both number one.
 */
function sameBranch(a: unknown, b: unknown): boolean {
  const sb = branchSides(b);
  for (const [split, ours] of branchSides(a)) {
    const theirs = sb.get(split);
    if (!theirs) continue;
    if (theirs.side !== ours.side) return false;
    if (ours.piece !== undefined && theirs.piece !== undefined && ours.piece !== theirs.piece) return false;
  }
  return true;
}

/**
 * Whether two references name the same thing: entity records by their
 * finest name (two picks of one edge agree there even when written from
 * different evaluations) and, for the pieces of a split, which share it,
 * the side of each split and the sides each lies on, where both record
 * them; anything else by its JSON.
 */
export function sameReference(a: Json, b: Json): boolean {
  const fa = (at(a, 'entity', 'id') as unknown[] | undefined)?.at(-1);
  const fb = (at(b, 'entity', 'id') as unknown[] | undefined)?.at(-1);
  if (typeof fa === 'string' || typeof fb === 'string')
    return (
      fa === fb &&
      sameBranch(at(a, 'entity', 'branch'), at(b, 'entity', 'branch')) &&
      agree(at(a, 'entity', 'side'), at(b, 'entity', 'side'))
    );
  return JSON.stringify(a) === JSON.stringify(b);
}
