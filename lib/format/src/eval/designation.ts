/**
 * A part's designation (16.4): its text property `designation`, a template
 * whose `{name}` placeholders name the part's public parameters. Filled with
 * the values a build of the part has, it says which variant an insertion is
 * ("M3 × 12 hex bolt — ISO 4017").
 */
import { isPlainObject } from '../collections';
import type { ExprValue } from '../expr';
import { ValuePause, type ValueEvaluator } from './values';

type Json = Record<string, unknown>;

const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** A value as a designation shows it: a number in its base unit (mm, deg) without the unit, a text as it is. */
export function designationText(value: ExprValue): string | null {
  if (value.kind === 'text') return value.value;
  if (value.kind === 'scalar') return String(Number(value.value.toFixed(3)));
  if (value.kind === 'boolean') return value.value ? 'yes' : 'no';
  return null;
}

/** Fills `template`'s placeholders through `read`; null when one has no text. */
export function fillDesignation(template: string, read: (name: string) => string | null): string | null {
  let missing = false;
  const filled = template.replace(PLACEHOLDER, (_, name: string) => {
    const text = read(name);
    if (text === null) missing = true;
    return text ?? '';
  });
  return missing ? null : filled.trim();
}

/** The part's public parameters by name. */
function publicParameters(part: Json): Map<string, Json> {
  const out = new Map<string, Json>();
  for (const table of Array.isArray(part.parameters) ? (part.parameters as Json[]) : []) {
    for (const p of Array.isArray(table.parameters) ? (table.parameters as Json[]) : []) {
      if (p.public === true && typeof p.name === 'string' && typeof p.id === 'string') out.set(p.name, p);
    }
  }
  return out;
}

/** The template a part's `designation` property holds, or null. */
export function designationTemplate(part: Json, values: ValueEvaluator): string | null {
  const property = isPlainObject(part.properties) ? (part.properties as Json).designation : undefined;
  if (!isPlainObject(property) || property.type !== 'text' || !isPlainObject(property.value)) return null;
  const def = (property.value as Json).def;
  if (!isPlainObject(def)) return null;
  try {
    const v = values.evaluateDefinition(def as Json, 'designation', { type: 'text' });
    return v.kind === 'text' ? v.value : null;
  } catch (e) {
    if (e instanceof ValuePause) return null;
    throw e;
  }
}

/**
 * `part`'s designation under `values` (the evaluator of a build of its
 * document, insertion overrides included); null when it has none, or a
 * placeholder names no public parameter or has no value.
 */
export function designationOf(part: Json, values: ValueEvaluator): string | null {
  const template = designationTemplate(part, values);
  if (template === null) return null;
  const params = publicParameters(part);
  return fillDesignation(template, (name) => {
    const p = params.get(name);
    if (!p) return null;
    try {
      return designationText(values.parameter(p.id as string));
    } catch (e) {
      if (e instanceof ValuePause) return null;
      throw e;
    }
  });
}
