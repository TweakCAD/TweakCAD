import { RESERVED_WORDS, UNIT_NAMES } from '@tweakcad/format';
import { CommandError } from './errors';

/** What each grammar-1 unit is called, for messages. */
export const UNIT_WORDS: Readonly<Record<string, string>> = {
  mm: 'millimetres',
  cm: 'centimetres',
  m: 'metres',
  um: 'micrometres',
  in: 'inches',
  ft: 'feet',
  deg: 'degrees',
  rad: 'radians',
  g: 'grams',
  kg: 'kilograms',
  s: 'seconds',
  N: 'newtons',
  MPa: 'megapascals',
};

/** A name's pattern (6.2). */
const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

const WORDS = new Set(['true', 'false', 'pi', 'i', 'j']);

/**
 * Why `name` cannot name a parameter or a value, in words: not the name
 * pattern, or a reserved word of the expression grammar (a unit, a function,
 * a constant). Undefined when it can.
 */
export function nameProblem(name: string): string | undefined {
  if (!NAME_PATTERN.test(name)) return 'A name is letters, digits and _, not starting with a digit';
  if (!RESERVED_WORDS.has(name)) return undefined;
  const what = UNIT_NAMES.includes(name)
    ? `a unit (${UNIT_WORDS[name] ?? name})`
    : WORDS.has(name)
      ? 'a reserved word'
      : 'a function';
  return `"${name}" is ${what} in expressions, so it cannot be a name`;
}

/** Refuses a name that cannot name a parameter or a value, saying why. */
export function requireName(name: unknown): void {
  if (typeof name !== 'string') return;
  const problem = nameProblem(name);
  if (problem) throw new CommandError('invalid', problem);
}
