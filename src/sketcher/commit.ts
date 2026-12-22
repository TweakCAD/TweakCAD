/**
 * Writing one sketch edit: the rows a `Change` adds, removes, retires and
 * updates are applied to the stored sketch, the result is solved with
 * planegcs, and one `editSketch` command carries the solved rows and the
 * solved sketch, so region fates are written (8.3). The sketch session and
 * the AI tools both write their edits through here.
 */
import type { GcsWrapper } from '@salusoft89/planegcs';
import { ValuePause, isPlainObject, type SolvedCurve } from '@tweakcad/format';
import type { CommandResult, Doc, EditSketch, Editor, EditorCommand } from '@tweakcad/editor';
import { applyLocally, withWeaker, withoutConstraints, type Change, type RowUpdate } from './change';
import { DIMENSION_KINDS, table, type Json } from './rows';
import { collapsedCurves, plainMessage, solveInputs, solvedSketchOf, type ExternalShape } from './solve';
import { WorkingValues } from './values';

export interface SketchCommitTarget {
  doc: Doc;
  gcs: GcsWrapper;
  /** The `core.sketch` feature edited. */
  feature: string;
  /** Its inputs as stored. */
  stored: Json;
  /** External curves as the display built them, held in the solve. */
  externals?: readonly ExternalShape[];
  /** External rows that did not build: the constraints naming them are left out of the solve. */
  unresolved?: ReadonlySet<string>;
  /**
   * The glyph contours of the sketch's text for a solved state, or null when
   * they cannot be laid out (the solved sketch is then left out, and regions
   * are matched at the next evaluation).
   */
  glyphs?: (inputs: Json, values: WorkingValues) => readonly SolvedCurve[] | null;
}

export type PlannedSketchCommit =
  | { ok: true; command: EditSketch; before: readonly EditorCommand[]; dof: number }
  | { ok: false; message: string; code: 'not-allowed' | 'bad-argument' };

const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** `inputs` with its constraints back in the order of `rows`. */
function inTableOrder(inputs: Json, rows: readonly Json[]): Json {
  const byId = new Map(table(inputs, 'constraints').map((c) => [c.id as string, c]));
  return { ...inputs, constraints: rows.map((r) => byId.get(r.id as string) ?? r) };
}

/** `inputs` with its points and radii where `from` has them. */
function placedAs(inputs: Json, from: Json): Json {
  const points = new Map(table(from, 'points').map((p) => [p.id as string, p]));
  const curves = new Map(table(from, 'curves').map((c) => [c.id as string, c]));
  return {
    ...inputs,
    points: table(inputs, 'points').map((p) => {
      const q = points.get(p.id as string);
      return q ? { ...p, x: q.x, y: q.y } : p;
    }),
    curves: table(inputs, 'curves').map((c) => {
      const d = curves.get(c.id as string);
      if (!d) return c;
      if (c.kind === 'circle') return { ...c, radius: d.radius };
      if (c.kind === 'ellipse' || c.kind === 'ellipticalArc') return { ...c, minorRadius: d.minorRadius };
      return c;
    }),
  };
}

/**
 * Solves the sketch as `change` leaves it and builds the command that
 * writes it. New constraints the solver finds conflicting or redundant
 * refuse the change; optional ones (from snaps and inference, trim and
 * extend, and the copies of an offset) are left out instead. Where the
 * solve goes through and repeats some of them, those the solver names are
 * left out, all at once and then in halves, and only where the sketch keeps
 * the same freedom without them: the solver counts equations, and a row it
 * names may hold another one that nothing else does (a line's offset holds
 * its direction and its distance). A row it names only past its first
 * equation, with a weaker form holding that one (the offset's parallel), is
 * written in that form, so the sketch written repeats nothing and stays
 * editable. Optional rows go to the solver after the others, and those found
 * needed before the rest, so where rows repeat each other it names one that
 * can still go. Each try starts where the last solve put the sketch.
 */
export function planSketchCommit(target: SketchCommitTarget, change: Change): PlannedSketchCommit {
  const { doc, gcs, stored } = target;
  const externals = target.externals ?? [];
  const unresolved = target.unresolved ?? new Set<string>();
  const known = new Set(table(stored, 'constraints').map((c) => c.id as string));
  const collapsedBefore = new Set(collapsedCurves(stored, new WorkingValues(doc)));
  // A sketch a value change already folded (a parameter edited elsewhere) stays editable.
  let folded: boolean | null = null;
  const foldedBefore = () => {
    if (folded === null) {
      const before = solveInputs(gcs, new WorkingValues(doc), stored, externals, { unresolved });
      folded = before.ok && before.folded;
    }
    return folded;
  };
  /** Optional rows found to hold something no other row does. */
  const needed = new Set<string>();
  /** Optional rows found to need their weaker form's other equations too. */
  const whole = new Set<string>();
  const attempt = (edit: Change, from?: Json) => {
    let values: WorkingValues;
    try {
      values = new WorkingValues(
        doc,
        edit.overrides,
        [edit.add?.constraints ?? [], edit.add?.curves ?? []],
        updatedDefinitions(edit),
      );
    } catch (e) {
      if (e instanceof ValuePause) return { pause: plainMessage(e) } as const;
      throw e;
    }
    const next = from ? placedAs(applyLocally(stored, edit), from) : applyLocally(stored, edit);
    // New constraints are met keeping the sizes of the curves drawn before where they can be (`solveAt`), turning and
    // moving them rather than shrinking one; curves this edit draws are free to take their constraints. Started
    // where a solve already put them, they are met there.
    const keepSizes = new Set(
      !from && (edit.add?.constraints ?? []).length > 0 ? table(stored, 'curves').map((c) => c.id as string) : [],
    );
    const optional = edit.optional ?? new Set<string>();
    // Rows that may still go are handed to the solver last: where rows repeat each other, it names the last one.
    const rows = table(next, 'constraints');
    const late = (c: Json) => (optional.has(c.id as string) && !needed.has(c.id as string) ? 1 : 0);
    const ordered = { ...next, constraints: [...rows].sort((a, b) => late(a) - late(b)) };
    const solvedOrdered = solveInputs(gcs, values, ordered, externals, { keepSizes, unresolved });
    const solved = solvedOrdered.ok
      ? { ...solvedOrdered, inputs: inTableOrder(solvedOrdered.inputs, rows) }
      : solvedOrdered;
    const added = (edit.add?.constraints ?? []).map((c) => c.id as string).filter((id) => !known.has(id));
    // The equations the solver names, by row: a row of more than one names each as `row:n`.
    const named = new Map<string, Set<string>>();
    for (const id of solved.ok ? solved.redundant : []) {
      const [row, n] = id.split(':') as [string, string | undefined];
      named.set(row, (named.get(row) ?? new Set()).add(n ?? '0'));
    }
    // A row with a weaker form that the solver names only past its first equation can be written as that form.
    const weaker = edit.weaker ?? new Map<string, Json>();
    const weakens = (id: string) => weaker.has(id) && named.has(id) && !named.get(id)?.has('0');
    let failure: string | null = null;
    if (!solved.ok) failure = solved.message;
    else if (added.some((id) => named.has(id) && !optional.has(id) && !weakens(id)))
      failure = 'That would over-constrain the sketch';
    else if (collapsedCurves(solved.inputs, values).some((id) => !collapsedBefore.has(id)))
      failure = 'That would shrink a curve to nothing';
    else if (solved.folded && !foldedBefore()) failure = 'That would fold the outline over itself';
    const optionalAdded = added.filter((id) => optional.has(id));
    const redundant = added.some((id) => named.has(id) && (optional.has(id) || weakens(id)));
    return failure === null && solved.ok
      ? ({ ok: true, edit, values, solved, added, optionalAdded, redundant, named, weakens } as const)
      : ({ ok: false, edit, failure, optionalAdded } as const);
  };
  let tried = attempt(change);
  for (;;) {
    if ('pause' in tried) return { ok: false, message: tried.pause, code: 'bad-argument' };
    if (!tried.ok) {
      if (tried.optionalAdded.length === 0)
        return { ok: false, message: tried.failure ?? 'The sketch does not solve with that', code: 'not-allowed' };
      tried = attempt({ ...withoutConstraints(tried.edit, new Set(tried.optionalAdded)), optional: new Set() });
      continue;
    }
    const { edit, values, solved } = tried;
    let fewer: typeof tried | null = null;
    if (tried.redundant) {
      // The first change of `rows` that solves with the same freedom: all of them at once first, as each mostly
      // repeats different rows, halved where that would free something; a row that cannot change alone goes to `stays`.
      const search = (rows: readonly string[], changed: (block: Set<string>) => Change, stays: Set<string>) => {
        let run = rows.length;
        for (let i = 0; i < rows.length;) {
          const block = rows.slice(i, i + run);
          const next = attempt(changed(new Set(block)), solved.inputs);
          if (!('pause' in next) && next.ok && next.solved.dof === solved.dof) return next;
          if (block.length > 1) run = Math.ceil(block.length / 2);
          else {
            stays.add(block[0] as string);
            i++;
          }
        }
        return null;
      };
      // The optional rows the solver names, handed to it last so that it names them before the rows they repeat.
      const { named, weakens } = tried;
      const latest = [...tried.optionalAdded].reverse();
      fewer = search(
        latest.filter((id) => !needed.has(id) && named.has(id) && !weakens(id)),
        (block) => withoutConstraints(edit, block),
        needed,
      );
      // A row the solver names past its first equation is written as that equation alone. The solver names one
      // equation of each set that repeats itself, and such sets run round a chain of copies, so the other rows with
      // a weaker form are tried with it too, after the named ones, and the freedom decides.
      const weaker = edit.weaker ?? new Map<string, Json>();
      const loose = [...tried.added].reverse().filter((id) => weaker.has(id) && !whole.has(id));
      if (!fewer && loose.some(weakens))
        fewer = search(
          [...loose.filter(weakens), ...loose.filter((id) => !weakens(id))],
          (block) => withWeaker(edit, block),
          whole,
        );
    }
    if (fewer) {
      tried = fewer;
      continue;
    }
    const glyphs = table(solved.inputs, 'text').length === 0 ? [] : (target.glyphs?.(solved.inputs, values) ?? null);
    const command = sketchCommand(
      target.feature,
      stored,
      edit,
      solved.inputs,
      solvedSketchOf(solved.inputs, values, externals, glyphs),
      sketchBefore(target, edit),
    );
    return { ok: true, command, before: edit.before ?? [], dof: solved.dof };
  }
}

/**
 * The sketch as stored, which is as last solved, laid out as the solved one
 * is: where curves crossed before the edit, for the fates of the regions a
 * removed curve divided. Only an edit that removes or changes rows can take a
 * crossing away.
 */
function sketchBefore(target: SketchCommitTarget, change: Change): ReturnType<typeof solvedSketchOf> {
  const { doc, stored } = target;
  if (table(stored, 'regions').length === 0) return null;
  const changes = [change.remove, change.retire, change.merge, change.update].some((rows) => (rows?.length ?? 0) > 0);
  if (!changes) return null;
  const values = new WorkingValues(doc);
  const glyphs = table(stored, 'text').length === 0 ? [] : (target.glyphs?.(stored, values) ?? null);
  return solvedSketchOf(stored, values, target.externals ?? [], glyphs);
}

/** The definitions of the value objects an edit's row updates write, by value id: what the solve and the glyphs read for them. */
function updatedDefinitions(change: Change): Map<string, Json> {
  const out = new Map<string, Json>();
  const visit = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(visit);
    else if (isPlainObject(v)) {
      if (typeof v.id === 'string' && v.id.startsWith('val_') && isPlainObject(v.def)) out.set(v.id, v.def);
      for (const [k, inner] of Object.entries(v)) if (k !== 'def') visit(inner);
    }
  };
  for (const u of change.update ?? []) visit(u.set);
  return out;
}

/** Runs a planned edit: the commands it needs first, then the edit, as one undo step; the first refusal undoes them all. */
export function dispatchSketchCommit(
  editor: Editor,
  plan: { command: EditSketch; before: readonly EditorCommand[] },
): CommandResult {
  const { command, before } = plan;
  if (before.length === 0) return editor.dispatch(command);
  let refused: CommandResult | null = null;
  try {
    return editor.transaction(command.label ?? 'Edit sketch', () => {
      for (const c of [...before, command]) {
        const r = editor.dispatch(c);
        if (!r.ok) {
          refused = r;
          throw new Error(r.error.message);
        }
      }
      return { ok: true, label: command.label ?? 'Edit sketch', changed: true } as CommandResult;
    });
  } catch (e) {
    if (refused) return refused;
    throw e;
  }
}

/** The `editSketch` command for a solved change: its rows as solved, and every stored row the solve moved. */
function sketchCommand(
  feature: string,
  stored: Json,
  change: Change,
  solved: Json,
  sketch: ReturnType<typeof solvedSketchOf>,
  before: ReturnType<typeof solvedSketchOf>,
): EditSketch {
  const byId = new Map<string, Json>();
  for (const name of ['points', 'curves', 'constraints'])
    for (const row of table(solved, name)) byId.set(row.id as string, row);
  const addedIds = new Set<string>();
  const add: NonNullable<EditSketch['add']> = {};
  for (const name of ['points', 'curves', 'constraints', 'text'] as const) {
    const rows = change.add?.[name] ?? [];
    if (rows.length === 0) continue;
    add[name] = rows.map((r) => {
      addedIds.add(r.id as string);
      return byId.get(r.id as string) ?? r;
    });
  }
  const updates = new Map<string, Json>();
  const unsets = new Map<string, string[]>();
  for (const u of change.update ?? []) {
    if (addedIds.has(u.id)) continue;
    updates.set(u.id, { ...(updates.get(u.id) ?? {}), ...(u.set ?? {}) });
    if (u.unset) unsets.set(u.id, [...(unsets.get(u.id) ?? []), ...u.unset]);
  }
  // A solved number is written where the solve moved it from the stored one.
  const note = (id: string, field: string, before: unknown, after: unknown) => {
    const set = updates.get(id) ?? {};
    if (typeof after === 'number' && !(typeof before === 'number' && same(before, after))) set[field] = after;
    else Reflect.deleteProperty(set, field);
    updates.set(id, set);
  };
  const removed = new Set([
    ...(change.remove ?? []),
    ...(change.retire ?? []).map((r) => r.id),
    ...(change.merge ?? []).map((m) => m.from),
  ]);
  for (const name of ['points', 'curves', 'constraints']) {
    for (const row of table(stored, name)) {
      const id = row.id as string;
      const after = byId.get(id);
      if (!after || removed.has(id) || addedIds.has(id)) continue;
      if (name === 'points') {
        note(id, 'x', row.x, after.x);
        note(id, 'y', row.y, after.y);
      } else if (name === 'curves') {
        if (row.kind === 'circle') note(id, 'radius', row.radius, after.radius);
        if (row.kind === 'ellipse' || row.kind === 'ellipticalArc')
          note(id, 'minorRadius', row.minorRadius, after.minorRadius);
      } else if (DIMENSION_KINDS.has(row.kind as string)) note(id, 'solved', row.solved, after.solved);
    }
  }
  const update: RowUpdate[] = [];
  for (const [id, set] of updates) {
    const unset = unsets.get(id);
    if (Object.keys(set).length === 0 && !unset) continue;
    update.push({ id, ...(Object.keys(set).length > 0 ? { set } : {}), ...(unset ? { unset } : {}) });
  }
  return {
    type: 'editSketch',
    sketch: feature,
    label: change.label,
    ...(change.merge && change.merge.length > 0 ? { merge: change.merge } : {}),
    ...(change.remove && change.remove.length > 0 ? { remove: change.remove } : {}),
    ...(change.retire && change.retire.length > 0 ? { retire: change.retire } : {}),
    ...(Object.keys(add).length > 0 ? { add } : {}),
    ...(update.length > 0 ? { update } : {}),
    ...(sketch ? { solved: sketch } : {}),
    ...(sketch && before ? { solvedBefore: before } : {}),
    ...(change.names ? { names: change.names } : {}),
  };
}
