/**
 * Expression text typed by a user, bound to what it names (6.3, 6.4): the
 * parameters of the part (or assembly) and the document, and the named
 * values of its timeline's features up to and including the feature being
 * edited. The result
 * is a value `def` an edit command can store.
 */
import {
  ExprError,
  GRAMMAR,
  ValueEvaluator,
  ValuePause,
  checkTypes,
  compileExpression,
  isPlainObject,
  numberNode,
  parameterHolders,
  printExpression,
  printTreeOf,
  quantityOf,
  sharedNameMessage,
  textNames,
  toStored,
  type CompiledExpression,
  type ExprRef,
  type ExprType,
  type ExprValue,
  type JsonValue,
  type ValueTarget,
} from '@tweakcad/format';
import type { Doc, Json } from './rows';

/** Where an expression is evaluated. */
export interface ExpressionScope {
  /** The part, or the assembly, whose parameters and timeline are visible. */
  part: string;
  /** The feature the value belongs to: its own named values and earlier features' are visible. */
  feature: string;
  /** A value id left out of scope: the value being edited, which cannot name itself. */
  self?: string;
  /**
   * An insertion override's scope (6.4): the table parameters of every part
   * and assembly of the document are visible too, under the scope's own
   * names; a name more than one of them has is not.
   */
  everyParameter?: boolean;
}

/**
 * A bound expression: the `def` to store and its stored literal; `stored`
 * is null when the expression reads a measured value (6.3), whose result
 * only an evaluation of the geometry gives, so it is checked there.
 */
export type BoundExpression = { ok: true; def: Json; stored: JsonValue } | { ok: false; message: string };

function parametersOf(tables: unknown, out: Map<string, ExprRef>): void {
  if (!Array.isArray(tables)) return;
  for (const table of tables) {
    if (!isPlainObject(table) || !Array.isArray(table.parameters)) continue;
    for (const p of table.parameters) {
      if (isPlainObject(p) && typeof p.name === 'string' && typeof p.id === 'string')
        out.set(p.name, { parameter: { id: p.id } });
    }
  }
}

function namedValuesOf(value: unknown, self: string | undefined, out: Map<string, ExprRef>): void {
  if (Array.isArray(value)) {
    for (const item of value) namedValuesOf(item, self, out);
    return;
  }
  if (!isPlainObject(value)) return;
  if (
    typeof value.id === 'string' &&
    value.id.startsWith('val_') &&
    'def' in value &&
    typeof value.name === 'string' &&
    value.id !== self
  ) {
    out.set(value.name, { value: { id: value.id } });
  }
  for (const [key, item] of Object.entries(value)) if (key !== 'extensions') namedValuesOf(item, self, out);
}

/** The part or assembly with that id. */
function ownerOf(doc: Doc, id: string): Json | undefined {
  const rows = [
    ...(Array.isArray(doc.parts) ? doc.parts : []),
    ...(Array.isArray(doc.assemblies) ? doc.assemblies : []),
  ];
  return rows.find((p): p is Json => isPlainObject(p) && p.id === id);
}

/** The table parameters of every part and assembly but `except`, by a name only one of them has. */
function everyParameterOf(doc: Doc, except: string, out: Map<string, ExprRef>): void {
  const rows = [
    ...(Array.isArray(doc.parts) ? doc.parts : []),
    ...(Array.isArray(doc.assemblies) ? doc.assemblies : []),
  ].filter((row): row is Json => isPlainObject(row) && row.id !== except);
  const found = new Map<string, ExprRef | null>();
  for (const row of rows) {
    const own = new Map<string, ExprRef>();
    parametersOf(row.parameters, own);
    for (const [name, ref] of own) found.set(name, found.has(name) ? null : ref);
  }
  for (const [name, ref] of found) if (ref) out.set(name, ref);
}

/** Every name an expression in `scope` can use, with what it binds to; inner scopes shadow outer ones. */
export function visibleNames(doc: Doc, scope: ExpressionScope): Map<string, ExprRef> {
  const out = new Map<string, ExprRef>();
  if (scope.everyParameter) everyParameterOf(doc, scope.part, out);
  parametersOf(doc.parameters, out);
  const part = ownerOf(doc, scope.part);
  if (!part) return out;
  parametersOf(part.parameters, out);
  const timeline = Array.isArray(part.timeline) ? (part.timeline as Json[]) : [];
  const last = timeline.findIndex((f) => f.id === scope.feature);
  for (const feature of last < 0 ? [] : timeline.slice(0, last + 1)) namedValuesOf(feature, scope.self, out);
  return out;
}

/** A field's refusal as an editor shows it: led by the field's name, unless the reason already starts with it. */
export function fieldMessage(label: string, message: string): string {
  return message.startsWith(label) ? message : `${label}: ${message}`;
}

/**
 * Binds `text` in `scope` and evaluates it against `target`: the `def`
 * to store and its stored literal, or a plain message saying why not.
 */
export function bindExpression(doc: Doc, scope: ExpressionScope, text: string, target: ValueTarget): BoundExpression {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: false, message: 'Type a value' };
  const visible = visibleNames(doc, scope);
  const refs: Record<string, ExprRef> = {};
  try {
    for (const name of textNames(trimmed)) {
      const ref = visible.get(name);
      if (!ref) {
        // A name several parts or assemblies have is said to be shared, not unknown (6.4).
        const holders = scope.everyParameter ? parameterHolders(doc, name, scope.part) : [];
        const message =
          holders.length > 1 ? sharedNameMessage(name, holders) : `${name} is not a parameter or named value here`;
        return { ok: false, message };
      }
      refs[name] = ref;
    }
    compileExpression({ text: trimmed, grammar: GRAMMAR, refs });
  } catch (e) {
    if (!(e instanceof ExprError)) throw e;
    return { ok: false, message: e.detail };
  }
  const evaluator = new ValueEvaluator(doc);
  const written = withOperandUnits(trimmed, refs, evaluator, target);
  if (!written.ok) return written;
  const def: Json = { expr: { text: written.text, grammar: GRAMMAR, refs } };
  try {
    const result = evaluator.evaluateDefinition(def, 'the value', target);
    return { ok: true, def, stored: toStored(result, target) };
  } catch (e) {
    if (e instanceof ValuePause && isPlainObject(evaluator.definition(e.valueId)?.measure))
      return { ok: true, def, stored: null };
    if (e instanceof ValuePause || e instanceof ExprError) return { ok: false, message: e.detail };
    throw e;
  }
}

/** The first name `prefix` + n (n from 1) that no parameter or value of the part or the document uses, nor any of `also`. */
export function freeValueName(doc: Doc, part: string, prefix: string, also: Iterable<string> = []): string {
  const taken = new Set<string>(also);
  const parameters = new Map<string, ExprRef>();
  parametersOf(doc.parameters, parameters);
  const row = ownerOf(doc, part);
  if (row) {
    parametersOf(row.parameters, parameters);
    const values = new Map<string, ExprRef>();
    namedValuesOf(row, undefined, values);
    for (const name of values.keys()) taken.add(name);
  }
  for (const name of parameters.keys()) taken.add(name);
  for (let n = 1; ; n++) if (!taken.has(`${prefix}${n}`)) return `${prefix}${n}`;
}

/**
 * Text a user typed into a field with a unit beside it: a bare number is in
 * that unit (as the field says), anything else is taken as written.
 */
export function withDefaultUnit(text: string, unit: string): string {
  const t = text.trim();
  return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t) ? `${t} ${unit}` : t;
}

type Node = CompiledExpression['ast'];

/** The unit a bare number beside a quantity takes, written for the user: length and angle. */
const OPERAND_UNITS: Readonly<Record<string, string>> = { length: 'mm', angle: 'deg' };

/** The unit a refusal suggests for a bare number beside any other quantity. */
const SUGGESTED_UNITS: Readonly<Record<string, string>> = {
  ...OPERAND_UNITS,
  area: '[mm^2]',
  volume: '[mm^3]',
  mass: 'g',
  time: 's',
  force: 'N',
  pressure: 'MPa',
};

/** Functions whose arguments are all of one quantity (appendix B). */
const ONE_QUANTITY_CALLS = new Set(['min', 'max', 'atan2', 'vector']);

function childrenOf(node: Node): readonly Node[] {
  switch (node.kind) {
    case 'call':
      return node.args;
    case 'member':
      return [node.object];
    case 'unary':
      return [node.operand];
    case 'binary':
    case 'logical':
      return [node.left, node.right];
    case 'conditional':
      return [node.test, node.then, node.otherwise];
    default:
      return [];
  }
}

/** The operands of `node` the grammar needs of one quantity: of `+ - %`, a comparison, `?:`'s branches, min, max, atan2, vector. */
function sameQuantityOperands(node: Node): readonly Node[] {
  if (node.kind === 'binary')
    return node.op === '*' || node.op === '/' || node.op === '^' ? [] : [node.left, node.right];
  if (node.kind === 'conditional') return [node.then, node.otherwise];
  if (node.kind === 'call' && ONE_QUANTITY_CALLS.has(node.name)) return node.args;
  return [];
}

/** A number written without a unit, alone or negated: the number node. */
function bareNumber(node: Node): (Node & { kind: 'number' }) | undefined {
  if (node.kind === 'number') return node.unit === undefined ? node : undefined;
  if (node.kind === 'unary' && node.op === '-') return bareNumber(node.operand);
  return undefined;
}

/**
 * The bare numbers that carry a unit for an operand with none: the number
 * itself, or for an expression with no unit (`4*1.155`), its leading numbers
 * as a whole expression takes the field's unit (`leadingNumbers`).
 * Undefined for an operand with a unit, or with no bare number to carry one.
 */
function unitlessNumbers(node: Node, isRatio: (node: Node) => boolean): Node[] | undefined {
  const number = bareNumber(node);
  if (number) return [number];
  if (!isRatio(node)) return undefined;
  const leading = leadingNumbers(node, isRatio);
  return leading && leading.length > 0 ? leading : undefined;
}

/**
 * The first operand with no unit, innermost first, that sits beside a scalar
 * quantity among operands of one quantity: the bare numbers to give the unit
 * `units` gives that quantity.
 */
function bareBeside(
  node: Node,
  typeOf: (node: Node) => ExprType | undefined,
  isRatio: (node: Node) => boolean,
  units: Readonly<Record<string, string>>,
): { numbers: Node[]; unit: string } | undefined {
  for (const child of childrenOf(node)) {
    const found = bareBeside(child, typeOf, isRatio, units);
    if (found) return found;
  }
  const operands = sameQuantityOperands(node);
  const numbers = operands.map((o) => unitlessNumbers(o, isRatio)).find((n) => n !== undefined);
  if (!numbers) return undefined;
  for (const operand of operands) {
    const type = typeOf(operand);
    const quantity = type?.kind === 'scalar' ? quantityOf(type.dim)?.name : undefined;
    const unit = quantity === undefined ? undefined : units[quantity];
    if (unit) return { numbers, unit };
  }
  return undefined;
}

/** The type of what a reference names, from its value now; undefined when that takes evaluating geometry. */
function refType(evaluator: ValueEvaluator, ref: ExprRef): ExprType | undefined {
  const target = ref as Record<string, { id?: unknown } | undefined>;
  let value: ExprValue;
  try {
    if (typeof target.parameter?.id === 'string') value = evaluator.parameter(target.parameter.id);
    else if (typeof target.value?.id === 'string') value = evaluator.value(target.value.id);
    else return undefined;
  } catch {
    return undefined;
  }
  return value.kind === 'scalar' || value.kind === 'vector'
    ? { kind: value.kind, dim: value.dim }
    : { kind: value.kind };
}

/** The unit a field of each quantity reads a whole expression with no unit in. */
const FIELD_UNITS: Readonly<Record<string, string>> = { length: 'mm', angle: 'deg', lead: '[mm/deg]' };

/**
 * The bare numbers of `node`, a number with no unit, that carry `unit` for
 * the whole of it: its leading number, through each term of a sum or `%`,
 * each branch of `?:` and each argument of min and max. Undefined where some
 * part has no such number.
 */
function leadingNumbers(node: Node, isRatio: (node: Node) => boolean): Node[] | undefined {
  const number = bareNumber(node);
  if (number) return [number];
  const all = (nodes: readonly Node[]) => {
    const found = nodes.map((n) => leadingNumbers(n, isRatio));
    return found.every((f) => f !== undefined) ? found.flat() : undefined;
  };
  const ifRatio = (n: Node) => (isRatio(n) ? leadingNumbers(n, isRatio) : undefined);
  switch (node.kind) {
    case 'unary':
      return node.op === '-' ? leadingNumbers(node.operand, isRatio) : undefined;
    case 'binary':
      if (node.op === '+' || node.op === '-' || node.op === '%') return all([node.left, node.right]);
      if (node.op === '/') return ifRatio(node.left);
      if (node.op === '*') return ifRatio(node.left) ?? ifRatio(node.right);
      return undefined;
    case 'conditional':
      return all([node.then, node.otherwise]);
    case 'call':
      return node.name === 'min' || node.name === 'max' ? all(node.args) : undefined;
    default:
      return undefined;
  }
}

/** `compiled`, read from `text`, printed with `unit` after each of `numbers`. */
function printedWithUnits(compiled: CompiledExpression, text: string, numbers: readonly Node[], unit: string): string {
  const given = new Set(numbers);
  return printExpression(
    printTreeOf(compiled.ast, text, (n) =>
      given.has(n) && n.kind === 'number' ? numberNode(text.slice(n.start, n.end).trim(), unit) : undefined,
    ),
  );
}

/**
 * `text` written explicit in its units, normalised on its expression tree
 * and printed from it when anything changed:
 *
 * - the unit goes after each bare number the grammar would refuse beside a
 *   length or an angle (`width - 0.2` becomes `width - 0.2 mm`): one operand
 *   of `+ - %`, a comparison, `?:`'s branches, min, max, atan2 or vector. An
 *   operand with no unit made with bare numbers takes it as a whole
 *   expression does, after its leading number (`4*1.155 + 2*cl` becomes
 *   `4 mm * 1.155 + 2 * cl`). A bare number in `* / ^` stays a ratio. Where a
 *   bare number sits beside another quantity, a refusal names the unit to
 *   write;
 * - with `target` a length, angle or lead, a whole expression whose result
 *   has no unit takes the field's unit, as a bare number does: after its
 *   leading number (`16.2/sqrt(3)` becomes `16.2 mm / sqrt(3)`), else as a
 *   factor of one of the unit (`teeth / 2 * 1 mm`).
 *
 * `refs` binds every name in `text`; text that does not compile, or whose
 * type the evaluator cannot tell, is returned as it is.
 */
export function withOperandUnits(
  text: string,
  refs: Record<string, ExprRef>,
  evaluator: ValueEvaluator,
  target?: ValueTarget,
): { ok: true; text: string } | { ok: false; message: string } {
  const environment = { typeOf: (_name: string, ref: ExprRef) => refType(evaluator, ref) };
  let written = text;
  // Each pass gives one bare number its unit, so the passes end when no bare number is left to fix.
  for (;;) {
    let compiled: CompiledExpression;
    try {
      compiled = compileExpression({ text: written, grammar: GRAMMAR, refs });
    } catch (e) {
      if (e instanceof ExprError) return { ok: true, text: written };
      throw e;
    }
    const bound = compiled.refs;
    const typeOf = (node: Node): ExprType | undefined => {
      try {
        return checkTypes({ ast: node, refs: bound }, environment);
      } catch {
        return undefined;
      }
    };
    const isRatio = (node: Node) => {
      const type = typeOf(node);
      return type?.kind === 'scalar' && quantityOf(type.dim)?.name === 'ratio';
    };
    let whole: ExprType;
    try {
      whole = checkTypes(compiled, environment);
    } catch (e) {
      if (!(e instanceof ExprError)) throw e;
      if (e.kind !== 'type') return { ok: true, text: written };
      const fix = bareBeside(compiled.ast, typeOf, isRatio, OPERAND_UNITS);
      if (fix) {
        written = printedWithUnits(compiled, written, fix.numbers, fix.unit);
        continue;
      }
      const hint = bareBeside(compiled.ast, typeOf, isRatio, SUGGESTED_UNITS);
      const first = hint?.numbers[0];
      if (!hint || !first) return { ok: true, text: written };
      const number = written.slice(first.start, first.end);
      return { ok: false, message: `${number} has no unit: use ${number} ${hint.unit}?` };
    }
    const unit = target?.type === 'number' && target.quantity !== undefined ? FIELD_UNITS[target.quantity] : undefined;
    if (unit === undefined || whole.kind !== 'scalar' || quantityOf(whole.dim)?.name !== 'ratio')
      return { ok: true, text: written };
    const leading = leadingNumbers(compiled.ast, isRatio);
    if (leading && leading.length > 0) return { ok: true, text: printedWithUnits(compiled, written, leading, unit) };
    const tree = printTreeOf(compiled.ast, written);
    return {
      ok: true,
      text: printExpression({ kind: 'binary', op: '*', left: tree, right: numberNode('1', unit) }),
    };
  }
}
