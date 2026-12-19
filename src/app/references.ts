/**
 * Whether two stored references name the same thing, as a pick list, a
 * colour or a name on a body tells its references apart.
 */
import type { Json } from '@tweakcad/editor';
import { diagonal, loadTolerance, matchesSnapshot, type JsonValue, type Vec3 } from '@tweakcad/format';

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

/** A branch entry's `side` as one string: each entry once, in order, so a list written with an entry twice compares equal. */
function sideKey(side: unknown): string {
  if (!Array.isArray(side)) return '[]';
  return JSON.stringify([...new Set(side.map((s) => JSON.stringify(s)))].sort());
}

/** The side of each split a `branch` list records, and the piece number where it has one, by the split's id. */
function branchSides(branch: unknown): Map<string, { side: string; piece: unknown }> {
  const out = new Map<string, { side: string; piece: unknown }>();
  if (!Array.isArray(branch)) return out;
  for (const b of branch as { split?: { id?: unknown }; side?: unknown; piece?: unknown }[]) {
    if (typeof b?.split?.id === 'string') out.set(b.split.id, { side: sideKey(b.side), piece: b.piece });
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
 * Whether the entity record of `reference` names every split that of
 * `piece` does: a record written before a split divided its entity names
 * every piece (16.1), not one of them.
 */
export function namesEverySplit(reference: Json, piece: Json): boolean {
  const own = branchSides(at(reference, 'entity', 'branch'));
  return [...branchSides(at(piece, 'entity', 'branch')).keys()].every((split) => own.has(split));
}

/**
 * Whether two entity records that share a name and branch with other
 * entities (`n` above 1, as two edges between the same two faces do) stand
 * for the same one of them: their snapshots match, as the reference's
 * resolution tells such entities apart.
 */
function sameAmongMany(a: unknown, b: unknown): boolean {
  const many = (r: unknown) => typeof at(r, 'n') === 'number' && (at(r, 'n') as number) > 1;
  if (!many(a) && !many(b)) return true;
  const [sa, sb] = [at(a, 'snapshot'), at(b, 'snapshot')] as (Record<string, JsonValue> | undefined)[];
  if (!sa || !sb) return true;
  const size = Math.max(diagonal(sa.bbox as unknown as [Vec3, Vec3]), diagonal(sb.bbox as unknown as [Vec3, Vec3]));
  return matchesSnapshot(sa, sb, loadTolerance(size));
}

/**
 * Whether two references name the same thing: entity records by their
 * finest name (two picks of one edge agree there even when written from
 * different evaluations) and, for the pieces of a split, which share it,
 * the side of each split and the sides each lies on, where both record
 * them, and, for entities that share all of that with others, by their
 * snapshots; anything else by its JSON.
 */
export function sameReference(a: Json, b: Json): boolean {
  const fa = (at(a, 'entity', 'id') as unknown[] | undefined)?.at(-1);
  const fb = (at(b, 'entity', 'id') as unknown[] | undefined)?.at(-1);
  if (typeof fa === 'string' || typeof fb === 'string')
    return (
      fa === fb &&
      sameBranch(at(a, 'entity', 'branch'), at(b, 'entity', 'branch')) &&
      agree(at(a, 'entity', 'side'), at(b, 'entity', 'side')) &&
      sameAmongMany(at(a, 'entity'), at(b, 'entity'))
    );
  return JSON.stringify(a) === JSON.stringify(b);
}
