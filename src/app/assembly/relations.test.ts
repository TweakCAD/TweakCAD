import { describe, expect, it } from 'vitest';
import { Editor, seededIds, type Json } from '@tweakcad/editor';
import { Docs } from '@tweakcad/worker/src/v2/assemblyDocs';
import { assemblyOf, rowsOf } from './assembly';
import { exprText } from '../modeling/feature';
import {
  followLink,
  linkOf,
  motionsOf,
  negatedRatio,
  newRelationForm,
  ownLink,
  readRelation,
  relationCommands,
  reversed,
  type RelationForm,
} from './relations';

/** An assembly with a joint of each kind given, each fixed at a frame of its own. */
function assemblyWith(kinds: string[], parameters: Json[] = []) {
  const d = new Docs(5);
  const part = d.part('Block');
  part.box('10 mm', '10 mm', '10 mm');
  const a = d.assembly('Assembly 1');
  a.json.parameters = parameters.length > 0 ? [{ id: d.id('tbl'), name: 'Assembly', parameters }] : [];
  a.instance({ part: { id: part.id } }, { grounded: true });
  const joints = kinds.map((kind, i) => {
    a.instance({ part: { id: part.id } }, { at: [20 * (i + 1), 0, 0] });
    return a.joint(kind, { frame: d.fixedFrame([20 * (i + 1), 0, 0]) }, { frame: d.fixedFrame() });
  });
  const editor = new Editor(d.document({ assembly: { id: a.id } }), { ids: seededIds(9) });
  return { d, editor, assembly: a.id, joints };
}

const turn = (joint: string) => ({ joint, move: 'r' as const });
const slide = (joint: string) => ({ joint, move: 't' as const });

function written(editor: Editor, assembly: string, form: RelationForm): Json {
  const built = relationCommands(editor, assembly, form);
  if (!built.ok) throw new Error(built.message);
  for (const c of built.commands) expect(editor.dispatch(c).ok).toBe(true);
  return rowsOf(assemblyOf(editor.document, assembly), 'relations').at(-1) as Json;
}

describe('Motion Link form', () => {
  it('drives a screw by its turn or its slide, the other following through the link (Drive Joint)', () => {
    const { editor, assembly, joints } = assemblyWith(['cylindrical', 'revolute']);
    const [screw, hinge] = joints as [string, string];
    expect(ownLink(editor.document, assembly, screw)).toBeNull();
    written(editor, assembly, { first: turn(screw), second: slide(screw), ratio: '1.5 [mm/deg] / 360' });
    const link = ownLink(editor.document, assembly, screw);
    expect(link?.turn).toBe('rz');
    expect(link?.slide).toBe('tz');
    expect(link?.ratio).toBeCloseTo(1.5 / 360, 12);
    expect(ownLink(editor.document, assembly, hinge)).toBeNull();
    const at = { tz: '0', rz: '0' };
    // A turn typed: the slide follows, and is the derived one.
    expect(followLink(at, link, 'rz', '360')).toEqual({ values: { tz: '1.5', rz: '360' }, derived: 'tz' });
    // A slide typed: the turn follows.
    expect(followLink(at, link, 'tz', '-20')).toEqual({ values: { tz: '-20', rz: '-4800' }, derived: 'rz' });
    // Text that is no number leaves the other where it is.
    expect(followLink(at, link, 'rz', '1x')).toEqual({ values: { tz: '0', rz: '1x' }, derived: 'tz' });
    // No link: the value alone changes.
    expect(followLink({ rz: '0' }, null, 'rz', '90')).toEqual({ values: { rz: '90' }, derived: null });
  });

  it("lists each joint's single turn and single slide as motions", () => {
    const { editor, assembly, joints } = assemblyWith(['rigid', 'revolute', 'slider', 'cylindrical', 'ball', 'planar']);
    const [, r, s, c, , p] = joints as [string, string, string, string, string, string];
    expect(motionsOf(editor.document, assembly)).toEqual([
      { motion: turn(r), label: 'Revolute 1 · Turn Z' },
      { motion: slide(s), label: 'Slider 1 · Slide Z' },
      { motion: turn(c), label: 'Cylindrical 1 · Turn Z' },
      { motion: slide(c), label: 'Cylindrical 1 · Slide Z' },
      { motion: turn(p), label: 'Planar 1 · Turn Z' },
    ]);
  });

  it('takes the kind from the two motions, and says in words why a pair makes no link', () => {
    const { editor, assembly, joints } = assemblyWith(['revolute', 'revolute', 'slider', 'cylindrical', 'pinSlot']);
    const [r1, r2, s, c, p] = joints as [string, string, string, string, string];
    const doc = editor.document;
    expect(linkOf(doc, assembly, turn(r1), turn(r2))).toEqual({ ok: true, kind: 'gear', joints: [r1, r2] });
    expect(linkOf(doc, assembly, turn(r2), slide(s))).toEqual({ ok: true, kind: 'rackPinion', joints: [r2, s] });
    // The format lists a rack and pinion's turning joint first, whichever motion drives.
    expect(linkOf(doc, assembly, slide(s), turn(r1))).toEqual({ ok: true, kind: 'rackPinion', joints: [r1, s] });
    expect(linkOf(doc, assembly, turn(c), slide(c))).toEqual({ ok: true, kind: 'screw', joints: [c] });
    expect(linkOf(doc, assembly, slide(s), slide(c))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^Two slides cannot be linked/) as unknown,
    });
    expect(linkOf(doc, assembly, turn(p), slide(p))).toEqual({
      ok: false,
      message:
        'The turn and the slide of a pin-slot joint cannot be linked; a screw links those of a cylindrical joint',
    });
    expect(linkOf(doc, assembly, turn(r1), turn(r1))).toEqual({ ok: false, message: 'Link two different motions' });
  });

  it('opens a new link on two turns as a reversed gear, and on the only cylindrical joint as a screw', () => {
    const gears = assemblyWith(['rigid', 'revolute', 'slider', 'revolute']);
    const [, r1, , r2] = gears.joints as [string, string, string, string];
    const form = newRelationForm(gears.editor.document, gears.assembly);
    expect(form).toEqual({ first: turn(r1), second: turn(r2), ratio: '-1' });
    expect(reversed(gears.editor.document, gears.assembly, form)).toBe(true);

    const nut = assemblyWith(['rigid', 'cylindrical']);
    const c = nut.joints[1] as string;
    expect(newRelationForm(nut.editor.document, nut.assembly)).toEqual({
      first: turn(c),
      second: slide(c),
      ratio: '1',
    });
  });

  it('takes the ratio as an expression over parameters, in mm per degree for a lead', () => {
    const teeth = new Docs(77).parameter('teeth', '40', { quantity: 'ratio' });
    const { editor, assembly, joints } = assemblyWith(['cylindrical', 'revolute'], [teeth]);
    const [c, r] = joints as [string, string];
    const screw = written(editor, assembly, { first: turn(c), second: slide(c), ratio: '1.25/360' });
    expect(screw.kind).toBe('screw');
    expect(exprText(screw.ratio)).toBe('1.25 [mm/deg] / 360');
    const gear = written(editor, assembly, { first: turn(r), second: turn(c), ratio: '-teeth / 20' });
    expect(gear).toMatchObject({ kind: 'gear', joints: [r, c] });
    expect(exprText(gear.ratio)).toBe('-teeth / 20');
    expect(relationCommands(editor, assembly, { first: turn(c), second: slide(c), ratio: '0' })).toEqual({
      ok: false,
      message: 'The ratio is a number other than 0',
    });
  });

  it('shows Reverse from the evaluated sign, turns it over through the expression, and edits the link in place', () => {
    const teeth = new Docs(78).parameter('teeth', '-40', { quantity: 'ratio' });
    const { editor, assembly, joints } = assemblyWith(['revolute', 'revolute'], [teeth]);
    const [r1, r2] = joints as [string, string];
    const doc = () => editor.document;
    const row = written(editor, assembly, { first: turn(r1), second: turn(r2), ratio: '-2' });
    const read = readRelation(doc(), assembly, row.id as string);
    if (!read) throw new Error('the link does not read back');
    expect(read).toEqual({ first: turn(r1), second: turn(r2), ratio: '-2', editing: row.id });
    expect(reversed(doc(), assembly, read)).toBe(true);
    expect(negatedRatio(doc(), assembly, '-2')).toBe('2');
    // A negative parameter reverses the link though the text has no minus.
    expect(reversed(doc(), assembly, { ...read, ratio: 'teeth / 20' })).toBe(true);
    expect(negatedRatio(doc(), assembly, 'teeth / 20')).toBe('-(teeth / 20)');

    const edited = relationCommands(editor, assembly, {
      ...read,
      first: turn(r2),
      second: turn(r1),
      ratio: '40 / 20',
    });
    if (!edited.ok) throw new Error(edited.message);
    expect(edited.label).toBe('Edit Gear 1');
    for (const c of edited.commands) expect(editor.dispatch(c).ok).toBe(true);
    const rows = rowsOf(assemblyOf(doc(), assembly), 'relations');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: row.id, joints: [r2, r1] });
    expect(exprText(rows[0]?.ratio)).toBe('40 / 20');
  });

  it('refuses a link that contradicts a chain of links already there, naming them, and takes one that agrees', () => {
    const { editor, assembly, joints } = assemblyWith(['revolute', 'revolute', 'revolute']);
    const [sun, carrier, planet] = joints as [string, string, string];
    written(editor, assembly, { first: turn(sun), second: turn(carrier), ratio: '1/4' });
    written(editor, assembly, { first: turn(carrier), second: turn(planet), ratio: '-3' });
    expect(relationCommands(editor, assembly, { first: turn(sun), second: turn(planet), ratio: '-1' })).toEqual({
      ok: false,
      message:
        'This link conflicts with Gear 1 and Gear 2: through them, Revolute 3 already moves -0.75 × Revolute 1 (a ratio of -0.75 agrees with them)',
    });
    expect(relationCommands(editor, assembly, { first: turn(sun), second: turn(planet), ratio: '-3/4' }).ok).toBe(true);
    // Editing a link is judged against the others only.
    const second = rowsOf(assemblyOf(editor.document, assembly), 'relations')[1] as Json;
    const read = readRelation(editor.document, assembly, second.id as string);
    expect(relationCommands(editor, assembly, { ...read!, ratio: '-2' }).ok).toBe(true);
  });
});
