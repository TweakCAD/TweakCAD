/**
 * `core.derive` (11.1) as the Derive panel writes it: the bodies of another
 * part or assembly of this document, or of a library component, brought
 * into the active part, placed by an offset, optionally reflected in a
 * default plane (an opposite-hand part), as a new body, joined to the
 * part's bodies, cut from them or intersected with them; all the source's
 * bodies, or those of the names chosen (`deriveItems`).
 */
import { builtFrom, isPlainObject } from '@tweakcad/format';
import type { Doc, Json } from '@tweakcad/editor';
import { findFeature, partsOf } from '../features';
import {
  at,
  bindValue,
  exprText,
  fieldReader,
  fieldText,
  namesOf,
  readTargets,
  scopeOf,
  targetsInput,
  type Built,
  type FeatureTarget,
  type PickedRef,
  type ValueSlots,
} from '../modeling/feature';
import { writtenVector } from '../modeling/hole';
import { assembliesOf, libraryOf } from './assembly';
import { boundOverrides, type DeriveOperation } from './library';
import { editOverrides, overrideProblem, parameterFields, type ParameterFields } from './parameterFields';
import { anglesOfRotationText, parseTriple, readPlacementText, rotationText, tidy } from './placement';
import { componentDesignation } from './designation';

export type DeriveSource = { part: string } | { assembly: string } | { component: string };

export interface DeriveForm {
  source: DeriveSource | null;
  x: string;
  y: string;
  z: string;
  operation: DeriveOperation;
  mirror: 'none' | 'xy' | 'xz' | 'yz';
  /** The frame's rotation as angles about X, then the turned Y, then the turned Z (deg), as Edit Component shows them. */
  angles: [string, string, string];
  /** A rotation that does not read as angles, kept as written; it wins over `angles`. */
  rotation?: string;
  /** For a component: the row chosen by configuration input id; null or absent keeps the component's own. */
  rows: Record<string, string | null>;
  /**
   * For a component: the text of each other public parameter by id, as Edit Component shows it; empty keeps the
   * component's own value.
   */
  values: Record<string, string>;
  /**
   * The plane or flat face the derive's frame is attached to (`facePlacement`): x, y and the angles are then in
   * its frame (z along its normal). Null: the part's own frame.
   */
  place: PickedRef | null;
  /** On a plane: the frame's y and z reversed. */
  flip: boolean;
  /** The frame of the source that meets the derive's frame (11.1): a joint origin's id, a face of it, or none. */
  mate: DeriveMate;
  /** The derive's own instance id (11.1), made once. */
  instance: string;
  /** The bodies derived: `{all: {}}`, or references to some of the source's. */
  items: Json;
  /** The name-table entries chosen references need. */
  names?: Json;
  /** The bodies of this part a join, cut or intersect acts on; none: all of them. */
  targets: PickedRef[];
  /** Inputs the panel does not show (overrides), kept as found. */
  kept?: { overrides?: Json };
}

const OPERATIONS: readonly string[] = ['new', 'join', 'cut', 'intersect'];

export const sourceKey = (s: DeriveSource | null): string =>
  !s ? '' : 'part' in s ? `part:${s.part}` : 'assembly' in s ? `assembly:${s.assembly}` : `component:${s.component}`;

export function sourceOfKey(key: string): DeriveSource | null {
  const [kind, id] = key.split(':');
  if (!id) return null;
  return kind === 'part'
    ? { part: id }
    : kind === 'assembly'
      ? { assembly: id }
      : kind === 'component'
        ? { component: id }
        : null;
}

/**
 * What a part can derive from: the other parts, the assemblies and the
 * library's documents, leaving out every source that would loop back to the
 * part (`loopingSource`).
 */
export function deriveSources(doc: Doc, part: string): { key: string; label: string }[] {
  return [
    ...partsOf(doc).map((p) => ({ key: `part:${String(p.id)}`, label: String(p.name) })),
    ...assembliesOf(doc).map((a) => ({ key: `assembly:${String(a.id)}`, label: `${String(a.name)} (assembly)` })),
    ...libraryOf(doc)
      .filter((e) => e.kind === 'document')
      .map((e) => ({ key: `component:${String(e.id)}`, label: `${String(e.name)} (component)` })),
  ].filter((s) => {
    const source = sourceOfKey(s.key);
    return source !== null && loopingSource(doc, part, source) === null;
  });
}

/** Whether `assembly` places `part`, itself or through the assemblies it places, at any depth. */
function holds(doc: Doc, assembly: string, part: string, seen = new Set<string>()): boolean {
  if (seen.has(assembly)) return false;
  seen.add(assembly);
  const row = assembliesOf(doc).find((a) => a.id === assembly);
  const instances = Array.isArray(row?.instances) ? (row.instances as Json[]) : [];
  return instances.some((i) => {
    const of = isPlainObject(i.of) ? i.of : {};
    if (isPlainObject(of.part)) return of.part.id === part;
    return isPlainObject(of.assembly) && holds(doc, String(of.assembly.id), part, seen);
  });
}

/**
 * Why `part` cannot derive from `source`: the source is the part, or is
 * built from it (an assembly that holds it at any depth, a part that derives
 * from it), so the derive would loop back to the part (20); null when it can.
 */
export function loopingSource(doc: Doc, part: string, source: DeriveSource): string | null {
  if ('component' in source) return null;
  const id = 'part' in source ? source.part : source.assembly;
  const name = (rows: Json[], of: string) => String(rows.find((r) => r.id === of)?.name ?? of);
  const own = name(partsOf(doc), part);
  if (id === part) return `${own} cannot derive from itself`;
  if (!builtFrom(doc, id).has(part)) return null;
  if ('part' in source) return `${own} cannot derive from ${name(partsOf(doc), id)}: it derives from ${own}`;
  const label = name(assembliesOf(doc), id);
  return holds(doc, id, part)
    ? `${own} cannot derive from ${label}: ${label} holds ${own}`
    : `${own} cannot derive from ${label}: a part ${label} holds derives from ${own}`;
}

/** The frame's rotation of a derive that is not turned. */
export const IDENTITY_ROTATION = 'rotate(vector(0, 0, 1), 0 deg)';

export function newDeriveForm(doc: Doc, part: string, instance: string): DeriveForm {
  const first = deriveSources(doc, part)[0];
  return {
    source: first ? sourceOfKey(first.key) : null,
    x: '0',
    y: '0',
    z: '0',
    operation: 'new',
    mirror: 'none',
    instance,
    items: { all: {} },
    targets: [],
    angles: ['0', '0', '0'],
    rows: {},
    values: {},
    place: null,
    flip: false,
    mate: null,
  };
}

const PLACEMENT = { type: 'placement' } as const;

export function buildDerive(doc: Doc, target: FeatureTarget, form: DeriveForm, values: ValueSlots): Built {
  if (!form.source) return { ok: false, message: 'Choose what to derive', field: 'source' };
  const looping = loopingSource(doc, target.part, form.source);
  if (looping) return { ok: false, message: looping, field: 'source' };
  const from: Json =
    'part' in form.source
      ? { part: { id: form.source.part } }
      : 'assembly' in form.source
        ? { assembly: { id: form.source.assembly } }
        : {
            component: {
              value: values.value(['from', 'component', 'value'], {
                expr: {
                  text: 'component',
                  grammar: 1,
                  refs: { component: { library: { id: form.source.component } } },
                },
              }),
            },
          };
  let rotation = form.rotation?.trim() || IDENTITY_ROTATION;
  if (!form.rotation?.trim()) {
    const angles = parseTriple(form.angles);
    if (!angles) return { ok: false, message: 'The rotation is three angles in degrees', field: 'angles' };
    if (angles.some((a) => a !== 0)) rotation = rotationText(angles);
  }
  // An override naming what the part does not have is refused in words, by its parameter.
  const problem = overrideProblem(doc, formParameters(doc, form), { part: target.part, feature: target.feature });
  if (problem) return { ok: false, message: problem, field: 'values' };
  // Names in the fields are the part's parameters and named values.
  const path = form.place ? ['frame', 'attach', 'offset'] : ['frame', 'fixed', 'placement'];
  const position = writtenVector(doc, scopeOf(doc, target), [form.x, form.y, form.z], ['X', 'Y', 'Z']);
  if (!position.ok)
    return { ok: false, message: position.message, field: (['x', 'y', 'z'] as const)[position.index] ?? 'x' };
  const offset = bindValue(doc, target, values, path, `placement(${position.text}, ${rotation})`, PLACEMENT, 'x');
  if (!offset.ok) return offset;
  const frame: Json = form.place
    ? {
        attach: {
          support: [form.place.reference],
          mode: values.choice(['frame', 'attach', 'mode'], 'plane'),
          offset: offset.value,
          flip: values.flag(['frame', 'attach', 'flip'], form.flip),
        },
      }
    : { fixed: { placement: offset.value } };
  const inputs: Json = {
    ...(target.base ?? {}),
    from,
    instance: form.instance,
    items: form.items,
    overrides: deriveOverrides(doc, target, form),
    frame,
    operation: {
      op: values.choice(['operation', 'op'], form.operation),
      targets: targetsInput(form.operation === 'new' ? [] : form.targets),
      keepTools: values.flag(['operation', 'keepTools'], false),
    },
  };
  delete inputs.mate;
  if (form.mate) inputs.mate = mateInput(form.mate, values);
  delete inputs.mirror;
  if (form.mirror !== 'none') inputs.mirror = { plane: { standard: { name: form.mirror } } };
  const targetNames = form.operation === 'new' ? {} : namesOf(form.targets);
  const mateNames = form.mate && 'frame' in form.mate ? namesOf([form.mate.frame]) : {};
  const name = deriveName(doc, target, inputs);
  return {
    ok: true,
    inputs,
    names: { ...(form.names ?? {}), ...targetNames, ...namesOf([form.place]), ...mateNames },
    ...(name ? { name } : {}),
  };
}

/** The designation (16.4) a derive's inputs give its component; null for a part, an assembly, or none. */
export function deriveDesignation(doc: Doc, inputs: Json): string | null {
  const component = componentOfSource(doc, sourceOfFrom(inputs.from));
  const overrides = Array.isArray(inputs.overrides) ? (inputs.overrides as Json[]) : [];
  return component ? componentDesignation(doc, component, overrides) : null;
}

/**
 * A derive's name as the panel writes it: a new derive of a component with a designation is named by it
 * ("M5 × 16 hex bolt — ISO 4017"); an edited one still named by its old designation follows the new one, keeping
 * what was added after it. Null leaves the name as it is.
 */
function deriveName(doc: Doc, target: FeatureTarget, inputs: Json): string | null {
  const after = deriveDesignation(doc, inputs);
  if (!after) return null;
  if (!target.base) return after;
  const before = deriveDesignation(doc, target.base);
  const name = findFeature(doc, target.feature)?.name;
  if (!before || typeof name !== 'string' || !name.startsWith(before)) return null;
  return after + name.slice(before.length);
}

/** What a derive's stored `from` names; null for one the panel does not read. */
export function sourceOfFrom(from: unknown): DeriveSource | null {
  if (!isPlainObject(from)) return null;
  if (isPlainObject(from.part)) return { part: String(from.part.id) };
  if (isPlainObject(from.assembly)) return { assembly: String(from.assembly.id) };
  if (isPlainObject(from.component)) {
    const refs = at(from.component, 'value', 'def', 'expr', 'refs') as Json | undefined;
    const ref = refs ? Object.values(refs)[0] : undefined;
    return isPlainObject(ref) && isPlainObject(ref.library) ? { component: String(ref.library.id) } : null;
  }
  return null;
}

export function readDerive(doc: Doc, _part: string, inputs: Json): DeriveForm | null {
  const source = sourceOfFrom(inputs.from);
  if (!source) return null;
  const frame = inputs.frame as Json | undefined;
  const read = fieldReader(doc);
  const attach = isPlainObject(frame?.attach) ? frame.attach : null;
  const support =
    attach && Array.isArray(attach.support) && attach.support.length === 1 ? (attach.support[0] as Json) : null;
  const onPlane = !!attach && !!support && read.choice(attach.mode) === 'plane' && attach.xAxis === undefined;
  if (!isPlainObject(frame?.fixed) && !onPlane) return null;
  const placed = readPlacementText(exprText(isPlainObject(frame?.fixed) ? frame.fixed.placement : attach?.offset));
  if (!placed) return null;
  const place: PickedRef | null =
    onPlane && support ? { reference: support, names: {}, label: planeLabel(support) } : null;
  const parts = placed.position;
  const mirror = at(inputs, 'mirror', 'plane', 'standard', 'name');
  const op = read.choice(at(inputs, 'operation', 'op'));
  return {
    source,
    x: fieldText(parts[0] ?? '0'),
    y: fieldText(parts[1] ?? '0'),
    z: fieldText(parts[2] ?? '0'),
    operation: OPERATIONS.includes(op as string) ? (op as DeriveOperation) : 'new',
    mirror: mirror === 'xy' || mirror === 'xz' || mirror === 'yz' ? mirror : 'none',
    ...anglesOrRotation(placed.rotation),
    mate: readMate(inputs.mate),
    place,
    flip: onPlane && attach ? read.flag(attach.flip) : false,
    instance: String(inputs.instance),
    items: isPlainObject(inputs.items) ? inputs.items : { all: {} },
    targets: readTargets(inputs.operation),
    ...fieldsOf(doc, source, Array.isArray(inputs.overrides) ? (inputs.overrides as Json[]) : []),
    kept: { overrides: inputs.overrides as Json },
  };
}

/** A stored rotation as angle fields when it reads as angles, else kept as written. */
function anglesOrRotation(text: string): Pick<DeriveForm, 'angles' | 'rotation'> {
  const angles = anglesOfRotationText(text);
  return angles ? { angles: angles.map(tidy) as DeriveForm['angles'] } : { angles: ['0', '0', '0'], rotation: text };
}

/** A derive's mate (11.1): the source's joint origin by id, a face of the source, or none. */
export type DeriveMate = { origin: string } | { frame: PickedRef } | null;

/** The `mate` input of a form's mate: a picked face of the source stands its frame on it, unturned. */
export function mateInput(mate: NonNullable<DeriveMate>, values: ValueSlots): Json {
  if ('origin' in mate) return { origin: { id: mate.origin } };
  return {
    frame: {
      attach: {
        support: [mate.frame.reference],
        mode: values.choice(['mate', 'frame', 'attach', 'mode'], 'plane'),
        offset: values.literal(
          ['mate', 'frame', 'attach', 'offset'],
          `placement(vector(0 mm, 0 mm, 0 mm), ${IDENTITY_ROTATION})`,
        ),
        flip: values.flag(['mate', 'frame', 'attach', 'flip'], false),
      },
    },
  };
}

/** A stored mate as a form's: a joint origin, or the face of the source its frame stands on. */
export function readMate(mate: unknown): DeriveMate {
  if (!isPlainObject(mate)) return null;
  if (isPlainObject(mate.origin) && typeof mate.origin.id === 'string') return { origin: mate.origin.id };
  const support = at(mate, 'frame', 'attach', 'support');
  return Array.isArray(support) && support.length === 1
    ? { frame: { reference: support[0] as Json, names: {}, label: 'Face of the component' } }
    : null;
}

/** The joint origins (7.1) of the part a derive copies, by id and name, for its Mate choice. */
export function sourceJointOrigins(doc: Doc, source: DeriveSource | null): { id: string; name: string }[] {
  if (!source || 'assembly' in source) return [];
  const component = componentOfSource(doc, source);
  const holder = component ?? doc;
  const id = component
    ? isPlainObject((component.root as Json | undefined)?.part)
      ? String(((component.root as Json).part as Json).id)
      : ''
    : (source as { part: string }).part;
  const part = ((holder.parts as Json[] | undefined) ?? []).find((p) => p.id === id);
  return ((part?.jointOrigins as Json[] | undefined) ?? []).map((o, i) => ({
    id: String(o.id),
    name: typeof o.name === 'string' && o.name.trim() !== '' ? o.name : `Origin ${i + 1}`,
  }));
}

/** A label for a plane a derive stands on. */
function planeLabel(ref: Json): string {
  const name = at(ref, 'standard', 'name');
  return typeof name === 'string' ? `${name.toUpperCase()} plane` : 'Face';
}

/** The component document a derive's source names, when it is a library component. */
export function componentOfSource(doc: Doc, source: DeriveSource | null): Doc | null {
  if (!source || !('component' in source)) return null;
  const entry = libraryOf(doc).find((e) => e.id === source.component);
  const definition = ((entry?.content as Json | undefined)?.inline as Json | undefined)?.definition;
  return isPlainObject(definition) ? (definition as Doc) : null;
}

/** The public parameters a derive of `source` sets, with nothing set: a component's; none for a part or an assembly. */
export function deriveParameters(doc: Doc, source: DeriveSource | null): ParameterFields {
  const component = componentOfSource(doc, source);
  return component ? parameterFields(component, []) : { params: [], configurations: [], values: {}, rows: {} };
}

/** A form's public parameters: the component's, with the values and rows the form sets. */
export function formParameters(doc: Doc, form: Pick<DeriveForm, 'source' | 'values' | 'rows'>): ParameterFields {
  const fields = deriveParameters(doc, form.source);
  return {
    ...fields,
    values: Object.fromEntries(fields.params.map((p) => [p.id, form.values[p.id] ?? ''])),
    rows: Object.fromEntries(fields.configurations.map((c) => [c.input.id, form.rows[c.input.id] ?? null])),
  };
}

const targetOf = (o: Json): unknown =>
  (((o.value as Json | undefined)?.target as Json | undefined)?.parameter as Json | undefined)?.id;

/** The values and rows a derive's overrides set, by parameter id. */
function fieldsOf(doc: Doc, source: DeriveSource, overrides: readonly Json[]): Pick<DeriveForm, 'values' | 'rows'> {
  const component = componentOfSource(doc, source);
  if (!component) return { values: {}, rows: {} };
  const { values, rows } = parameterFields(component, overrides);
  return { values, rows };
}

/**
 * The derive's overrides: the form's public values and configuration rows, bound in the part up to the derive, and
 * any override of a parameter the component no longer has public, kept as found.
 */
function deriveOverrides(doc: Doc, target: FeatureTarget, form: DeriveForm): Json[] {
  const kept = Array.isArray(form.kept?.overrides) ? (form.kept.overrides as Json[]) : [];
  const fields = formParameters(doc, form);
  const shown = new Set([...fields.params.map((p) => p.id), ...fields.configurations.map((c) => c.input.id)]);
  const others = kept.filter((o) => !shown.has(targetOf(o) as string));
  return boundOverrides(
    doc,
    { part: target.part, feature: target.feature },
    [...others, ...editOverrides(fields)],
    kept,
  );
}
