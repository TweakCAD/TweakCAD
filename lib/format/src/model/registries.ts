/** Registries and closed lists the core reader checks against (spec chapters 2, 6, 9, 11). */

export const FORMAT = 'tweakcad.document';
export const SCHEMA_VERSION = 2;
/** Newest naming-rules version this reader computes. */
export const NAMING_RULES = 1;
/** Expression grammar versions this reader evaluates. */
export const GRAMMARS: readonly number[] = [1];

/** Value-type registry (6.2). */
export const VALUE_TYPES = [
  'number',
  'integer',
  'boolean',
  'text',
  'choice',
  'vector',
  'placement',
  'date',
  'library',
] as const;
export type ValueType = (typeof VALUE_TYPES)[number];

/** Value types that carry a quantity (6.2). */
export const QUANTITY_TYPES: readonly string[] = ['number', 'vector'];

/** Quantity registry (2.6). */
export const QUANTITIES = [
  'length',
  'angle',
  'area',
  'volume',
  'mass',
  'density',
  'force',
  'torque',
  'pressure',
  'time',
  'ratio',
  'lead',
] as const;

/** Configuration input types (7.4). */
export const CONFIGURATION_INPUT_TYPES: readonly string[] = ['choice', 'boolean', 'integer'];

/** Measure kinds of a `measure` value (6.3). */
export const MEASURE_KINDS: readonly string[] = ['distance', 'length', 'area', 'volume', 'angle', 'radius'];

/** `standard` and `sketchStandard` reference names (9.1). */
export const STANDARD_NAMES: readonly string[] = ['xy', 'xz', 'yz', 'origin', 'x', 'y', 'z'];
export const SKETCH_STANDARD_NAMES: readonly string[] = ['origin', 'x', 'y'];

/** Initial joint kinds and their degrees of freedom, by name and axis in the joint-origin frame (12.1). */
export const JOINT_KINDS: Readonly<Record<string, readonly string[]>> = {
  rigid: [],
  revolute: ['rz'],
  slider: ['tz'],
  cylindrical: ['tz', 'rz'],
  pinSlot: ['tx', 'rz'],
  planar: ['tx', 'ty', 'rz'],
  ball: ['rz', 'ry', 'rx'],
};

/** The axes of the joint-origin frame a slider may slide along (12.1); absent, `z`. */
export const SLIDE_AXES: readonly string[] = ['x', 'y', 'z'];

/** The axes of the joint-origin frame a pin-slot's slot may run along (12.1), across its turn about z; absent, `x`. */
export const PIN_SLOT_SLIDE_AXES: readonly string[] = ['x', 'y'];

/**
 * A joint's degrees of freedom (12.1): its kind's, a slider's translation
 * along its `slide` axis, a pin-slot's along its `slide` axis then its turn;
 * undefined for an unknown kind.
 */
export function jointDofs(kind: unknown, slide?: unknown): readonly string[] | undefined {
  const dofs = typeof kind === 'string' && Object.hasOwn(JOINT_KINDS, kind) ? JOINT_KINDS[kind] : undefined;
  if (kind === 'slider' && typeof slide === 'string' && SLIDE_AXES.includes(slide)) return [`t${slide}`];
  if (kind === 'pinSlot' && typeof slide === 'string' && PIN_SLOT_SLIDE_AXES.includes(slide))
    return [`t${slide}`, 'rz'];
  return dofs;
}

/** Library entry kinds (11). */
export const LIBRARY_KINDS: readonly string[] = [
  'document',
  'material',
  'appearance',
  'threadStandard',
  'sheetMetalRules',
  'profileStandard',
  'font',
];

/** Grammar-1 reserved words: never names in `refs` (appendix B). */
export { RESERVED_WORDS } from '../expr';

/** Parameter and value names (6.2). */
export const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
