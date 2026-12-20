/**
 * A part's joint origins (7.1): named frames attached to its own geometry
 * that a derive of the part mates (11.1), so a component says how it is
 * mounted. Each is written as an attached frame: on a plane or flat face
 * (`plane` mode) at an offset in its frame, or in the part's own frame.
 */
import { GRAMMAR, isPlainObject } from '@tweakcad/format';
import type { Doc, EditorCommand, Json } from '@tweakcad/editor';
import { partOf } from '../features';
import { anglesOfRotationText, parseTriple, readPlacementText, rotationText, tidy } from '../assembly/placement';
import { exprText, fieldReader, fieldText, namesBound, namesOf, type PickedRef } from './feature';
import { vectorText, writtenVector } from './hole';

type Triple = [string, string, string];

export interface JointOriginForm {
  name: string;
  /** The plane or flat face the origin is attached to; null: the part's own frame. */
  place: PickedRef | null;
  flip: boolean;
  /** The offset: on a plane, x and y on it and z along its normal; else in the part. */
  position: Triple;
  /** Angles about X, then the turned Y, then the turned Z (deg). */
  rotation: Triple;
}

export interface JointOriginRow {
  id: string;
  name: string;
}

/** A part's joint origins, by id and name (absent, "Origin n"). */
export function jointOriginsOf(doc: Doc, part: string): JointOriginRow[] {
  return ((partOf(doc, part)?.jointOrigins as Json[] | undefined) ?? []).map((o, i) => ({
    id: String(o.id),
    name: typeof o.name === 'string' && o.name.trim() !== '' ? o.name : `Origin ${i + 1}`,
  }));
}

/** The part a joint origin belongs to, or null. */
export function partOfJointOrigin(doc: Doc, id: string): string | null {
  const part = ((doc.parts as Json[] | undefined) ?? []).find((p) =>
    ((p.jointOrigins as Json[] | undefined) ?? []).some((o) => o.id === id),
  );
  return part ? String(part.id) : null;
}

export function newJointOriginForm(name: string): JointOriginForm {
  return { name, place: null, flip: false, position: ['0', '0', '0'], rotation: ['0', '0', '0'] };
}

/** A joint origin row as the panel shows it; null when its frame is not one the panel writes. */
export function readJointOrigin(doc: Doc, part: string, id: string): JointOriginForm | null {
  const row = ((partOf(doc, part)?.jointOrigins as Json[] | undefined) ?? []).find((o) => o.id === id);
  const frame = row?.frame as Json | undefined;
  if (!row || !frame) return null;
  const read = fieldReader(doc);
  const attach = isPlainObject(frame.attach) ? frame.attach : null;
  const support = attach && Array.isArray(attach.support) && attach.support.length === 1 ? attach.support[0] : null;
  const onPlane =
    !!attach && isPlainObject(support) && read.choice(attach.mode) === 'plane' && attach.xAxis === undefined;
  if (!isPlainObject(frame.fixed) && !onPlane) return null;
  const placed = readPlacementText(exprText(onPlane ? attach?.offset : (frame.fixed as Json).placement));
  const angles = placed ? anglesOfRotationText(placed.rotation) : null;
  if (!placed || !angles) return null;
  const name = (support as Json | null)?.standard as Json | undefined;
  return {
    name: typeof row.name === 'string' ? row.name : '',
    place: onPlane
      ? {
          reference: support as Json,
          names: {},
          label: typeof name?.name === 'string' ? `${name.name.toUpperCase()} plane` : 'Face',
        }
      : null,
    flip: onPlane && attach ? read.flag(attach.flip) : false,
    position: placed.position.map((t) => fieldText(t)) as Triple,
    rotation: angles.map(tidy) as Triple,
  };
}

/** Why the form cannot be written, or null. */
export function jointOriginProblem(form: JointOriginForm): string | null {
  if (form.position.some((t) => t.trim() === '')) return 'Type the offset';
  if (!parseTriple(form.rotation)) return 'The rotation is three angles in degrees';
  return null;
}

/**
 * The command that writes a joint origin: added to `part` when `id` is new,
 * else edited. Values the edit leaves keep their ids; new ones take `newId`.
 */
export function jointOriginCommand(
  doc: Doc,
  part: string,
  id: string,
  form: JointOriginForm,
  newId: (kind: string) => string,
): EditorCommand {
  const existing = ((partOf(doc, part)?.jointOrigins as Json[] | undefined) ?? []).find((o) => o.id === id);
  const old = existing?.frame as Json | undefined;
  const oldAttach = isPlainObject(old?.attach) ? old.attach : undefined;
  const oldFixed = isPlainObject(old?.fixed) ? old.fixed : undefined;
  const keepId = (v: unknown) => (isPlainObject(v) && typeof v.id === 'string' ? v.id : newId('val'));
  const angles = parseTriple(form.rotation) ?? [0, 0, 0];
  // Each position field as a length field reads it; one that does not read is written as typed, for the write to refuse.
  const position = writtenVector(doc, { part, feature: '' }, form.position, ['X', 'Y', 'Z']);
  const text = `placement(${position.ok ? position.text : vectorText(form.position)}, ${rotationText(angles)})`;
  const heldPlacement = oldAttach?.offset ?? oldFixed?.placement;
  const placementId = keepId(heldPlacement);
  const placement = { id: placementId, def: namesBound(doc, { part, feature: '', self: placementId }, text) };
  const literal = (t: string, kept: unknown) => ({
    id: keepId(kept),
    def: { expr: { text: t, grammar: GRAMMAR, refs: {} } },
  });
  const frame = form.place
    ? {
        attach: {
          support: [form.place.reference],
          mode: literal('"plane"', oldAttach?.mode),
          offset: placement,
          flip: literal(String(form.flip), oldAttach?.flip),
        },
      }
    : { fixed: { placement } };
  const names = namesOf([form.place]);
  const named = form.name.trim();
  const row: Json = { id, ...(named ? { name: named } : {}), frame };
  if (!existing)
    return { type: 'addPartRow', part, table: 'jointOrigins', row, ...(Object.keys(names).length ? { names } : {}) };
  return {
    type: 'editPartRow',
    row: id,
    set: { frame, ...(named ? { name: named } : {}) },
    ...(named ? {} : { unset: ['name'] }),
    ...(Object.keys(names).length ? { names } : {}),
  };
}
