/**
 * A component's public parameters as one insertion sets them (insertion
 * overrides, 6.4): the fields Edit Component and the Derive panel show,
 * read from an insertion's overrides, written back as overrides, and what
 * each value then comes to.
 */
import { ValueEvaluator, ValuePause, toStored, type ExprValue } from '@tweakcad/format';
import { bindExpression, type Doc, type ExpressionScope, type Json } from '@tweakcad/editor';
import { kindTarget, storedText } from '../parameters';
import { exprText } from '../modeling/feature';
import {
  componentConfigurations,
  overridesFrom,
  publicParameters,
  rowOverrides,
  type ComponentConfiguration,
  type PublicParameter,
} from './library';

/** A component's public parameters as one insertion sets them (Edit Component, the Derive panel). */
export interface ParameterFields {
  /** Public parameters other than configuration inputs. */
  params: PublicParameter[];
  configurations: ComponentConfiguration[];
  /**
   * Field text by parameter id: the override's, or empty where this
   * insertion sets nothing and the component's own value (under the chosen
   * configuration rows) applies.
   */
  values: Record<string, string>;
  /** The row chosen by configuration input id; null keeps the component's own. */
  rows: Record<string, string | null>;
}

/** The text a value override of parameter `id` writes, if the list has one. */
function overrideText(overrides: readonly Json[], id: string): string | undefined {
  for (const o of overrides) {
    const v = o.value as Json | undefined;
    if ((((v?.target as Json | undefined)?.parameter as Json | undefined)?.id as unknown) !== id) continue;
    const text = ((v?.def as Json | undefined)?.expr as Json | undefined)?.text;
    if (typeof text === 'string') return text;
  }
  return undefined;
}

const unquoted = (text: string): string => /^\s*"(.*)"\s*$/.exec(text)?.[1] ?? text;

/** `component`'s public parameters as the insertion `overrides` set them. */
export function parameterFields(component: Doc, overrides: readonly Json[]): ParameterFields {
  const pub = publicParameters(component);
  const configurations = componentConfigurations(component, pub);
  const inputs = new Set(configurations.map((c) => c.input.id));
  const params = pub.filter((p) => !inputs.has(p.id));
  const values: Record<string, string> = {};
  for (const p of params) values[p.id] = overrideText(overrides, p.id) ?? '';
  const rows: Record<string, string | null> = {};
  for (const c of configurations) {
    const text = overrideText(overrides, c.input.id);
    rows[c.input.id] = text === undefined ? null : unquoted(text);
  }
  return { params, configurations, values, rows };
}

/** The insertion overrides fields make: changed public values, then each chosen configuration row. */
export function editOverrides(fields: ParameterFields): Json[] {
  return [...overridesFrom(fields.params, fields.values), ...rowOverrides(fields.configurations, fields.rows)];
}

/** True when a parameter's field overrides the component's own value. */
export function isOverridden(fields: Pick<ParameterFields, 'values'>, p: PublicParameter): boolean {
  return overridesFrom([p], fields.values).length > 0;
}

/** Fields as a reset leaves them: nothing set for the insertion, every value the component's own. */
export function defaults(fields: ParameterFields): Pick<ParameterFields, 'values' | 'rows'> {
  return {
    values: Object.fromEntries(fields.params.map((p) => [p.id, ''])),
    rows: Object.fromEntries(fields.configurations.map((c) => [c.input.id, null])),
  };
}

export type Resolved = { ok: true; text: string } | { ok: false; message: string };

/**
 * The first override whose text does not bind in the host, read in `scope`
 * as the overrides are written (every part's and assembly's parameters
 * seen, as `resolvedFields` sees them), led by its parameter's name and with the
 * cause in words ("width: zz is not a parameter or named value here"); null
 * when every one binds.
 */
export function overrideProblem(doc: Doc, edit: ParameterFields, scope: ExpressionScope): string | null {
  const pub = [...edit.params, ...edit.configurations.map((c) => c.input)];
  for (const o of editOverrides(edit)) {
    const value = o.value as Json;
    const id = String(((value.target as Json).parameter as Json).id);
    const p = pub.find((x) => x.id === id);
    if (!p) continue;
    const bound = bindExpression(
      doc,
      { ...scope, everyParameter: true },
      exprText(value),
      kindTarget(p.kind, p.options) as never,
    );
    if (!bound.ok) return `${p.name}: ${bound.message.replace(/ at offset \d+$/, '')}`;
  }
  return null;
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * What each public parameter of `component`, inserted into `doc`, comes to
 * with the fields' overrides; names in them are the host's, read in `scope`
 * (the assembly, or the part up to the derive), as the overrides are written.
 */
export function resolvedFields(
  doc: Doc,
  component: Doc,
  edit: ParameterFields,
  scope: ExpressionScope,
): Record<string, Resolved> {
  const pub = [...edit.params, ...edit.configurations.map((c) => c.input)];
  const out: Record<string, Resolved> = {};
  const host = new ValueEvaluator(doc);
  const insertion = new Map<string, ExprValue>();
  for (const o of editOverrides(edit)) {
    const value = o.value as Json;
    const id = String(((value.target as Json).parameter as Json).id);
    const p = pub.find((x) => x.id === id);
    if (!p) continue;
    const target = kindTarget(p.kind, p.options) as never;
    // Names are the host's, bound as the written override binds them; one the host does not have is said in words.
    const bound = bindExpression(doc, { ...scope, everyParameter: true }, exprText(value), target);
    if (!bound.ok) {
      out[id] = { ok: false, message: bound.message };
      continue;
    }
    try {
      insertion.set(id, host.evaluateDefinition(bound.def as Json, p.name, target));
    } catch (e) {
      out[id] = { ok: false, message: e instanceof ValuePause ? e.message : messageOf(e) };
    }
  }
  let inner: ValueEvaluator;
  try {
    inner = new ValueEvaluator(component, insertion);
  } catch (e) {
    for (const p of edit.params) out[p.id] ??= { ok: false, message: messageOf(e) };
    return out;
  }
  for (const p of edit.params) {
    if (out[p.id]) continue;
    try {
      out[p.id] = {
        ok: true,
        text: storedText(p.kind, toStored(inner.parameter(p.id), kindTarget(p.kind, p.options) as never)),
      };
    } catch (e) {
      out[p.id] = { ok: false, message: messageOf(e) };
    }
  }
  return out;
}
