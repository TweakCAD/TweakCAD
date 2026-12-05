/**
 * `core.derive` (11.1) as the Derive panel writes it: the bodies of another
 * part or assembly of this document, or of a library component, brought
 * into the active part, placed by an offset, optionally reflected in a
 * default plane (an opposite-hand part), as a new body, joined to the
 * part's bodies, cut from them or intersected with them; all the source's
 * bodies, or those of the names chosen (`deriveItems`).
 */
import { isPlainObject } from '@tweakcad/format';
import type { Doc, Json } from '@tweakcad/editor';
import { partsOf } from '../features';
import {
  at,
  bindValue,
  exprText,
  fieldReader,
  fieldText,
  namesOf,
  readTargets,
  targetsInput,
  type Built,
  type FeatureTarget,
  type PickedRef,
  type ValueSlots,
} from '../modeling/feature';
import { vectorText } from '../modeling/hole';
import { assembliesOf, libraryOf } from './assembly';
import {
  boundOverrides,
  componentConfigurations,
  rowOverrides,
  type ComponentConfiguration,
  type DeriveOperation,
} from './library';
import { anglesOfRotationText, parseTriple, readPlacementText, rotationText, tidy } from './placement';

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

/** What a part can derive from: the other parts, the assemblies and the library's documents. */
export function deriveSources(doc: Doc, part: string): { key: string; label: string }[] {
  return [
    ...partsOf(doc)
      .filter((p) => p.id !== part)
      .map((p) => ({ key: `part:${String(p.id)}`, label: String(p.name) })),
    ...assembliesOf(doc).map((a) => ({ key: `assembly:${String(a.id)}`, label: `${String(a.name)} (assembly)` })),
    ...libraryOf(doc)
      .filter((e) => e.kind === 'document')
      .map((e) => ({ key: `component:${String(e.id)}`, label: `${String(e.name)} (component)` })),
  ];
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
    place: null,
    flip: false,
    mate: null,
  };
}

const PLACEMENT = { type: 'placement' } as const;

export function buildDerive(doc: Doc, target: FeatureTarget, form: DeriveForm, values: ValueSlots): Built {
  if (!form.source) return { ok: false, message: 'Choose what to derive', field: 'source' };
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
  // Names in the fields are the part's parameters and named values.
  const path = form.place ? ['frame', 'attach', 'offset'] : ['frame', 'fixed', 'placement'];
  const offset = bindValue(
    doc,
    target,
    values,
    path,
    `placement(${vectorText([form.x, form.y, form.z])}, ${rotation})`,
    PLACEMENT,
    'x',
  );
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
  return { ok: true, inputs, names: { ...(form.names ?? {}), ...targetNames, ...namesOf([form.place]), ...mateNames } };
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
    rows: rowsOf(doc, source, Array.isArray(inputs.overrides) ? (inputs.overrides as Json[]) : []),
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
        offset: values.literal(['mate', 'frame', 'attach', 'offset'], `placement(vector(0 mm, 0 mm, 0 mm), ${IDENTITY_ROTATION})`),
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
  const id = component ? (isPlainObject((component.root as Json | undefined)?.part) ? String(((component.root as Json).part as Json).id) : '') : (source as { part: string }).part;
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

/** The configurations a derive of `source` can choose rows of: a component's public ones. */
export function deriveConfigurations(doc: Doc, source: DeriveSource | null): ComponentConfiguration[] {
  const component = componentOfSource(doc, source);
  return component ? componentConfigurations(component) : [];
}

const targetOf = (o: Json): unknown => (((o.value as Json | undefined)?.target as Json | undefined)?.parameter as Json | undefined)?.id;

/** The rows a derive's overrides choose, by configuration input id. */
function rowsOf(doc: Doc, source: DeriveSource, overrides: readonly Json[]): Record<string, string | null> {
  const rows: Record<string, string | null> = {};
  for (const c of deriveConfigurations(doc, source)) {
    const o = overrides.find((x) => targetOf(x) === c.input.id);
    const text = (((o?.value as Json | undefined)?.def as Json | undefined)?.expr as Json | undefined)?.text;
    rows[c.input.id] = typeof text === 'string' ? (/^\s*"(.*)"\s*$/.exec(text)?.[1] ?? text) : null;
  }
  return rows;
}

/** The derive's overrides: those kept as found, with the configuration rows the form chooses in place of theirs. */
function deriveOverrides(doc: Doc, target: FeatureTarget, form: DeriveForm): Json[] {
  const kept = Array.isArray(form.kept?.overrides) ? (form.kept.overrides as Json[]) : [];
  const configurations = deriveConfigurations(doc, form.source);
  if (configurations.length === 0) return kept;
  const inputs = new Set(configurations.map((c) => c.input.id));
  const others = kept.filter((o) => !inputs.has(targetOf(o) as string));
  return boundOverrides(doc, { part: target.part, feature: target.feature }, [...others, ...rowOverrides(configurations, form.rows)], kept);
}
