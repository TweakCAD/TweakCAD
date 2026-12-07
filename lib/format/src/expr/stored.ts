/**
 * The boundary between evaluation and stored values. Stored units are the
 * coherent base units, so a value crosses it as it is; only the checks apply,
 * and nothing is coerced or clamped.
 */

import { isFormatInteger } from '../collections';
import type { JsonValue } from '../canonical';
import type { Quaternion } from '../rotation';
import { ExprError } from './errors';
import { quantityNamed, quantityOf, RATIO, type Dimension, type Quantity } from './units';
import { sameType, typeOfValue, type ExprType, type ExprValue, type Vector3 } from './values';

export type ValueType =
  'number' | 'integer' | 'boolean' | 'text' | 'choice' | 'vector' | 'placement' | 'date' | 'library';

/** What a stored value must be. */
export interface ValueTarget {
  type: ValueType;
  /** For `number` and `vector`. */
  quantity?: string;
  /** For `choice`. */
  options?: readonly string[];
  /** Inclusive bounds in the stored unit; absent when unbounded. */
  range?: { min: number; max: number };
}

const RFC_3339 =
  /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:[Tt](?:[01]\d|2[0-3]):[0-5]\d:(?:[0-5]\d|60)(?:\.\d+)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/;

function targetQuantity(target: ValueTarget): Quantity {
  const quantity = target.quantity === undefined ? undefined : quantityNamed(target.quantity);
  if (quantity === undefined) throw new ExprError('unknown', `unknown quantity ${String(target.quantity)}`);
  return quantity;
}

/** A quantity in words, with its article. */
const QUANTITY_WORDS: Readonly<Record<string, string>> = {
  ratio: 'a number with no unit',
  length: 'a length',
  angle: 'an angle',
  area: 'an area',
  volume: 'a volume',
  mass: 'a mass',
  density: 'a density',
  force: 'a force',
  torque: 'a torque',
  pressure: 'a pressure',
  time: 'a time',
  lead: 'a length per angle (mm/deg)',
};

/** A dimension in words: its quantity's name, else its base dimensions ("a value in length·time"). */
function dimensionWords(dim: Dimension): string {
  const quantity = quantityOf(dim);
  if (quantity !== undefined) return QUANTITY_WORDS[quantity.name] ?? `a ${quantity.name}`;
  const names = ['length', 'mass', 'time', 'angle'];
  const factors = dim.flatMap((exponent, i) =>
    exponent === 0 ? [] : [exponent === 1 ? (names[i] as string) : `${names[i]}^${exponent}`],
  );
  return `a value in ${factors.join('·')}`;
}

/** What a value of `type` is, in words. */
function typeWords(type: ExprType): string {
  switch (type.kind) {
    case 'scalar':
      return dimensionWords(type.dim);
    case 'vector': {
      const one = dimensionWords(type.dim);
      return `a vector of ${one.slice(one.indexOf(' ') + 1)}s`;
    }
    case 'boolean':
      return 'true or false';
    case 'text':
      return 'a text';
    default:
      return `a ${type.kind}`;
  }
}

/** What a target needs, in words. */
function targetWords(target: ValueTarget): string {
  if (target.type === 'integer') return 'a whole number';
  if (target.type === 'choice') return 'one of the options';
  if (target.type === 'date') return 'a date';
  return typeWords(typeOfTarget(target));
}

/** The refusal of a value of `type` where `target` is needed. */
function mismatch(target: ValueTarget, type: ExprType): string {
  return `${targetWords(target)} is needed here, not ${typeWords(type)}`;
}

function checkRange(stored: number, range: ValueTarget['range']): void {
  if (range !== undefined && !(stored >= range.min && stored <= range.max)) {
    throw new ExprError('range', `${stored} is outside ${range.min} to ${range.max}`);
  }
}

/** The whole-expression check of a result type against what the value must be. */
export function checkTargetType(type: ExprType, target: ValueTarget): void {
  if (type.kind !== 'unknown' && !sameType(type, typeOfTarget(target))) {
    throw new ExprError('type', mismatch(target, type));
  }
}

/**
 * The stored literal of an evaluated value, which is the value as it is:
 * refuses a value of the wrong type or quantity, an integer that is not exact,
 * a text that is no option, and any number outside `range`.
 */
export function toStored(value: ExprValue, target: ValueTarget): JsonValue {
  const type = typeOfValue(value);
  if (!sameType(type, typeOfTarget(target))) {
    throw new ExprError('value', mismatch(target, type));
  }
  switch (value.kind) {
    case 'scalar':
      if (target.type === 'integer' && !isFormatInteger(value.value)) {
        throw new ExprError('value', `${value.value} is not an exact integer`);
      }
      checkRange(value.value, target.range);
      return value.value;
    case 'text':
      if (target.type === 'choice' && !target.options?.includes(value.value)) {
        throw new ExprError('value', `${JSON.stringify(value.value)} is not among the options`);
      }
      if (target.type === 'date' && !RFC_3339.test(value.value)) {
        throw new ExprError('value', `${JSON.stringify(value.value)} is not an RFC 3339 date`);
      }
      return value.value;
    case 'boolean':
      return value.value;
    case 'vector':
      return [...value.value];
    case 'placement':
      return { position: [...value.position], rotation: [...value.rotation] };
    case 'library':
      return value.id;
    default:
      throw new ExprError('value', `a ${value.kind} cannot be stored`);
  }
}

/** The value of a stored literal, read as it is. */
export function fromStored(literal: JsonValue, target: ValueTarget): ExprValue {
  const type = typeOfTarget(target);
  switch (type.kind) {
    case 'scalar':
      return { kind: 'scalar', dim: type.dim, value: literal as number };
    case 'vector':
      return { kind: 'vector', dim: type.dim, value: [...(literal as number[])] as Vector3 };
    case 'boolean':
      return { kind: 'boolean', value: literal as boolean };
    case 'text':
      return { kind: 'text', value: literal as string };
    case 'placement': {
      const { position, rotation } = literal as { position: Vector3; rotation: Quaternion };
      return { kind: 'placement', position: [...position], rotation: [...rotation] };
    }
    default:
      return { kind: 'library', id: literal as string };
  }
}

/** The type a stored value will have, for checking without evaluating it. */
export function typeOfTarget(target: ValueTarget): ExprType {
  switch (target.type) {
    case 'number':
      return { kind: 'scalar', dim: targetQuantity(target).dim };
    case 'integer':
      return { kind: 'scalar', dim: RATIO };
    case 'vector':
      return { kind: 'vector', dim: targetQuantity(target).dim };
    case 'boolean':
    case 'placement':
    case 'library':
      return { kind: target.type };
    case 'text':
    case 'choice':
    case 'date':
      return { kind: 'text' };
    default:
      throw new ExprError('unknown', `unknown value type ${String(target.type)}`);
  }
}
