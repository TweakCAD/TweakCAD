/**
 * The primitive command's model (appendix A `core.primitive`): a box,
 * cylinder, sphere, cone or torus from numbers, on a plane (a standard plane,
 * a construction plane or a flat face; the XY plane until one is picked) with
 * its base at a position in the plane's frame (`anchor` `base`): a box,
 * cylinder or cone stands on the plane and its height runs along the plane's
 * normal, the other way for a negative height; a sphere or torus is centred
 * there. New, joined, cut or intersected. A primitive stored centred on its
 * frame (no `anchor`) is read as the same solid on its base. A new
 * primitive's base is drawn in the view (`primitiveDraw.ts`) before anything
 * is previewed, unless a field is typed in first.
 */
import { isPlainObject } from '@tweakcad/format';
import type { Doc, Json } from '@tweakcad/editor';
import type { Operation } from './extrude';
import {
  at,
  bindValue,
  boundLength,
  exprText,
  fieldReader,
  fieldText,
  namesOf,
  needsPick,
  operationInput,
  readTargets,
  type Built,
  type FeatureTarget,
  type PickedRef,
  type ValueSlots,
} from './feature';
import { placementProblem, readPlacement, placementText } from './bodyFeatures';
import { nextFeatureName } from './common';
import { findFeature } from '../features';

export type PrimitiveShape = 'box' | 'cylinder' | 'sphere' | 'cone' | 'torus';

/** Each shape's length fields, in the order the panel shows them, with their labels and defaults. */
export const SHAPE_FIELDS: Record<
  PrimitiveShape,
  readonly { field: string; label: string; initial: string; zero?: boolean }[]
> = {
  box: [
    { field: 'width', label: 'Width', initial: '20' },
    { field: 'depth', label: 'Depth', initial: '20' },
    { field: 'height', label: 'Height', initial: '20' },
  ],
  cylinder: [
    { field: 'radius', label: 'Radius', initial: '10' },
    { field: 'height', label: 'Height', initial: '20' },
  ],
  sphere: [{ field: 'radius', label: 'Radius', initial: '10' }],
  cone: [
    { field: 'bottomRadius', label: 'Bottom R', initial: '10', zero: true },
    { field: 'topRadius', label: 'Top R', initial: '0', zero: true },
    { field: 'height', label: 'Height', initial: '20' },
  ],
  torus: [
    { field: 'majorRadius', label: 'Ring R', initial: '20' },
    { field: 'minorRadius', label: 'Tube R', initial: '5' },
  ],
};

export const SHAPE_NAMES: Record<PrimitiveShape, string> = {
  box: 'Box',
  cylinder: 'Cylinder',
  sphere: 'Sphere',
  cone: 'Cone',
  torus: 'Torus',
};

export interface PrimitiveForm {
  shape: PrimitiveShape;
  /** Expression texts by field, for every shape, so switching shape keeps what was typed. */
  dims: Record<string, string>;
  /** The plane the primitive stands on; x, y and z are in its frame. */
  plane: PickedRef;
  /**
   * The point x, y and z place: the base (the bottom of a box, cylinder or
   * cone, the centre of a sphere or torus), or the centre for a frame kept
   * as found that the panel cannot move onto the base.
   */
  anchor: 'base' | 'centre';
  x: string;
  y: string;
  z: string;
  operation: Operation;
  /** The bodies a join, cut or intersect acts on; none: all bodies. */
  targets: PickedRef[];
  /** A frame the panel does not offer (attached to geometry), kept as found. */
  keptFrame?: Json | undefined;
  /** The base is still to be drawn in the view: nothing is previewed or written until it is, or until a field is typed in. */
  drawing?: boolean | undefined;
}

/** The XY plane, where a primitive stands until another plane is picked. */
export const XY_PLANE: PickedRef = { reference: { standard: { name: 'xy' } }, names: {}, label: 'XY plane' };

/** Whether a shape stands on its plane, its base on it: a box, cylinder or cone; a sphere or torus is centred on it. */
export const hasHeight = (shape: PrimitiveShape): boolean =>
  shape === 'box' || shape === 'cylinder' || shape === 'cone';

/**
 * The base's offset from the plane of a primitive stored centred on it,
 * centre offset `z`: half its height lower where it has a height (as an
 * expression when either is one), `z` itself for a sphere or torus.
 */
export function baseOffset(shape: PrimitiveShape, dims: Record<string, string>, z: string): string {
  const centre = z.trim() === '' ? '0' : z.trim();
  if (!hasHeight(shape)) return centre;
  const height = (dims.height ?? '').trim();
  const [c, h] = [Number(centre), height === '' ? NaN : Number(height)];
  if (Number.isFinite(c) && Number.isFinite(h)) return String(c - h / 2 + 0);
  if (centre === `(${height}) / 2` || centre === `${height} / 2`) return '0';
  return `(${centre}) - (${height}) / 2`;
}

/** A field's refusal as the panel shows it: led by the field's name, without where in the text it was found. */
function fieldMessage(label: string, message: string): string {
  const plain = message.replace(/ at offset \d+$/, '');
  return plain.startsWith(label) ? plain : `${label}: ${plain}`;
}

/** A new primitive: on the XY plane, its base on the plane, a new body. */
export function newPrimitiveForm(shape: PrimitiveShape): PrimitiveForm {
  const dims: Record<string, string> = {};
  for (const fields of Object.values(SHAPE_FIELDS)) for (const f of fields) dims[f.field] ??= f.initial;
  for (const f of SHAPE_FIELDS[shape]) dims[f.field] = f.initial;
  return {
    shape,
    dims,
    plane: XY_PLANE,
    anchor: 'base',
    x: '0',
    y: '0',
    z: '0',
    operation: 'new',
    targets: [],
  };
}

const PLACEMENT = { type: 'placement' } as const;

export function buildPrimitive(doc: Doc, target: FeatureTarget, form: PrimitiveForm, values: ValueSlots): Built {
  if (form.drawing)
    return needsPick(
      form.shape === 'box'
        ? 'Draw the base: click two corners on the plane'
        : 'Draw the base: click its centre on the plane, then its size',
      'base',
    );
  const shape: Json = {};
  const n: Record<string, number | null> = {};
  for (const f of SHAPE_FIELDS[form.shape]) {
    const b = boundLength(
      doc,
      target,
      values,
      ['shape', form.shape, f.field],
      form.dims[f.field] ?? '',
      f.field,
      f.label,
      // On its base a negative height runs the other way from the plane.
      { allowZero: f.zero === true, allowNegative: f.field === 'height' && form.anchor === 'base' },
    );
    if (!b.ok) return { ...b, message: fieldMessage(f.label, b.message) };
    shape[f.field] = b.value;
    n[f.field] = b.stored as number | null;
  }
  if (form.shape === 'cone' && n.bottomRadius === 0 && n.topRadius === 0)
    return { ok: false, message: 'A cone needs at least one non-zero radius', field: 'bottomRadius' };
  if (
    form.shape === 'torus' &&
    typeof n.minorRadius === 'number' &&
    typeof n.majorRadius === 'number' &&
    n.minorRadius >= n.majorRadius
  ) {
    return { ok: false, message: 'Tube radius must be smaller than ring radius', field: 'minorRadius' };
  }
  let frame: Json;
  const position = { x: form.x, y: form.y, z: form.z, axis: ['0', '0', '1'] as [string, string, string], angle: '0' };
  const problem = form.keptFrame ? null : placementProblem(doc, target, position, ['X', 'Y', 'Offset']);
  if (problem) {
    const field = problem.startsWith('X:') ? 'x' : problem.startsWith('Y:') ? 'y' : 'z';
    return { ok: false, message: problem, field };
  }
  const placement = placementText(position);
  if (form.keptFrame) frame = form.keptFrame;
  else if (isFixedXY(form.plane)) {
    // On the XY plane the frame is the part's own, written as a fixed placement.
    const p = bindValue(doc, target, values, ['frame', 'fixed', 'placement'], placement, PLACEMENT, 'position');
    if (!p.ok) return p;
    frame = { fixed: { placement: p.value } };
  } else {
    const o = bindValue(doc, target, values, ['frame', 'attach', 'offset'], placement, PLACEMENT, 'position');
    if (!o.ok) return o;
    frame = {
      attach: {
        support: [form.plane.reference],
        mode: values.choice(['frame', 'attach', 'mode'], 'plane'),
        offset: o.value,
        flip: values.flag(['frame', 'attach', 'flip'], false),
      },
    };
  }
  // The stored anchor gives way to the form's.
  const kept: Json = { ...(target.base ?? {}) };
  delete kept.anchor;
  return {
    ok: true,
    inputs: {
      ...kept,
      shape: { [form.shape]: shape },
      ...(form.anchor === 'base' ? { anchor: { base: {} } } : {}),
      frame,
      operation: operationInput(
        values,
        at(target.base, 'operation'),
        form.operation,
        form.operation === 'new' ? [] : form.targets,
      ),
    },
    names: namesOf([form.plane, ...form.targets]),
    ...nameAfter(doc, target, form.shape),
  };
}

/**
 * A primitive's name as the panel writes it, after the shape it ends up
 * as. A new one opened as another shape takes the shape's next name
 * ("Cone 1"). An edited one whose shape changed follows the new shape
 * while its name still starts with the old shape's automatic name
 * ("Cylinder 2 left" becomes "Cone 1 left"); a name of the user's own
 * stays. Nothing when the name stays as it is.
 */
function nameAfter(doc: Doc, target: FeatureTarget, shape: PrimitiveShape): { name?: string } {
  const stored = target.base ? findFeature(doc, target.feature)?.name : target.name;
  const now = typeof stored === 'string' ? stored : undefined;
  const before = target.base ? shapeOf(target.base) : shapeNamed(now);
  if (now === undefined || !before || before === shape) return {};
  const automatic = new RegExp(`^${SHAPE_NAMES[before]} \\d+`).exec(now);
  if (!automatic) return {};
  return { name: nextFeatureName(doc, target.part, SHAPE_NAMES[shape]) + now.slice(automatic[0].length) };
}

/** The shape stored inputs make. */
function shapeOf(inputs: Json): PrimitiveShape | null {
  const shape = isPlainObject(inputs.shape) ? Object.keys(inputs.shape)[0] : undefined;
  return shape && shape in SHAPE_NAMES ? (shape as PrimitiveShape) : null;
}

/** The shape whose automatic name ("Cylinder 1") a new primitive's name is. */
function shapeNamed(name: string | undefined): PrimitiveShape | null {
  const found = Object.entries(SHAPE_NAMES).find(([, base]) => name?.startsWith(`${base} `));
  return found ? (found[0] as PrimitiveShape) : null;
}

/** Whether a plane pick is the XY standard plane, the part's own frame. */
function isFixedXY(plane: PickedRef): boolean {
  return at(plane.reference, 'standard', 'name') === 'xy';
}

/** A label for a stored plane support. */
function planeLabel(ref: Json): string {
  const name = at(ref, 'standard', 'name');
  return typeof name === 'string' ? `${name.toUpperCase()} plane` : 'Plane';
}

export function readPrimitive(doc: Doc, _part: string, inputs: Json): PrimitiveForm | null {
  const shapeInput = inputs.shape as Json | undefined;
  const shape = shapeInput ? (Object.keys(shapeInput)[0] as PrimitiveShape | undefined) : undefined;
  if (!shape || !(shape in SHAPE_FIELDS)) return null;
  const form = newPrimitiveForm(shape);
  for (const f of SHAPE_FIELDS[shape]) form.dims[f.field] = fieldText(exprText(at(shapeInput, shape, f.field)));
  const frame = inputs.frame as Json | undefined;
  const attach = frame && isPlainObject(frame.attach) ? frame.attach : null;
  const support =
    attach && Array.isArray(attach.support) && attach.support.length === 1 ? (attach.support[0] as Json) : null;
  const onPlane =
    attach &&
    support &&
    fieldReader(doc).choice(attach.mode) === 'plane' &&
    !fieldReader(doc).flag(attach.flip) &&
    attach.xAxis === undefined;
  const fields =
    frame && isPlainObject(frame.fixed)
      ? readPlacement(exprText(frame.fixed.placement))
      : onPlane
        ? readPlacement(exprText(attach.offset))
        : null;
  const onBase = isPlainObject(inputs.anchor) && 'base' in inputs.anchor;
  if (fields && fields.angle === '0') {
    // One stored centred is the same solid on its base, its offset half its height lower.
    const z = onBase ? fields.z : baseOffset(shape, form.dims, fields.z);
    Object.assign(form, { x: fields.x, y: fields.y, z });
    if (onPlane && support) form.plane = { reference: support, names: {}, label: planeLabel(support) };
  } else {
    form.keptFrame = frame;
    form.anchor = onBase ? 'base' : 'centre';
  }
  const op = fieldReader(doc).choice(at(inputs, 'operation', 'op'));
  if (op === 'new' || op === 'join' || op === 'cut' || op === 'intersect') form.operation = op;
  form.targets = readTargets(inputs.operation);
  return form;
}
