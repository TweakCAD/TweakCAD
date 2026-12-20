/**
 * Model parameters, as the parameters dialog lists them: the numbers a part's
 * features are built from (a sketch's dimensions, an extrude's distance, a
 * fillet's radius), grouped by feature in timeline order, each with its name
 * where it has one, its expression and what it comes to. Editing one rewrites
 * that value's expression, as editing the feature would.
 *
 * Only numbers are listed: flags, choices, texts and vectors are a
 * feature's settings, edited in its panel. A placement the panels write as
 * fields (a construction's offset, a move, a primitive's position) lists
 * those fields as numbers: an attached frame's offset always, its other
 * fields and a placement's when set. A sketch lists its dimensions only,
 * not the positions of its geometry.
 */
import { ValueEvaluator, isPlainObject, quantityOf, toStored, type ExprValue } from '@tweakcad/format';
import {
  bindExpression,
  idIndex,
  withDefaultUnit,
  type CommandResult,
  type Doc,
  type Editor,
  type Json,
} from '@tweakcad/editor';
import { featureDisplayName, partOf } from './features';
import { placementText, readPlacement } from './modeling/bodyFeatures';

/** A field of a placement as the panels write it: the move along x, y and z, and the turn's angle. */
export type PlacementField = 'x' | 'y' | 'z' | 'angle';

export interface ModelParameter {
  /** The value object's id. */
  id: string;
  feature: string;
  /** The value's own name ("d1"), or null for an unnamed value. */
  name: string | null;
  /** What the value is in its feature ("Distance", "Radius"). */
  label: string;
  /** Its expression text. */
  text: string;
  /** What it comes to now, with its unit; '—' when it comes to nothing. */
  value: string;
  /** Its quantity (`length`, `angle`, `ratio`), which an edit keeps. */
  quantity: string;
  /** For a field of a placement value: which; an edit rewrites that field of the placement's text. */
  field?: PlacementField;
}

export interface ModelParameterGroup {
  feature: string;
  name: string;
  parameters: ModelParameter[];
}

const UNITS: Record<string, string> = { length: 'mm', angle: 'deg' };

/** Keys that wrap a value without saying what it is. */
const BARE = new Set(['d', 'v', 'value', 'at']);

/** A readable label for a value at `path` in a feature's inputs: its innermost telling key ("Distance", "Taper"). */
export function valueLabel(path: readonly string[]): string {
  if (path[0] === 'constraints') return 'Dimension';
  const keys = path.filter((k) => !/^\d+$/.test(k));
  const key = [...keys].reverse().find((k) => !BARE.has(k)) ?? keys[keys.length - 1] ?? 'Value';
  const words = key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  const side = path.indexOf('sides');
  const second = side >= 0 && path[side + 1] === '1' ? ' (side 2)' : '';
  return words.charAt(0).toUpperCase() + words.slice(1) + second;
}

/** The value objects in `inputs`, with their paths. */
function valuesIn(inputs: unknown, path: string[], out: { value: Json; path: string[] }[]): void {
  if (Array.isArray(inputs)) {
    inputs.forEach((item, i) => valuesIn(item, [...path, String(i)], out));
    return;
  }
  if (!isPlainObject(inputs)) return;
  if (typeof inputs.id === 'string' && inputs.id.startsWith('val_') && 'def' in inputs) {
    out.push({ value: inputs, path });
    return;
  }
  for (const [key, item] of Object.entries(inputs)) if (key !== 'extensions') valuesIn(item, [...path, key], out);
}

/** A scalar result as text in its quantity's stored unit. */
function scalarText(result: ExprValue & { kind: 'scalar' }, quantity: string): string {
  const stored = toStored(result, { type: 'number', quantity });
  if (typeof stored !== 'number') return '—';
  const unit = UNITS[quantity];
  return `${Number(stored.toFixed(6))}${unit ? ` ${unit}` : ''}`;
}

const FIELDS: readonly PlacementField[] = ['z', 'x', 'y', 'angle'];

/** Field labels of an attached frame's offset, as the construction panel shows them, and of any other placement. */
const OFFSET_LABELS: Record<PlacementField, string> = { z: 'Offset', x: 'Shift X', y: 'Shift Y', angle: 'Angle' };
const PLACEMENT_LABELS: Record<PlacementField, string> = { x: 'X', y: 'Y', z: 'Z', angle: 'Angle' };

/** A field text that reads as zero: a plain 0, with or without its unit. */
const ZERO = /^\s*[+-]?(0+\.?0*|\.0+)\s*(mm|deg)?\s*$/;

const fieldUnit = (field: PlacementField): string => (field === 'angle' ? 'deg' : 'mm');

/** The fields of a placement value whose text the panels' fields can show, as model parameters. */
function placementFields(doc: Doc, part: string, feature: string, value: Json, path: string[]): ModelParameter[] {
  const fields = readPlacement(String(((value.def as Json).expr as Json).text));
  if (!fields) return [];
  const offset = path.length >= 2 && path[path.length - 2] === 'attach' && path[path.length - 1] === 'offset';
  const out: ModelParameter[] = [];
  for (const field of FIELDS) {
    const unit = fieldUnit(field);
    const text = withDefaultUnit(fields[field], unit);
    if (ZERO.test(text) && !(offset && field === 'z')) continue;
    const quantity = field === 'angle' ? 'angle' : 'length';
    const bound = bindExpression(doc, { part, feature, self: String(value.id) }, text, { type: 'number', quantity });
    if (!bound.ok || typeof bound.stored !== 'number') continue;
    out.push({
      id: String(value.id),
      feature,
      name: null,
      label: (offset ? OFFSET_LABELS : PLACEMENT_LABELS)[field],
      text,
      value: `${Number(bound.stored.toFixed(6))} ${unit}`,
      quantity,
      field,
    });
  }
  return out;
}

/**
 * Whether a feature's value at `path` is one its inputs as written do not
 * use, so it is not listed: a tapped hole's `diameter`, kept for when the
 * thread is taken off but not built from (its size comes from the thread).
 */
function unused(feature: Json, path: readonly string[]): boolean {
  const inputs = feature.inputs as Json | undefined;
  return (
    feature.type === 'core.hole' && path[0] === 'diameter' && isPlainObject(inputs?.thread) && 'thread' in inputs.thread
  );
}

/** The model parameters of `part`, by feature in timeline order; features with none are left out. */
export function modelParametersOf(doc: Doc, part: string): ModelParameterGroup[] {
  let evaluator: ValueEvaluator | null;
  try {
    evaluator = new ValueEvaluator(doc);
  } catch {
    evaluator = null;
  }
  const groups: ModelParameterGroup[] = [];
  const visit = (features: unknown): void => {
    if (!Array.isArray(features)) return;
    for (const f of features as Json[]) {
      const found: { value: Json; path: string[] }[] = [];
      if (f.type === 'core.sketch') valuesIn((f.inputs as Json | undefined)?.constraints, ['constraints'], found);
      else valuesIn(f.inputs, [], found);
      const parameters: ModelParameter[] = [];
      for (const { value, path } of found.filter((v) => !unused(f, v.path))) {
        const def = value.def as Json;
        if (!isPlainObject(def.expr)) continue;
        if (/^\s*placement\(/.test(String(def.expr.text))) {
          parameters.push(...placementFields(doc, part, String(f.id), value, path));
          continue;
        }
        let result: ExprValue;
        try {
          if (!evaluator) continue;
          result = evaluator.value(String(value.id));
        } catch {
          continue;
        }
        if (result.kind !== 'scalar') continue;
        const quantity = quantityOf(result.dim)?.name ?? 'ratio';
        parameters.push({
          id: String(value.id),
          feature: String(f.id),
          name: typeof value.name === 'string' && value.name !== '' ? value.name : null,
          label: valueLabel(path),
          text: String((def.expr as Json).text),
          value: scalarText(result, quantity),
          quantity,
        });
      }
      if (parameters.length > 0) groups.push({ feature: String(f.id), name: featureDisplayName(f, doc), parameters });
      visit(f.children);
    }
  };
  visit(partOf(doc, part)?.timeline);
  return groups;
}

/** The placement text of value `id` with `field` set to `text`; null when the value is no longer a placement of fields. */
function withField(doc: Doc, id: string, field: PlacementField, text: string): string | null {
  let value: unknown = doc;
  for (const key of idIndex(doc).get(id) ?? [])
    value = isPlainObject(value) || Array.isArray(value) ? (value as Json)[key] : undefined;
  const def = isPlainObject(value) ? value.def : undefined;
  const expr = isPlainObject(def) && isPlainObject(def.expr) ? def.expr : null;
  const fields = expr ? readPlacement(String(expr.text)) : null;
  return fields ? placementText({ ...fields, [field]: text }) : null;
}

/** Sets a model parameter's expression; a bare number takes the value's unit. */
export function setModelParameter(editor: Editor, part: string, p: ModelParameter, text: string): CommandResult {
  const unit = UNITS[p.quantity];
  const scope = { part, feature: p.feature, self: p.id };
  if (p.field) {
    // The field is checked alone first, so an error names the field, not the placement.
    const field = bindExpression(editor.document, scope, withDefaultUnit(text, fieldUnit(p.field)), {
      type: 'number',
      quantity: p.quantity,
    });
    if (!field.ok) return { ok: false, error: { code: 'invalid', message: field.message } };
    // Written into the placement as the field reads it: with no unit, a whole angle is in degrees.
    const placement = withField(editor.document, p.id, p.field, String((field.def.expr as Json).text));
    if (placement === null) return { ok: false, error: { code: 'not-found', message: `${p.label} has changed` } };
    const bound = bindExpression(editor.document, scope, placement, { type: 'placement' });
    if (!bound.ok) return { ok: false, error: { code: 'invalid', message: bound.message } };
    return editor.dispatch({ type: 'setValueDef', value: p.id, def: bound.def });
  }
  const bound = bindExpression(editor.document, scope, unit ? withDefaultUnit(text, unit) : text, {
    type: 'number',
    quantity: p.quantity,
  });
  if (!bound.ok) return { ok: false, error: { code: 'invalid', message: bound.message } };
  return editor.dispatch({ type: 'setValueDef', value: p.id, def: bound.def });
}
