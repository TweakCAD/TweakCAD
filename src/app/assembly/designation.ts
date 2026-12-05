/**
 * The designation (16.4) of a component as one insertion builds it: the
 * component's root part's template filled with its public parameters'
 * values under the insertion's overrides, evaluated in the host (6.4). The
 * worker gives the same text for a build (`DefinitionDisplay.designation`);
 * this reads it from the documents alone, for names and labels.
 */
import { ValueEvaluator, designationOf, isPlainObject, type ExprValue } from '@tweakcad/format';
import type { Doc, Json } from '@tweakcad/editor';

const hosts = new WeakMap<Doc, ValueEvaluator>();
const known = new WeakMap<Doc, WeakMap<Doc, Map<string, string | null>>>();

function hostValues(host: Doc): ValueEvaluator {
  let v = hosts.get(host);
  if (!v) {
    v = new ValueEvaluator(host);
    hosts.set(host, v);
  }
  return v;
}

function compute(host: Doc, component: Doc, overrides: readonly Json[]): string | null {
  const root = component.root as Json | undefined;
  const partId = isPlainObject(root?.part) ? String(root.part.id) : null;
  const part = ((component.parts as Json[] | undefined) ?? []).find((p) => p.id === partId);
  if (!part) return null;
  const params = new Map<string, Json>();
  for (const table of (part.parameters as Json[] | undefined) ?? [])
    for (const p of (table.parameters as Json[] | undefined) ?? []) if (p.public === true) params.set(String(p.id), p);
  try {
    const insertion = new Map<string, ExprValue>();
    for (const o of overrides) {
      const value = o.value as Json | undefined;
      const target = (value?.target as Json | undefined)?.parameter as Json | undefined;
      const p = target ? params.get(String(target.id)) : undefined;
      if (!p || !isPlainObject(value?.def)) continue;
      const type = {
        type: p.type,
        ...(p.quantity !== undefined ? { quantity: p.quantity } : {}),
        ...(Array.isArray(p.options) ? { options: p.options } : {}),
      };
      insertion.set(
        String(p.id),
        hostValues(host).evaluateDefinition(value.def as Json, String(p.name), type as never),
      );
    }
    return designationOf(part, new ValueEvaluator(component, insertion));
  } catch {
    // A label never stops what shows it: an override or template that does not evaluate gives none.
    return null;
  }
}

/** `component`'s designation as inserted into `host` with `overrides`; null when it has none or it does not evaluate. */
export function componentDesignation(host: Doc, component: Doc, overrides: readonly Json[]): string | null {
  let byComponent = known.get(host);
  if (!byComponent) {
    byComponent = new WeakMap();
    known.set(host, byComponent);
  }
  let byKey = byComponent.get(component);
  if (!byKey) {
    byKey = new Map();
    byComponent.set(component, byKey);
  }
  const key = JSON.stringify(overrides);
  const hit = byKey.get(key);
  if (hit !== undefined) return hit;
  const found = compute(host, component, overrides);
  byKey.set(key, found);
  return found;
}
