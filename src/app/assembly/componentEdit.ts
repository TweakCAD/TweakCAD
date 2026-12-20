/**
 * Editing a component after it is inserted: the values of its public parameters (insertion overrides, 6.4),
 * the configuration row it uses (by overriding its configuration's input
 * parameter, 7.4), where it is placed, and for a component derived into a
 * part, whether it is a new body, joined or cut, and which of its bodies
 * it brings in (`deriveItems`). An instance in an
 * assembly keeps its overrides and placement on its row; a derive in its
 * inputs (`frame`). The embedded document is never touched.
 *
 * A configuration can be chosen only when its input parameter is public,
 * since an insertion sets public values only (6.2).
 */
import { GRAMMAR, isPlainObject } from '@tweakcad/format';
import type { Doc, EditorCommand, Json } from '@tweakcad/editor';
import type { Placement } from '@tweakcad/worker/src/v2/service/types';
import { findFeature, partOfFeature } from '../features';
import {
  exprText,
  fieldReader,
  fieldText,
  namesBound,
  namesOf,
  readTargets,
  targetsInput,
  type PickedRef,
} from '../modeling/feature';
import { vectorText, writtenVector } from '../modeling/hole';
import { assemblyOf, instanceLabel, libraryEntryOf, rowsOf, storedPlacement } from './assembly';
import { placedByJoints } from './joints';
import { boundOverrides, type DeriveOperation } from './library';
import {
  anglesOfRotationText,
  parseTriple,
  placementFields,
  placementOf,
  readPlacementText,
  rotationText,
  tidy,
} from './placement';
import { componentDesignation } from './designation';
import { readMate, type DeriveMate } from './derive';
import {
  editOverrides,
  overrideProblem,
  parameterFields,
  resolvedFields,
  type ParameterFields,
  type Resolved,
} from './parameterFields';

export { defaults, editOverrides, isOverridden, type ParameterFields, type Resolved } from './parameterFields';

export type { ComponentConfiguration, DeriveOperation } from './library';

/** Where an inserted component stands: an instance of an assembly, or a derive feature of a part. */
export type ComponentSite = { assembly: string; instance: string } | { feature: string };

type Triple = [string, string, string];

/**
 * Where the component is placed, as typed: a translation (mm) and a
 * rotation (deg, about X, then the turned Y, then the turned Z). An
 * instance's are numbers; a derive's translation may be expressions.
 */
export interface PlacementEdit {
  position: Triple;
  rotation: Triple;
}

export interface ComponentEdit extends ParameterFields {
  /** The component's name and its label in the host ("Bracket:2", "Bracket 1"). */
  name: string;
  label: string;
  /** Where the component came from: its catalogue id, or "local". */
  origin: string;
  /** A derive's operation; absent for an instance. */
  operation?: DeriveOperation;
  /** The expression a derive's operation is stored as, when it is not a literal. */
  operationBound?: string;
  /** Absent for a derive placed other than by a fixed placement, and for an instance its joints place. */
  placement?: PlacementEdit;
  /** A derive's `items`, and the name-table entries newly chosen references need; absent for an instance. */
  items?: Json;
  names?: Json;
  /** A derive's target bodies in its part (none: all); absent for an instance. */
  targets?: PickedRef[];
  /**
   * The plane a derive stands on (`facePlacement`), or null for the part's own frame; absent for an instance.
   * On a plane, `placement` is the offset on it and the turn before the component is stood up.
   */
  place?: PickedRef | null;
  /** On a plane: the frame's y and z reversed. */
  flip?: boolean;
  /** A derive's mate (11.1); absent for an instance. */
  mate?: DeriveMate;
}

interface SiteRow {
  overrides: Json[];
  component: unknown;
  label: string;
  operation?: DeriveOperation;
  operationBound?: string;
  placement?: PlacementEdit;
  items?: Json;
  targets?: PickedRef[];
  place?: PickedRef | null;
  flip?: boolean;
  mate?: DeriveMate;
}

/** A derive's frame when it stands on one plane (`plane` mode, unturned x), else null. */
function planeOf(doc: Doc, frame: Json | undefined): { support: Json; attach: Json } | null {
  const attach = isPlainObject(frame?.attach) ? frame.attach : null;
  const support = attach && Array.isArray(attach.support) && attach.support.length === 1 ? attach.support[0] : null;
  if (!attach || !isPlainObject(support) || attach.xAxis !== undefined) return null;
  return fieldReader(doc).choice(attach.mode) === 'plane' ? { support, attach } : null;
}

/** A label for a plane a derive stands on. */
function planeLabel(ref: Json): string {
  const name = (ref.standard as Json | undefined)?.name;
  return typeof name === 'string' ? `${name.toUpperCase()} plane` : 'Face';
}

/**
 * The text a derive's frame shows, when it is a `placement(...)` with a rotation of numbers: in the part's own
 * frame, or as an offset in the frame of the plane it is attached to.
 */
function derivePlacement(doc: Doc, inputs: Json): Pick<SiteRow, 'placement' | 'place' | 'flip'> {
  const frame = inputs.frame as Json | undefined;
  const plane = planeOf(doc, frame);
  if (!isPlainObject(frame?.fixed) && !plane) return {};
  const placed = readPlacementText(exprText(plane ? plane.attach.offset : (frame?.fixed as Json).placement));
  const angles = placed ? anglesOfRotationText(placed.rotation) : null;
  if (!placed || !angles) return {};
  return {
    placement: { position: placed.position.map((t) => fieldText(t)) as Triple, rotation: angles.map(tidy) as Triple },
    place: plane ? { reference: plane.support, names: {}, label: planeLabel(plane.support) } : null,
    flip: plane ? fieldReader(doc).flag(plane.attach.flip) : false,
  };
}

/** The site's row (instance) or inputs (derive), and the library value naming the component. */
function siteOf(doc: Doc, site: ComponentSite): SiteRow | null {
  if ('assembly' in site) {
    const asm = assemblyOf(doc, site.assembly);
    const row = rowsOf(asm, 'instances').find((r) => r.id === site.instance);
    const of = row?.of as Json | undefined;
    if (!asm || !row || !isPlainObject(of?.component)) return null;
    const fields = placementFields(
      (row.placement as Placement | undefined) ?? { position: [0, 0, 0], rotation: [0, 0, 0, 1] },
    );
    return {
      overrides: Array.isArray(row.overrides) ? (row.overrides as Json[]) : [],
      component: of.component.value,
      label: instanceLabel(doc, asm, site.instance),
      // An instance its joints place has no placement of its own to edit: its joints say where it stands.
      ...(placedByJoints(doc, site.assembly, site.instance)
        ? {}
        : {
            placement: {
              position: fields.position.map(tidy) as Triple,
              rotation: fields.rotation.map(tidy) as Triple,
            },
          }),
    };
  }
  const feature = findFeature(doc, site.feature);
  const inputs = feature?.inputs as Json | undefined;
  const from = inputs?.from as Json | undefined;
  if (feature?.type !== 'core.derive' || !inputs || !isPlainObject(from?.component)) return null;
  const read = fieldReader(doc);
  const op = read.choice((inputs.operation as Json | undefined)?.op);
  const bound = read.bound((inputs.operation as Json | undefined)?.op);
  const placed = derivePlacement(doc, inputs);
  return {
    overrides: Array.isArray(inputs.overrides) ? (inputs.overrides as Json[]) : [],
    component: from.component.value,
    label: String(feature.name ?? 'Component'),
    operation: op === 'join' || op === 'cut' || op === 'intersect' ? op : 'new',
    ...(bound ? { operationBound: bound.text } : {}),
    ...placed,
    mate: readMate(inputs.mate),
    items: isPlainObject(inputs.items) ? inputs.items : { all: {} },
    targets: readTargets(inputs.operation),
  };
}

/** Where a library entry came from, as one line. */
function originOf(entry: Json): string {
  const source = entry.source as Json | undefined;
  const catalogue = source?.catalogue as Json | undefined;
  return isPlainObject(catalogue) ? `catalog:${String(catalogue.id)}` : 'local';
}

/** The component document a site holds. */
function definitionOf(doc: Doc, at: SiteRow): { entry: Json; definition: Doc } | null {
  const entry = libraryEntryOf(doc, at.component);
  const definition = ((entry?.content as Json | undefined)?.inline as Json | undefined)?.definition as Doc | undefined;
  return entry && isPlainObject(definition) ? { entry, definition } : null;
}

/** What the Edit Component panel shows for a site, or null when it holds no component. */
export function readComponentEdit(doc: Doc, site: ComponentSite): ComponentEdit | null {
  const at = siteOf(doc, site);
  const found = at ? definitionOf(doc, at) : null;
  if (!at || !found) return null;
  return {
    name: String(found.entry.name),
    label: at.label,
    origin: originOf(found.entry),
    ...parameterFields(found.definition, at.overrides),
    ...(at.operation ? { operation: at.operation } : {}),
    ...(at.operationBound !== undefined ? { operationBound: at.operationBound } : {}),
    ...(at.placement ? { placement: at.placement } : {}),
    ...(at.items ? { items: at.items } : {}),
    ...(at.place !== undefined ? { place: at.place, flip: at.flip ?? false } : {}),
    ...(at.mate !== undefined ? { mate: at.mate } : {}),
    ...(at.targets ? { targets: at.targets } : {}),
  };
}

/** True when every placement field reads as a number (a derive's translation may be an expression). */
export function placementValid(edit: ComponentEdit, derive: boolean): boolean {
  const p = edit.placement;
  if (!p) return true;
  return (
    parseTriple(p.rotation) !== null &&
    (derive ? p.position.every((t) => t.trim() !== '') : parseTriple(p.position) !== null)
  );
}

/** The commands that write an edit to its site. A placement field that does not read keeps the placement stored. */
export function componentEditCommands(
  doc: Doc,
  site: ComponentSite,
  edit: ComponentEdit,
  newId: (kind: string) => string = () => {
    throw new Error('a new value needs an id');
  },
): EditorCommand[] {
  // Names in the overrides are the host's: the assembly's, or the part's up to the derive. Unchanged ones stay as stored.
  const stored = siteOf(doc, site);
  const previous = stored?.overrides ?? [];
  const scope = hostScope(doc, site);
  const overrides = boundOverrides(doc, scope, editOverrides(edit), previous);
  if ('assembly' in site) {
    const set: Json = { overrides };
    const position = edit.placement ? parseTriple(edit.placement.position) : null;
    const rotation = edit.placement ? parseTriple(edit.placement.rotation) : null;
    if (position && rotation) set.placement = storedPlacement(placementOf(position, rotation)) as unknown as Json;
    return [{ type: 'editAssemblyRow', row: site.instance, set }];
  }
  const feature = findFeature(doc, site.feature);
  const inputs = structuredClone((feature?.inputs ?? {}) as Json);
  inputs.overrides = overrides;
  if (edit.items) inputs.items = structuredClone(edit.items);
  const operation = inputs.operation as Json | undefined;
  // An operation left as it reads keeps its stored value, an expression included.
  if (
    edit.operation &&
    edit.operation !== stored?.operation &&
    isPlainObject(operation) &&
    isPlainObject(operation.op)
  ) {
    operation.op = { ...operation.op, def: { expr: { text: `"${edit.operation}"`, grammar: GRAMMAR, refs: {} } } };
  }
  // Targets read back from the stored set carry no names; written again unchanged, the set stays as stored.
  const targetNames = edit.targets && edit.operation !== 'new' ? namesOf(edit.targets) : {};
  if (edit.targets && isPlainObject(operation))
    operation.targets = targetsInput(edit.operation === 'new' ? [] : edit.targets);
  const frame = inputs.frame as Json | undefined;
  const rotation = edit.placement ? parseTriple(edit.placement.rotation) : null;
  const plane = planeOf(doc, frame);
  if (edit.placement && rotation && placementValid(edit, true) && (isPlainObject(frame?.fixed) || plane)) {
    // Each position field as a length field reads it; one that does not read is written as typed, for the write to refuse.
    const position = writtenVector(doc, scope, edit.placement.position, ['X', 'Y', 'Z']);
    const text = `placement(${position.ok ? position.text : vectorText(edit.placement.position)}, ${rotationText(rotation)})`;
    // The value object the placement lives in: the one stored, carried over when the frame changes kind.
    const held = (plane ? plane.attach.offset : (frame?.fixed as Json).placement) as Json;
    const id = isPlainObject(held) && typeof held.id === 'string' ? held.id : newId('val');
    const value = text === exprText(held) ? held : { ...held, id, def: namesBound(doc, { ...scope, self: id }, text) };
    const literal = (text: string, kept: unknown) =>
      isPlainObject(kept) && exprText(kept) === text
        ? kept
        : {
            id: isPlainObject(kept) && typeof kept.id === 'string' ? kept.id : newId('val'),
            def: { expr: { text, grammar: GRAMMAR, refs: {} } },
          };
    inputs.frame = edit.place
      ? {
          attach: {
            ...(plane ? plane.attach : {}),
            support: [edit.place.reference],
            mode: literal('"plane"', plane?.attach.mode),
            offset: value,
            flip: literal(String(edit.flip === true), plane?.attach.flip),
          },
        }
      : { fixed: { placement: value } };
  }
  const placeNames = {
    ...(edit.place ? namesOf([edit.place]) : {}),
    ...(edit.mate && 'frame' in edit.mate ? namesOf([edit.mate.frame]) : {}),
  };
  // The mate: kept as stored while the edit leaves it, else written anew.
  if (edit.mate !== undefined && JSON.stringify(readMate(inputs.mate)) !== JSON.stringify(edit.mate)) {
    if (edit.mate === null) delete inputs.mate;
    else if ('origin' in edit.mate) inputs.mate = { origin: { id: edit.mate.origin } };
    else {
      const literal = (text: string) => ({ id: newId('val'), def: { expr: { text, grammar: GRAMMAR, refs: {} } } });
      inputs.mate = {
        frame: {
          attach: {
            support: [edit.mate.frame.reference],
            mode: literal('"plane"'),
            offset: literal('placement(vector(0 mm, 0 mm, 0 mm), rotate(vector(0, 0, 1), 0 deg))'),
            flip: literal('false'),
          },
        },
      };
    }
  }
  // A derive named by its designation is renamed with it, as the edit changes the size.
  const rename: EditorCommand[] = [];
  const found = stored ? definitionOf(doc, stored) : null;
  const name = typeof feature?.name === 'string' ? feature.name : '';
  if (found) {
    const before = componentDesignation(doc, found.definition, previous);
    const after = componentDesignation(doc, found.definition, overrides);
    if (before && after && before !== after && name.startsWith(before))
      rename.push({ type: 'renameFeature', feature: site.feature, name: after + name.slice(before.length) });
  }
  return [
    ...rename,
    {
      type: 'replaceInput',
      feature: site.feature,
      pointer: '',
      with: inputs,
      ...(Object.keys({ ...edit.names, ...targetNames, ...placeNames }).length > 0
        ? { names: { ...edit.names, ...targetNames, ...placeNames } }
        : {}),
    },
  ];
}

/** The site a browser row names: a component instance, or a derive of a component; null for anything else. */
export function componentSite(doc: Doc, site: ComponentSite): ComponentSite | null {
  if ('feature' in site && !partOfFeature(doc, site.feature)) return null;
  return siteOf(doc, site) ? site : null;
}

/** True when a feature is a derive of a library component. */
export function isComponentDerive(feature: Json): boolean {
  return (
    feature.type === 'core.derive' &&
    isPlainObject((feature.inputs as Json | undefined)?.from) &&
    isPlainObject(((feature.inputs as Json).from as Json).component)
  );
}

/** The placement of the origin, unturned. */
export const ORIGIN: PlacementEdit = { position: ['0', '0', '0'], rotation: ['0', '0', '0'] };

/** Where names in an insertion's overrides and placement are read: the assembly, or the part up to the derive. */
function hostScope(doc: Doc, site: ComponentSite): { part: string; feature: string } {
  return 'assembly' in site
    ? { part: site.assembly, feature: '' }
    : { part: partOfFeature(doc, site.feature) ?? '', feature: site.feature };
}

/** Why the edit's overrides cannot be written, in words, or null (`overrideProblem`, in the host's scope). */
export function editProblem(doc: Doc, site: ComponentSite, edit: ComponentEdit): string | null {
  return overrideProblem(doc, edit, hostScope(doc, site));
}

/**
 * What each public parameter of the edited component comes to with the
 * edit's overrides: each override evaluated in the host (6.4), then the
 * component's own values and configuration rows under them.
 */
export function resolvedValues(doc: Doc, site: ComponentSite, edit: ComponentEdit): Record<string, Resolved> {
  const at = siteOf(doc, site);
  const found = at ? definitionOf(doc, at) : null;
  return found ? resolvedFields(doc, found.definition, edit, hostScope(doc, site)) : {};
}
