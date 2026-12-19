/**
 * The Coil command's model (appendix A `core.coil`): a round, square or
 * triangular section swept along a helix, made as a body or joined to,
 * cut from or intersected with bodies, as an extrude is.
 *
 * The helix stands on a plane (a default plane, a construction plane or a
 * flat face) about the line through a centre point along the plane's
 * normal (Flip turns it the other way), from that point. The centre is the
 * origin until a point is picked: a sketch point, a vertex, a construction
 * point or a circular edge's centre. The section is centred on the helix,
 * whose diameter the coil gives. Two of turns, height and pitch are given,
 * the third follows from them.
 */
import { COIL_SECTIONS, isPlainObject } from '@tweakcad/format';
import type { Doc, Json } from '@tweakcad/editor';
import type { ValueTarget } from '@tweakcad/format';
import {
  at,
  bindValue,
  boundLength,
  exprText,
  fieldReader,
  fieldText,
  measured,
  namesOf,
  operationInput,
  readTargets,
  type Bound,
  type Built,
  type FeatureTarget,
  type PickedRef,
  type ValueSlots,
} from './feature';
import { planePick } from './draft';
import { OPERATIONS, type Operation } from './extrude';

/** Which two of turns, height and pitch the coil is given by. */
export type CoilType = 'turnsHeight' | 'turnsPitch' | 'heightPitch';
export type CoilSection = (typeof COIL_SECTIONS)[number];
export type Hand = 'right' | 'left';

export interface CoilForm {
  plane: PickedRef;
  /** The point the helix starts from; null for the origin. */
  centre: PickedRef | null;
  flip: boolean;
  diameter: string;
  type: CoilType;
  turns: string;
  height: string;
  pitch: string;
  hand: Hand;
  section: CoilSection;
  size: string;
  operation: Operation;
  targets: PickedRef[];
}

/** A new coil: on the XY plane about the origin, 5 turns over 20 mm, a 2 mm round section on a 20 mm diameter. */
export function newCoilForm(hasBody: boolean): CoilForm {
  return {
    plane: planePick({ standard: { name: 'xy' } }),
    centre: null,
    flip: false,
    diameter: '20',
    type: 'turnsHeight',
    turns: '5',
    height: '20',
    pitch: '4',
    hand: 'right',
    section: 'round',
    size: '2',
    operation: hasBody ? 'join' : 'new',
    targets: [],
  };
}

const TURNS: ValueTarget = { type: 'number', quantity: 'ratio' };
const ORIGIN: Json = { standard: { name: 'origin' } };

function boundTurns(
  doc: Doc,
  target: FeatureTarget,
  values: ValueSlots,
  path: (string | number)[],
  text: string,
): Bound {
  const b = bindValue(doc, target, values, path, text, TURNS, 'turns');
  if (b.ok && !measured(b) && !((b.stored as number) > 0))
    return { ok: false, message: 'Turns must be more than 0', field: 'turns' };
  return b;
}

export function buildCoil(doc: Doc, target: FeatureTarget, form: CoilForm, values: ValueSlots): Built {
  const diameter = boundLength(doc, target, values, ['diameter'], form.diameter, 'diameter', 'Diameter');
  if (!diameter.ok) return diameter;
  const size = boundLength(doc, target, values, ['section', 'shape', 'size'], form.size, 'size', 'Section size');
  if (!size.ok) return size;
  let advance: Json;
  let height: Json | undefined;
  const length = (path: (string | number)[], text: string, field: string, label: string) =>
    boundLength(doc, target, values, path, text, field, label);
  if (form.type === 'turnsPitch') {
    const t = boundTurns(doc, target, values, ['advance', 'turnsAndPitch', 't'], form.turns);
    if (!t.ok) return t;
    const p = length(['advance', 'turnsAndPitch', 'p'], form.pitch, 'pitch', 'Pitch');
    if (!p.ok) return p;
    advance = { turnsAndPitch: { t: t.value, p: p.value } };
  } else {
    const h = length(['height'], form.height, 'height', 'Height');
    if (!h.ok) return h;
    height = h.value;
    if (form.type === 'turnsHeight') {
      const t = boundTurns(doc, target, values, ['advance', 'turns', 't'], form.turns);
      if (!t.ok) return t;
      advance = { turns: { t: t.value } };
    } else {
      const p = length(['advance', 'pitch', 'p'], form.pitch, 'pitch', 'Pitch');
      if (!p.ok) return p;
      advance = { pitch: { p: p.value } };
    }
  }
  const inputs: Json = {
    ...(target.base ?? {}),
    axis: {
      through: {
        point: { of: { ref: form.centre?.reference ?? ORIGIN } },
        direction: {
          normal: {
            ref: form.plane.reference,
            reversed: values.flag(['axis', 'through', 'direction', 'normal', 'reversed'], form.flip),
          },
        },
      },
    },
    diameter: diameter.value,
    advance,
    handedness: values.choice(['handedness'], form.hand),
    section: { shape: { kind: values.choice(['section', 'shape', 'kind'], form.section), size: size.value } },
    operation: operationInput(
      values,
      at(target.base, 'operation'),
      form.operation,
      form.operation === 'new' ? [] : form.targets,
    ),
  };
  // A coil by turns and pitch has no height.
  delete inputs.height;
  if (height !== undefined) inputs.height = height;
  return { ok: true, inputs, names: namesOf([form.plane, form.centre, ...form.targets]) };
}

/**
 * The form a stored coil reads back as; null for one the panel does not
 * show: of sketch profiles, or about an axis given otherwise than by a
 * plane's normal through a point.
 */
export function readCoil(doc: Doc, _part: string, inputs: Json): CoilForm | null {
  const read = fieldReader(doc);
  const point = at(inputs, 'axis', 'through', 'point', 'of', 'ref');
  const normal = at(inputs, 'axis', 'through', 'direction', 'normal');
  const shape = at(inputs, 'section', 'shape');
  if (!isPlainObject(point) || !isPlainObject(normal) || !isPlainObject(shape)) return null;
  const form = newCoilForm(false);
  form.plane = planePick(normal.ref as Json);
  form.centre = at(point, 'standard', 'name') === 'origin' ? null : { reference: point, names: {}, label: 'Centre' };
  form.flip = read.flag(normal.reversed);
  form.diameter = fieldText(exprText(inputs.diameter));
  const advance = inputs.advance as Json;
  if (isPlainObject(advance.turnsAndPitch)) {
    form.type = 'turnsPitch';
    form.turns = exprText(advance.turnsAndPitch.t);
    form.pitch = fieldText(exprText(advance.turnsAndPitch.p));
  } else if (isPlainObject(advance.turns)) {
    form.type = 'turnsHeight';
    form.turns = exprText(advance.turns.t);
    form.height = fieldText(exprText(inputs.height));
  } else if (isPlainObject(advance.pitch)) {
    form.type = 'heightPitch';
    form.pitch = fieldText(exprText(advance.pitch.p));
    form.height = fieldText(exprText(inputs.height));
  } else return null;
  form.hand = read.choice(inputs.handedness) === 'left' ? 'left' : 'right';
  const kind = read.choice(shape.kind);
  if (!(COIL_SECTIONS as readonly string[]).includes(kind)) return null;
  form.section = kind as CoilSection;
  form.size = fieldText(exprText(shape.size));
  const op = read.choice(at(inputs, 'operation', 'op'));
  if ((OPERATIONS as readonly string[]).includes(op)) form.operation = op as Operation;
  form.targets = readTargets(inputs.operation);
  return form;
}

const PLAIN = /^\s*(\d+\.?\d*|\.\d+)\s*$/;

/**
 * The form changed to `type`, the value it now works out kept as it was
 * where turns, height and pitch are plain numbers: switching to turns and
 * pitch from turns and height gives the pitch they made, and so on.
 */
export function withCoilType(form: CoilForm, type: CoilType): Partial<CoilForm> {
  const n = (text: string) => (PLAIN.test(text) ? Number(text) : null);
  const [t, h, p] = [n(form.turns), n(form.height), n(form.pitch)];
  const shown = (x: number) => String(Number(x.toPrecision(12)));
  const now: { turns: number | null; height: number | null; pitch: number | null } =
    form.type === 'turnsHeight'
      ? { turns: t, height: h, pitch: t && h !== null ? h / t : null }
      : form.type === 'turnsPitch'
        ? { turns: t, height: t !== null && p !== null ? t * p : null, pitch: p }
        : { turns: h !== null && p ? h / p : null, height: h, pitch: p };
  return {
    type,
    ...(now.turns !== null && now.turns > 0 ? { turns: shown(now.turns) } : {}),
    ...(now.height !== null && now.height > 0 ? { height: shown(now.height) } : {}),
    ...(now.pitch !== null && now.pitch > 0 ? { pitch: shown(now.pitch) } : {}),
  };
}
