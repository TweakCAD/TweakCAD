/**
 * The Draft command's model (appendix A `core.draft`): faces tilted by an
 * angle about where they meet a plane, narrowing along that plane's normal,
 * the pull direction. One plane is both the neutral plane and the pull
 * direction: a default plane, a construction plane or a flat face; Flip
 * pulls the other way.
 */
import { isPlainObject } from '@tweakcad/format';
import type { Doc, Json } from '@tweakcad/editor';
import {
  at,
  boundAngle,
  exprText,
  fieldReader,
  fieldText,
  measured,
  namesOf,
  needsPick,
  picksOf,
  referenceSet,
  sameReference,
  type Built,
  type FeatureTarget,
  type PickedRef,
  type ValueSlots,
} from './feature';

export interface DraftForm {
  /** The plane the faces are pulled from, which they tilt about. */
  plane: PickedRef | null;
  faces: PickedRef[];
  /** Pull against the plane's normal. */
  flip: boolean;
  angle: string;
}

/** A new draft: no plane or face yet, 3°. */
export const newDraftForm = (): DraftForm => ({ plane: null, faces: [], flip: false, angle: '3' });

/** A plane picked or stored, labelled as the panel lists it. */
export function planePick(reference: Json, label = 'Plane'): PickedRef {
  const name = at(reference, 'standard', 'name');
  return { reference, names: {}, label: typeof name === 'string' ? `${name.toUpperCase()} plane` : label };
}

export function buildDraft(doc: Doc, target: FeatureTarget, form: DraftForm, values: ValueSlots): Built {
  if (!form.plane) return needsPick('Pick the plane the faces are pulled from', 'plane');
  if (form.faces.length === 0) return needsPick('Pick the faces to draft', 'faces');
  const faces = referenceSet(
    form.faces.map((f) => f.reference),
    'faces',
    'A face',
  );
  if (!faces.ok) return faces;
  const angle = boundAngle(doc, target, values, ['angle'], form.angle, 'angle');
  if (!angle.ok) return angle;
  const a = angle.stored as number;
  if (!measured(angle) && !(a !== 0 && Math.abs(a) < 90))
    return { ok: false, message: 'Enter an angle between −90° and 90° that is not 0', field: 'angle' };
  return {
    ok: true,
    inputs: {
      ...(target.base ?? {}),
      faces: faces.set,
      neutral: form.plane.reference,
      pull: {
        normal: {
          ref: structuredClone(form.plane.reference),
          reversed: values.flag(['pull', 'normal', 'reversed'], form.flip),
        },
      },
      angle: angle.value,
    },
    names: namesOf([form.plane, ...form.faces]),
  };
}

/** The form a stored draft reads back as; null for one pulled along anything but its neutral plane's normal. */
export function readDraft(doc: Doc, _part: string, inputs: Json): DraftForm | null {
  const normal = at(inputs, 'pull', 'normal');
  const neutral = inputs.neutral as Json | undefined;
  if (!isPlainObject(normal) || !neutral || !sameReference(normal.ref as Json, neutral)) return null;
  return {
    plane: planePick(neutral),
    faces: picksOf(inputs.faces, 'Face'),
    flip: fieldReader(doc).flag(normal.reversed),
    angle: fieldText(exprText(inputs.angle), 'deg'),
  };
}
