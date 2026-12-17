/**
 * The table parameters of a document's parts and assemblies that an
 * insertion override sees (6.4): the parameters of a whole design are one
 * list, so an override may name another part's or assembly's table
 * parameter, but only by a name no other part or assembly has.
 */
import { isPlainObject } from '../collections';
import type { Json } from './reader';

/** A part or assembly, by id and name. */
export interface ParameterHolder {
  id: string;
  name: string;
}

/** The parts and assemblies of `doc`, `owner` left out, with a table parameter named `name`, in document order. */
export function parameterHolders(doc: Json, name: string, owner: string): ParameterHolder[] {
  const rows = [
    ...(Array.isArray(doc.parts) ? doc.parts : []),
    ...(Array.isArray(doc.assemblies) ? doc.assemblies : []),
  ].filter((row): row is Json => isPlainObject(row) && typeof row.id === 'string' && row.id !== owner);
  return rows
    .filter((row) =>
      (Array.isArray(row.parameters) ? row.parameters : []).some(
        (t) =>
          isPlainObject(t) &&
          Array.isArray(t.parameters) &&
          t.parameters.some((p) => isPlainObject(p) && p.name === name),
      ),
    )
    .map((row) => ({ id: row.id as string, name: typeof row.name === 'string' ? row.name : (row.id as string) }));
}

/** The part or assembly holding table parameter `id`, and the parameter's name; undefined for any other id. */
export function tableParameterOf(doc: Json, id: string): { holder: ParameterHolder; name: string } | undefined {
  for (const row of [
    ...(Array.isArray(doc.parts) ? doc.parts : []),
    ...(Array.isArray(doc.assemblies) ? doc.assemblies : []),
  ]) {
    if (!isPlainObject(row) || typeof row.id !== 'string') continue;
    for (const t of Array.isArray(row.parameters) ? row.parameters : []) {
      if (!isPlainObject(t) || !Array.isArray(t.parameters)) continue;
      const p = t.parameters.find((x) => isPlainObject(x) && x.id === id) as Json | undefined;
      if (p && typeof p.name === 'string')
        return { holder: { id: row.id, name: typeof row.name === 'string' ? row.name : row.id }, name: p.name };
    }
  }
  return undefined;
}

/**
 * Why table parameter `id`, named in an insertion override written in
 * `owner`, cannot be seen there: its name is had by several parts or
 * assemblies ("pd is in Part 1 and Part 2"); null where it can, or where
 * `id` is not another part's or assembly's table parameter.
 */
export function sharedParameterProblem(doc: Json, id: string, owner: string): string | null {
  const found = tableParameterOf(doc, id);
  if (!found || found.holder.id === owner) return null;
  const holders = parameterHolders(doc, found.name, owner);
  return holders.length > 1 ? sharedNameMessage(found.name, holders) : null;
}

/** "pd is in Part 1 and Part 2": a name several parts or assemblies have. */
export function sharedNameMessage(name: string, holders: readonly ParameterHolder[]): string {
  const names = holders.map((h) => h.name);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1) as string}` : names.join('');
  return `${name} is in ${list}`;
}
