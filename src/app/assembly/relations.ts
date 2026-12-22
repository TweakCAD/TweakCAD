/**
 * The Motion Link form (12.2): two motions, each a joint
 * and one of its movements (its turn or its slide), and the ratio between
 * them as an expression. The link's kind follows from the motions: two
 * turns of two joints make a gear, a turn and a slide of two joints a rack
 * and pinion, the turn and the slide of one cylindrical joint a screw. The
 * ratio's sign is its direction: Reverse shows the sign of the evaluated
 * ratio, and turning it over negates the ratio's expression.
 */
import { bindExpression, visibleNames, type Doc, type Editor, type EditorCommand, type Json } from '@tweakcad/editor';
import { ExprError, negateExpression } from '@tweakcad/format';
import { linkConflicts, type LinkTie } from '@tweakcad/worker/src/v2/linkChains';
import { exprText } from '../modeling/feature';
import { flagReader } from '../features';
import { numberOf } from './joints';
import {
  DOF_LABELS,
  JOINT_KINDS,
  dofsOf,
  RELATION_KINDS,
  assemblyOf,
  jointLabel,
  relationLabel,
  relationRow,
  rowsOf,
  type RelationKind,
} from './assembly';

/** One movement of a joint: its turn (`r`) or its slide (`t`). */
export interface Motion {
  joint: string;
  move: 'r' | 't';
}

export interface RelationForm {
  /** The driving motion. */
  first: Motion | null;
  /** The driven motion. */
  second: Motion | null;
  /** The ratio as typed: a gear's is a number, the others' mm per degree. */
  ratio: string;
  /** The relation opened for editing. */
  editing?: string;
}

const TARGETS = {
  gear: { type: 'number', quantity: 'ratio' },
  rackPinion: { type: 'number', quantity: 'lead' },
  screw: { type: 'number', quantity: 'lead' },
} as const;

/** A new link's ratio: meshing external gears turn opposite ways, so a gear starts reversed. */
export const defaultRatio = (kind: RelationKind): string => (kind === 'gear' ? '-1' : '1');

/** The degree of freedom a joint moves by in `move`, when it has exactly one such. */
function dofOf(joint: Json | undefined, move: 'r' | 't'): string | undefined {
  const dofs = dofsOf(joint);
  const found = dofs.filter((d) => d.startsWith(move));
  return found.length === 1 ? found[0] : undefined;
}

const sameMotion = (a: Motion | null, b: Motion | null) => !!a && !!b && a.joint === b.joint && a.move === b.move;

/** The motions of the assembly's joints, not suppressed, a link can use: each single turn and single slide. */
export function motionsOf(doc: Doc, assembly: string): { motion: Motion; label: string }[] {
  const asm = assemblyOf(doc, assembly);
  const flag = flagReader(doc);
  return rowsOf(asm, 'joints').flatMap((j) => {
    if (flag(j.suppressed)) return [];
    return (['r', 't'] as const).flatMap((move) => {
      const dof = dofOf(j, move);
      if (dof === undefined || !asm) return [];
      const id = j.id as string;
      return [{ motion: { joint: id, move }, label: `${jointLabel(asm, id)} · ${DOF_LABELS[dof] ?? dof}` }];
    });
  });
}

export type Link = { ok: true; kind: RelationKind; joints: string[] } | { ok: false; message: string; missing?: true };

/** The link two motions make, or why they make none. */
export function linkOf(doc: Doc, assembly: string, first: Motion | null, second: Motion | null): Link {
  if (!first || !second) return { ok: false, message: 'Choose the two motions to link', missing: true };
  if (sameMotion(first, second)) return { ok: false, message: 'Link two different motions' };
  if (first.move === 't' && second.move === 't')
    return {
      ok: false,
      message:
        'Two slides cannot be linked: a motion link joins a turn to a turn (gear) or a turn to a slide (rack and pinion, screw)',
    };
  if (first.move === 'r' && second.move === 'r') return { ok: true, kind: 'gear', joints: [first.joint, second.joint] };
  const turn = first.move === 'r' ? first : second;
  const slide = first.move === 'r' ? second : first;
  if (turn.joint !== slide.joint) return { ok: true, kind: 'rackPinion', joints: [turn.joint, slide.joint] };
  const row = rowsOf(assemblyOf(doc, assembly), 'joints').find((j) => j.id === turn.joint);
  if (row?.kind === 'cylindrical') return { ok: true, kind: 'screw', joints: [turn.joint] };
  const label = JOINT_KINDS[row?.kind as keyof typeof JOINT_KINDS]?.label.toLowerCase() ?? 'this';
  return {
    ok: false,
    message: `The turn and the slide of a ${label} joint cannot be linked; a screw links those of a cylindrical joint`,
  };
}

/** A new link: the first turn, driving the first motion it links with, a turn of another joint before a slide. */
export function newRelationForm(doc: Doc, assembly: string): RelationForm {
  const motions = motionsOf(doc, assembly).map((m) => m.motion);
  const turns = motions.filter((m) => m.move === 'r');
  const ranked = [...turns, ...motions.filter((m) => m.move === 't')];
  for (const first of turns) {
    for (const second of ranked) {
      const link = linkOf(doc, assembly, first, second);
      if (link.ok) return { first, second, ratio: defaultRatio(link.kind) };
    }
  }
  return { first: turns[0] ?? null, second: null, ratio: defaultRatio('gear') };
}

/** The form of an existing link, or null when there is none. */
export function readRelation(doc: Doc, assembly: string, relation: string): RelationForm | null {
  const row = rowsOf(assemblyOf(doc, assembly), 'relations').find((r) => r.id === relation);
  if (!row || !(String(row.kind) in RELATION_KINDS) || !Array.isArray(row.joints)) return null;
  const [a, b] = row.joints as string[];
  if (a === undefined) return null;
  const kind = row.kind as RelationKind;
  const second: Motion | null =
    kind === 'screw'
      ? { joint: a, move: 't' }
      : b === undefined
        ? null
        : { joint: b, move: kind === 'gear' ? 'r' : 't' };
  return { first: { joint: a, move: 'r' }, second, ratio: exprText(row.ratio), editing: relation };
}

/** The ratio of `form` bound in the assembly's scope as a `kind` link's value. */
function boundRatio(doc: Doc, assembly: string, kind: RelationKind, form: RelationForm) {
  const row = form.editing
    ? rowsOf(assemblyOf(doc, assembly), 'relations').find((r) => r.id === form.editing)
    : undefined;
  const value = row?.ratio as Json | undefined;
  const bound = bindExpression(
    doc,
    { part: assembly, feature: '', ...(value ? { self: String(value.id) } : {}) },
    form.ratio,
    TARGETS[kind],
  );
  return { bound, row, value };
}

/** Whether the ratio evaluates below 0 (the driven motion reversed); null while it does not evaluate. */
export function reversed(doc: Doc, assembly: string, form: RelationForm): boolean | null {
  const link = linkOf(doc, assembly, form.first, form.second);
  if (!link.ok) return null;
  const { bound } = boundRatio(doc, assembly, link.kind, form);
  return bound.ok && typeof bound.stored === 'number' ? bound.stored < 0 : null;
}

/** The ratio negated through its expression tree; null when it does not parse. */
export function negatedRatio(doc: Doc, assembly: string, ratio: string): string | null {
  try {
    return negateExpression(ratio, visibleNames(doc, { part: assembly, feature: '' }).keys());
  } catch (e) {
    if (e instanceof ExprError) return null;
    throw e;
  }
}

/** A link as a tie between motions (`b = ratio × a`), in the order the format reads its joints. */
function tieOf(id: string, link: Extract<Link, { ok: true }>, ratio: number): LinkTie {
  const [a, b] = link.joints as [string, string | undefined];
  if (link.kind === 'gear') return { id, a: `${a}:r`, b: `${b}:r`, ratio };
  if (link.kind === 'rackPinion') return { id, a: `${a}:r`, b: `${b}:t`, ratio };
  return { id, a: `${a}:r`, b: `${a}:t`, ratio };
}

/** The assembly's links but `except`, as ties between motions, their ratios as they evaluate now. */
function linkTies(doc: Doc, assembly: string, except?: string): LinkTie[] {
  return rowsOf(assemblyOf(doc, assembly), 'relations').flatMap((row) => {
    const id = String(row.id);
    const form = id === except ? null : readRelation(doc, assembly, id);
    const link = form ? linkOf(doc, assembly, form.first, form.second) : null;
    if (!form || !link?.ok) return [];
    const { bound } = boundRatio(doc, assembly, link.kind, form);
    return bound.ok && typeof bound.stored === 'number' ? [tieOf(id, link, bound.stored)] : [];
  });
}

/** A link between a joint's own turn and slide (a screw), its ratio as it evaluates now (`slide = ratio × turn`). */
export interface OwnLink {
  turn: string;
  slide: string;
  ratio: number;
}

/** The link that ties `joint`'s own turn to its slide, if one does; null otherwise. */
export function ownLink(doc: Doc, assembly: string, joint: string): OwnLink | null {
  const tie = linkTies(doc, assembly).find((t) => t.a === `${joint}:r` && t.b === `${joint}:t`);
  const row = rowsOf(assemblyOf(doc, assembly), 'joints').find((j) => j.id === joint);
  const turn = dofOf(row, 'r');
  const slide = dofOf(row, 't');
  return tie && turn && slide ? { turn, slide, ratio: tie.ratio } : null;
}

/**
 * Drive values with `dof` typed as `text`: the value the link ties it to
 * follows, written as a number, and is the one `derived`. A text that is
 * no number, or a slide on a link of ratio 0, leaves the other as it is.
 */
export function followLink(
  values: Record<string, string>,
  link: OwnLink | null,
  dof: string,
  text: string,
): { values: Record<string, string>; derived: string | null } {
  const next = { ...values, [dof]: text };
  if (!link || (dof !== link.turn && dof !== link.slide)) return { values: next, derived: null };
  const other = dof === link.turn ? link.slide : link.turn;
  const n = numberOf(text);
  if (n === null || (dof === link.slide && link.ratio === 0)) return { values: next, derived: other };
  const follows = dof === link.turn ? link.ratio * n : n / link.ratio;
  return { values: { ...next, [other]: String(Math.round(follows * 1e6) / 1e6 + 0) }, derived: other };
}

/**
 * The state drive values write: each as typed, but the one the link sets
 * (`derived`), which follows the other exactly, its field showing it
 * rounded: so the link holds at the state written. `wrong` names a value
 * that is no number.
 */
export function drivenState(
  values: Record<string, string>,
  link: OwnLink | null,
  derived: string | null,
): { state: Record<string, number> } | { wrong: string } {
  const state: Record<string, number> = {};
  for (const [dof, text] of Object.entries(values)) {
    const n = numberOf(text);
    if (n === null) return { wrong: dof };
    state[dof] = n;
  }
  if (link && derived) {
    const n = state[derived === link.slide ? link.turn : link.slide];
    if (n !== undefined && (derived === link.slide || link.ratio !== 0))
      state[derived] = derived === link.slide ? link.ratio * n : n / link.ratio;
  }
  return { state };
}

const number = (n: number) => String(Number(n.toPrecision(6)));
const listed = (names: string[]) =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] as string}`;

export type RelationBuilt =
  { ok: true; commands: EditorCommand[]; label: string } | { ok: false; message: string; quiet?: boolean };

/** The commands that add the link, or write the one being edited again. */
export function relationCommands(editor: Editor, assembly: string, form: RelationForm): RelationBuilt {
  const doc = editor.document;
  const link = linkOf(doc, assembly, form.first, form.second);
  if (!link.ok) return { ok: false, message: link.message, ...(link.missing ? { quiet: true } : {}) };
  const { bound, row, value } = boundRatio(doc, assembly, link.kind, form);
  if (!bound.ok) return { ok: false, message: form.ratio.trim() === '' ? 'Type the ratio' : bound.message };
  if (bound.stored === 0) return { ok: false, message: 'The ratio is a number other than 0' };
  // A link a chain of the others already ties another way leaves the joints only 0: refused, the chain named.
  if (typeof bound.stored === 'number') {
    const tie = tieOf('', link, bound.stored);
    const conflict = linkConflicts([...linkTies(doc, assembly, form.editing), tie]).get('');
    const asm = assemblyOf(doc, assembly);
    if (conflict && asm) {
      const [a, b] = [tie.a, tie.b].map((key) => jointLabel(asm, key.slice(0, key.lastIndexOf(':'))));
      const by = listed(conflict.through.map((id) => relationLabel(asm, id)));
      const ratio = number(conflict.ratio);
      return {
        ok: false,
        message: `This link conflicts with ${by}: through them, ${b} already moves ${ratio} × ${a} (a ratio of ${ratio} agrees with them)`,
      };
    }
  }
  if (row && value) {
    const asm = assemblyOf(doc, assembly);
    return {
      ok: true,
      commands: [
        {
          type: 'editAssemblyRow',
          row: String(row.id),
          set: { kind: link.kind, joints: link.joints, ratio: { ...value, def: bound.def } },
        },
      ],
      label: `Edit ${asm ? relationLabel(asm, String(row.id)) : 'Motion Link'}`,
    };
  }
  const made = relationRow(editor, link.kind, link.joints, { id: editor.newId('val'), def: bound.def });
  return {
    ok: true,
    commands: [{ type: 'addAssemblyRow', assembly, table: 'relations', row: made }],
    label: `Add ${RELATION_KINDS[link.kind].label}`,
  };
}
