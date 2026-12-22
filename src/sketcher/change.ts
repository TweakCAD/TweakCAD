/**
 * One sketch edit as the session builds it before solving: the rows it adds,
 * removes and updates, and which of its constraints it may drop. A tool fills
 * a `Draft`; the session solves the result and turns it into one
 * `editSketch` command.
 */
import { isPlainObject } from '@tweakcad/format';
import type { EditorCommand } from '@tweakcad/editor';
import type { Snap } from './snap';
import {
  namedIds,
  pointOperand,
  curveOperand,
  curveRef,
  standardOperand,
  table,
  type Json,
  type P2,
  type RowMaker,
} from './rows';

export interface RowUpdate {
  id: string;
  set?: Json;
  unset?: string[];
}

export interface Change {
  /** The undo label. */
  label: string;
  add?: { points?: Json[]; curves?: Json[]; constraints?: Json[]; text?: Json[] };
  /** Commands run first, in the same undo step: a library entry the new text's font needs. */
  before?: EditorCommand[];
  /** Name-table entries the new rows' references use. */
  names?: Json;
  /** Points made one (8.1): every row naming `from` names `into`, and `from` goes. Merges come first. */
  merge?: { from: string; into: string }[];
  remove?: string[];
  /** Curves moved to `retired` (8): `split` for one that trimming replaced by pieces made from it. */
  retire?: { id: string; fate: 'split' | 'deleted' }[];
  update?: RowUpdate[];
  /** New definitions of values the document has, by value id, for the solve. */
  overrides?: ReadonlyMap<string, Json>;
  /**
   * Constraints the edit may leave out when they over-constrain the sketch:
   * the ones snapping and inference wrote. Every other new constraint that
   * over-constrains refuses the edit.
   */
  optional?: ReadonlySet<string>;
  /**
   * New constraints of two equations that may be written as the row of their
   * first one alone, where the solve repeats the second: a copy line's offset
   * as its parallel, where the curves it joins already hold its distance. The
   * row written so is optional.
   */
  weaker?: ReadonlyMap<string, Json>;
}

/** The inputs after `change`, as `editSketch` leaves them, for solving and drawing. */
export function applyLocally(given: Json, change: Change): Json {
  const inputs =
    change.merge && change.merge.length > 0 ? merged(given, new Map(change.merge.map((m) => [m.from, m.into]))) : given;
  const retiring = new Map((change.retire ?? []).map((r) => [r.id, r.fate]));
  const removed = new Set([...(change.remove ?? []), ...retiring.keys()]);
  const geometry = new Set(
    [...(change.remove ?? [])].filter(
      (id) => table(inputs, 'points').some((p) => p.id === id) || table(inputs, 'curves').some((c) => c.id === id),
    ),
  );
  const keep = (row: Json) => !removed.has(row.id as string);
  const constraints = table(inputs, 'constraints').filter(
    (c) => keep(c) && ![...namedIds(c)].some((id) => geometry.has(id)),
  );
  const updates = new Map<string, RowUpdate[]>();
  for (const u of change.update ?? []) updates.set(u.id, [...(updates.get(u.id) ?? []), u]);
  const edit = (row: Json): Json => {
    const list = updates.get(row.id as string);
    if (!list) return row;
    const next: Json = { ...row };
    for (const u of list) {
      Object.assign(next, u.set ?? {});
      for (const key of u.unset ?? []) Reflect.deleteProperty(next, key);
    }
    return next;
  };
  const retired = [...table(inputs, 'retired')];
  for (const c of table(inputs, 'curves')) {
    const fate = retiring.get(c.id as string);
    if (!fate) continue;
    const { id, ...was } = c;
    retired.push({ id, was: { curve: was }, fate: { [fate]: {} } });
  }
  return {
    ...inputs,
    retired,
    points: [...table(inputs, 'points').filter(keep), ...(change.add?.points ?? [])].map(edit),
    curves: [...table(inputs, 'curves').filter(keep), ...(change.add?.curves ?? [])].map(edit),
    constraints: [...constraints, ...(change.add?.constraints ?? [])].map(edit),
    text: [...table(inputs, 'text').filter(keep), ...(change.add?.text ?? [])].map(edit),
  };
}

/** Every string under `value` that `ids` maps, replaced. */
function replaced(value: unknown, ids: ReadonlyMap<string, string>): unknown {
  if (typeof value === 'string') return ids.get(value) ?? value;
  if (Array.isArray(value)) return value.map((v) => replaced(v, ids));
  if (!isPlainObject(value)) return value;
  const out: Json = {};
  for (const [k, v] of Object.entries(value)) out[k] = k === 'extensions' ? v : replaced(v, ids);
  return out;
}

/** The inputs with points merged, as `editSketch` merges them. */
function merged(inputs: Json, merges: ReadonlyMap<string, string>): Json {
  const out: Json = { ...inputs, points: table(inputs, 'points').filter((p) => !merges.has(p.id as string)) };
  for (const name of ['curves', 'constraints', 'text', 'regions', 'retired'])
    out[name] = replaced(table(inputs, name), merges);
  return out;
}

/** The change without some of its new constraints; the values they hold under a name go on to the rows naming them. */
export function withoutConstraints(change: Change, drop: ReadonlySet<string>): Change {
  const given = change.add?.constraints ?? [];
  const constraints = given.filter((c) => !drop.has(c.id as string));
  handNamedValues(
    given.filter((c) => drop.has(c.id as string)),
    constraints,
  );
  return { ...change, add: { ...change.add, constraints } };
}

/**
 * The change with some of its new constraints written in their weaker form,
 * which is optional; the values they hold under a name go on to the rows
 * naming them.
 */
export function withWeaker(change: Change, ids: ReadonlySet<string>): Change {
  const weaker = change.weaker ?? new Map<string, Json>();
  const optional = new Set(change.optional ?? []);
  const given = change.add?.constraints ?? [];
  const constraints = given.map((c) => {
    const id = c.id as string;
    const row = ids.has(id) ? weaker.get(id) : undefined;
    if (!row) return c;
    optional.delete(id);
    optional.add(row.id as string);
    return row;
  });
  handNamedValues(
    given.filter((c, i) => constraints[i] !== c),
    constraints,
  );
  return { ...change, add: { ...change.add, constraints }, optional };
}

/**
 * Each value the rows `gone` hold under a name, moved to the first row of
 * `rows` that names it, in the same field where one does, so the rows naming
 * it keep it.
 */
function handNamedValues(gone: readonly Json[], rows: Json[]): void {
  for (const c of gone) {
    for (const [field, value] of Object.entries(c)) {
      if (!isPlainObject(value) || typeof value.name !== 'string') continue;
      const names = (row: Json, f: string) => namesValue(row[f], value.id as string);
      let host = rows.findIndex((row) => names(row, field));
      if (host < 0) host = rows.findIndex((row) => Object.keys(row).some((f) => names(row, f)));
      const row = rows[host];
      if (!row) continue;
      const at = names(row, field) ? field : (Object.keys(row).find((f) => names(row, f)) as string);
      rows[host] = { ...row, [at]: value };
    }
  }
}

/** Whether `value` is an expression that names the value `id`. */
function namesValue(value: unknown, id: string): boolean {
  if (!isPlainObject(value) || !isPlainObject(value.def) || !isPlainObject(value.def.expr)) return false;
  const refs = value.def.expr.refs;
  return (
    isPlainObject(refs) &&
    Object.values(refs).some((r) => isPlainObject(r) && isPlainObject(r.value) && r.value.id === id)
  );
}

/** Rows a tool adds, with the points its snaps stand for. */
export class Draft {
  readonly points: Json[] = [];
  readonly curves: Json[] = [];
  readonly constraints: Json[] = [];
  readonly optional = new Set<string>();

  constructor(readonly make: RowMaker) {}

  point(at: P2): string {
    const p = this.make.point(at[0], at[1]);
    this.points.push(p);
    return p.id as string;
  }

  constrain(kind: string, fields: Json, optional: boolean): Json {
    const c = this.make.geometric(kind, fields);
    this.constraints.push(c);
    if (optional) this.optional.add(c.id as string);
    return c;
  }

  /** The point a snap stands for, with the constraint it writes. */
  place(snap: Snap): string {
    switch (snap.kind) {
      case 'point':
        return snap.id;
      case 'origin': {
        // At the origin: horizontal and vertical against it, as the origin is no sketch point.
        const id = this.point([0, 0]);
        for (const kind of ['horizontal', 'vertical']) {
          this.constrain(kind, { of: { points: { a: standardOperand('origin'), b: pointOperand(id) } } }, true);
        }
        return id;
      }
      case 'midpoint': {
        const id = this.point(snap.at);
        this.constrain('midpoint', { point: pointOperand(id), curve: curveOperand(snap.curve) }, true);
        return id;
      }
      case 'curve': {
        const id = this.point(snap.at);
        this.constrain('pointOnCurve', { point: pointOperand(id), curve: curveRef(snap.curve, snap.external) }, true);
        return id;
      }
      case 'axisX':
      case 'axisY': {
        const id = this.point(snap.at);
        this.constrain(
          'pointOnCurve',
          { point: pointOperand(id), curve: standardOperand(snap.kind === 'axisX' ? 'x' : 'y') },
          true,
        );
        return id;
      }
      default:
        return this.point(snap.at);
    }
  }

  change(label: string): Change {
    return {
      label,
      add: { points: this.points, curves: this.curves, constraints: this.constraints },
      optional: this.optional,
    };
  }
}
