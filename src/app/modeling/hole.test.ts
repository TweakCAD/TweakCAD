import { readFileSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Editor, seededIds, type Doc, type Json } from '@tweakcad/editor';
import { standardDocument } from '../../../lib/editor/src/testDocs';
import { addParameter } from '../parameters';
import { editTarget, exprText, ValueSlots, type PickedRef } from './feature';
import { NOTHING_LEFT_OUT, type LeftOut } from './hiddenBodies';
import {
  buildHole,
  clickEdge,
  clickFace,
  dropEdge,
  newHoleForm,
  fieldLength,
  positionTitles,
  readHole,
  removeFace,
  steerFrame,
  type HoleForm,
} from './hole';

const face = (id: string): PickedRef => ({ reference: { entity: { id: id ? [id] : [] } }, names: {}, label: 'Face' });
const at = (id: string, x: string, y: string) => ({ id, x, y });
const frame = { origin: [40, 0, -2], x: [0.05, 0, 1] };
const faceFrame = { origin: [40, 0, -2], x: [0.05, 0, 1] };

function formOn(picked: PickedRef | null): HoleForm {
  return { ...newHoleForm(), face: picked, positions: [at('hp_a', '0', '0')] };
}

describe('clickFace', () => {
  it('adds a position on the hole face', () => {
    expect(clickFace(formOn(face('top')), face('top'), at('hp_b', '5', '5'), false, frame)).toEqual({
      positions: [at('hp_a', '0', '0'), at('hp_b', '5', '5')],
    });
  });

  it('moves the hole to another face, at the click', () => {
    expect(clickFace(formOn(face('top')), face('side'), at('hp_b', '5', '5'), false, frame)).toEqual({
      face: face('side'),
      faceFrame,
      keptPlacement: undefined,
      positions: [at('hp_b', '5', '5')],
    });
  });

  it('keeps the positions when a lost face is picked again', () => {
    const form = formOn(face(''));
    const patch = clickFace(form, face('top'), at('hp_b', '60', '0'), true, frame);
    expect(patch).toEqual({ face: face('top'), faceFrame, keptPlacement: undefined });
    expect({ ...form, ...patch }.positions).toEqual([at('hp_a', '0', '0')]);
  });

  it('takes the click when a lost face had no positions', () => {
    const form = { ...formOn(face('')), positions: [] };
    expect(clickFace(form, face('top'), at('hp_b', '60', '0'), true, frame).positions).toEqual([at('hp_b', '60', '0')]);
  });

  it('keeps the positions with the face taken off, and the face picked next takes them', () => {
    const form = { ...formOn(face('top')), keptPlacement: { frame: {} } };
    const removed = { ...form, ...removeFace() };
    expect(removed.face).toBeNull();
    expect(removed.keptPlacement).toBeUndefined();
    expect(removed.positions).toEqual([at('hp_a', '0', '0')]);
    expect(clickFace(removed, face('top'), at('hp_b', '9', '9'), false, frame)).toEqual({
      face: face('top'),
      faceFrame,
      keptPlacement: undefined,
    });
  });

  it('takes the click when the face taken off had no positions', () => {
    const removed = { ...formOn(face('top')), positions: [], ...removeFace() };
    expect(clickFace(removed, face('top'), at('hp_b', '1', '2'), false, frame).positions).toEqual([
      at('hp_b', '1', '2'),
    ]);
  });

  it('takes the click on a first pick', () => {
    expect(clickFace({ ...newHoleForm() }, face('top'), at('hp_b', '1', '2'), false, frame)).toEqual({
      face: face('top'),
      faceFrame,
      keptPlacement: undefined,
      positions: [at('hp_b', '1', '2')],
    });
  });
});

describe("a hole's face frame", () => {
  it('writes the frame a clicked face had, reads it back unchanged, and steers the panel frame as the build does', () => {
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const target = { part: ids.part, feature: editor.newId('feat'), name: 'Hole 1' };
    const form = { ...newHoleForm(), ...clickFace(newHoleForm(), face('wall'), at('hp_a', '10', '-15'), false, frame) };
    const built = buildHole(editor.document, target, form, new ValueSlots(() => editor.newId('val')));
    if (!built.ok) throw new Error(built.message);
    const written = built.inputs.faceFrame as Json;
    expect(exprText(((written.origin as Json).at as Json).v)).toBe('vector(40 mm, 0 mm, -2 mm)');
    expect(exprText(((written.xAxis as Json).vector as Json).v)).toBe('vector(0.05 mm, 0 mm, 1 mm)');
    const read = readHole(editor.document, ids.part, built.inputs);
    expect(read?.faceFrame).toEqual({ kept: true, origin: [40, 0, -2], x: [0.05, 0, 1] });
    // Built again as read, the frame is the stored one, ids and all; with an attached frame there is none.
    const again = buildHole(
      editor.document,
      { ...target, base: built.inputs },
      read as HoleForm,
      new ValueSlots(() => editor.newId('val'), built.inputs, editor.document),
    );
    if (!again.ok) throw new Error(again.message);
    expect(again.inputs.faceFrame).toEqual(written);
    const framed = buildHole(
      editor.document,
      { ...target, base: built.inputs },
      { ...(read as HoleForm), face: null, keptPlacement: { frame: {} } },
      new ValueSlots(() => editor.newId('val')),
    );
    if (!framed.ok) throw new Error(framed.message);
    expect(framed.inputs).not.toHaveProperty('faceFrame');

    // A face at x = 40 facing +X: the steered frame's origin is the stored point on the face, x the stored direction on it.
    const plane = { origin: [40, 0, 0], x: [0, 1, 0], y: [0, 0, 1], normal: [1, 0, 0] };
    const steered = steerFrame(plane, read?.faceFrame);
    expect(steered.origin).toEqual([40, 0, -2]);
    expect(steered.x).toEqual([0, 0, 1]);
    expect(steered.y).toEqual([0, -1, 0]);
    expect(steerFrame(plane, undefined)).toBe(plane);
  });
});

describe('a position measured from edges', () => {
  const edge = (id: string): PickedRef => ({
    reference: { entity: { id: [id] } },
    names: { [id]: { kind: 'edge' } },
    label: `Edge ${id}`,
  });

  it('takes up to two edges a click at a time, and drops one clicked again', () => {
    const p = at('hp_a', '30', '20');
    const one = clickEdge(p, edge('left'), '30');
    expect(one.from).toEqual([{ edge: edge('left'), distance: '30' }]);
    const two = clickEdge(one, edge('front'), '20');
    expect(two.from?.map((f) => f.distance)).toEqual(['30', '20']);
    expect(clickEdge(two, edge('right'), '5')).toBe(two);
    expect(clickEdge(two, edge('left'), '').from).toEqual([{ edge: edge('front'), distance: '20' }]);
    expect(clickEdge(one, edge('left'), '')).toEqual(p);
  });

  it("drops a position's edge, its only one too, and leaves the other positions", () => {
    const p = at('hp_a', '30', '20');
    const q = { ...at('hp_b', '5', '5'), from: [{ edge: edge('front'), distance: '5' }] };
    const one = clickEdge(p, edge('left'), '30');
    const two = clickEdge(one, edge('front'), '20');
    expect(dropEdge([one, q], 0, 0)).toEqual([p, q]);
    expect(dropEdge([one, q], 0, 0)[0]).not.toHaveProperty('from');
    expect(dropEdge([two, q], 0, 1)).toEqual([one, q]);
    expect(dropEdge([two, q], 0, 2)).toEqual([two, q]);
  });

  it('writes its edges and distances, with their names, and reads them back', () => {
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const target = { part: ids.part, feature: editor.newId('feat'), name: 'Hole 1' };
    const form: HoleForm = {
      ...formOn(face('top')),
      positions: [
        {
          ...at('hp_a', '30', '20'),
          from: [
            { edge: edge('left'), distance: '10' },
            { edge: edge('front'), distance: '15 mm' },
          ],
        },
      ],
    };
    const built = buildHole(editor.document, target, form, new ValueSlots(() => editor.newId('val')));
    if (!built.ok) throw new Error(built.message);
    const row = (built.inputs.positions as Json[])[0] as Json;
    expect((row.from as Json[]).map((f) => f.edge)).toEqual([edge('left').reference, edge('front').reference]);
    expect(built.names).toMatchObject({ left: { kind: 'edge' }, front: { kind: 'edge' } });
    const read = readHole(editor.document, ids.part, built.inputs);
    expect(read?.positions[0]?.from?.map((f) => [f.edge.reference, f.distance])).toEqual([
      [edge('left').reference, '10'],
      [edge('front').reference, '15'],
    ]);
    expect(read?.positions[0]).toMatchObject({ x: '30', y: '20' });
    const plain = buildHole(editor.document, target, formOn(face('top')), new ValueSlots(() => editor.newId('val')));
    if (!plain.ok) throw new Error(plain.message);
    expect((plain.inputs.positions as Json[])[0]).not.toHaveProperty('from');
  });

  it('refuses a negative distance', () => {
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const target = { part: ids.part, feature: editor.newId('feat'), name: 'Hole 1' };
    const form: HoleForm = {
      ...formOn(face('top')),
      positions: [{ ...at('hp_a', '30', '20'), from: [{ edge: edge('left'), distance: '-1' }] }],
    };
    expect(buildHole(editor.document, target, form, new ValueSlots(() => editor.newId('val')))).toMatchObject({
      ok: false,
      message: 'Distance must not be negative',
    });
  });
});

describe('a tapped hole', () => {
  it('keeps whether its thread is modelled', () => {
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const target = { part: ids.part, feature: editor.newId('feat'), name: 'Hole 1' };
    const form = { ...formOn(face('top')), threaded: true, designation: 'M6', threadClass: '6H' };
    for (const modelled of [true, false]) {
      const built = buildHole(
        editor.document,
        target,
        { ...form, modelled },
        new ValueSlots(() => editor.newId('val')),
      );
      if (!built.ok) throw new Error(built.message);
      expect(readHole(editor.document, ids.part, built.inputs)?.modelled).toBe(modelled);
    }
  });

  it('writes a hand for a left-handed thread only, and reads it back', () => {
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const target = { part: ids.part, feature: editor.newId('feat'), name: 'Hole 1' };
    const form = { ...formOn(face('top')), threaded: true, designation: 'M8x1', threadClass: '6H' };
    const slots = () => new ValueSlots(() => editor.newId('val'));
    const right = buildHole(editor.document, target, form, slots());
    if (!right.ok) throw new Error(right.message);
    expect(((right.inputs.thread as Json).thread as Json).hand).toBeUndefined();
    const left = buildHole(editor.document, target, { ...form, hand: 'left' }, slots());
    if (!left.ok) throw new Error(left.message);
    expect(readHole(editor.document, ids.part, left.inputs)).toMatchObject({ hand: 'left', designation: 'M8x1' });
    // A thread that had a hand keeps one when it turns right-handed.
    const back = buildHole(
      editor.document,
      { ...target, base: left.inputs },
      form,
      new ValueSlots(() => editor.newId('val'), left.inputs, editor.document),
    );
    if (!back.ok) throw new Error(back.message);
    expect(readHole(editor.document, ids.part, back.inputs)?.hand).toBe('right');
    expect(((back.inputs.thread as Json).thread as Json).hand).toBeDefined();
  });

  it('writes a clearance on the thread when it has one, and reads it back', () => {
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const target = { part: ids.part, feature: editor.newId('feat'), name: 'Hole 1' };
    const form = { ...formOn(face('top')), threaded: true, designation: 'M8', threadClass: '6H' };
    const slots = () => new ValueSlots(() => editor.newId('val'));
    const none = buildHole(editor.document, target, form, slots());
    if (!none.ok) throw new Error(none.message);
    expect(((none.inputs.thread as Json).thread as Json).clearance).toBeUndefined();
    const some = buildHole(editor.document, target, { ...form, clearance: '0.3' }, slots());
    if (!some.ok) throw new Error(some.message);
    expect(readHole(editor.document, ids.part, some.inputs)?.clearance).toBe('0.3');
  });
});

describe("a hole's target bodies (Objects To Cut)", () => {
  const body = (id: string, label = 'Body'): PickedRef => ({
    reference: { entity: { id: [id] } },
    names: { [id]: { body: id } as Json },
    label,
  });
  const hiddenBodies = [
    { reference: { entity: { id: ['h_low'] } }, names: { h_low: { body: 'low' } as Json } },
  ] as never[];
  const hidden: LeftOut = { hidden: hiddenBodies, asStored: false };
  const stored: LeftOut = { hidden: hiddenBodies, asStored: true };
  const setup = () => {
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const target = { part: ids.part, feature: editor.newId('feat'), name: 'Hole 1' };
    const slots = (base?: Json) => new ValueSlots(() => editor.newId('val'), base, editor.document);
    const build = (form: HoleForm, t: typeof target & { base?: Json } = target, h = hidden, base?: Json) => {
      const built = buildHole(editor.document, t, form, slots(base), h);
      if (!built.ok) throw new Error(built.message);
      return built;
    };
    return { editor, ids, target, build };
  };

  it('cuts every body in its way, written as no targets, with none picked and none hidden', () => {
    const { build } = setup();
    expect(build(formOn(face('top')), undefined, NOTHING_LEFT_OUT).inputs.targets).toBeUndefined();
  });

  it('leaves out the bodies hidden when the panel opened, with their names, and cuts the ones picked', () => {
    const { build, editor, ids } = setup();
    const left = build(formOn(face('top')));
    expect(left.inputs.targets).toEqual({ all: { except: { set: [{ entity: { id: ['h_low'] } }] } } });
    expect(left.names).toMatchObject({ h_low: { body: 'low' } });
    const picked = build({ ...formOn(face('top')), targets: [body('b_high')], targetsChanged: true });
    expect(picked.inputs.targets).toEqual({ bodies: { set: [{ entity: { id: ['b_high'] } }] } });
    expect(readHole(editor.document, ids.part, picked.inputs)?.targets.map((t) => t.reference)).toEqual([
      { entity: { id: ['b_high'] } },
    ]);
  });

  it('keeps an edited hole as stored until a body is shown or hidden: no targets stays none, hidden bodies or not', () => {
    const { build, editor, ids, target } = setup();
    const first = build(formOn(face('top')), target, NOTHING_LEFT_OUT);
    const base = first.inputs;
    const read = readHole(editor.document, ids.part, base) as HoleForm;
    expect(read.targets).toEqual([]);
    expect(build(read, { ...target, base }, stored, base).inputs.targets).toBeUndefined();
    // Changed back to every body, it is every body as stored.
    expect(build({ ...read, targetsChanged: true }, { ...target, base }, stored, base).inputs.targets).toBeUndefined();
    // A body shown or hidden while the panel is open: the bodies hidden then.
    expect(build(read, { ...target, base }, hidden, base).inputs.targets).toEqual({
      all: { except: { set: [{ entity: { id: ['h_low'] } }] } },
    });
    const kept = build(
      { ...formOn(face('top')), targets: [body('b_high')], targetsChanged: true },
      target,
      NOTHING_LEFT_OUT,
    );
    const readKept = readHole(editor.document, ids.part, kept.inputs) as HoleForm;
    expect(build(readKept, { ...target, base: kept.inputs }, stored, kept.inputs).inputs.targets).toEqual(
      kept.inputs.targets,
    );
    // A stored list of bodies emptied falls back to the hidden bodies, which it never stored.
    expect(
      build({ ...readKept, targets: [], targetsChanged: true }, { ...target, base: kept.inputs }, stored, kept.inputs)
        .inputs.targets,
    ).toEqual({
      all: { except: { set: [{ entity: { id: ['h_low'] } }] } },
    });
  });
});

describe("a hole's target bodies when the hidden bodies could not be read", () => {
  it('refuses a hole on every body with the reason, and cuts the bodies picked', () => {
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const target = { part: ids.part, feature: editor.newId('feat'), name: 'Hole 1' };
    const failed: LeftOut = { hidden: [], asStored: false, failed: 'Could not read which bodies are hidden: busy' };
    const slots = () => new ValueSlots(() => editor.newId('val'));
    expect(buildHole(editor.document, target, formOn(face('top')), slots(), failed)).toEqual({
      ok: false,
      message: 'Could not read which bodies are hidden: busy',
    });
    const picked: PickedRef = { reference: { entity: { id: ['b1'] } }, names: {}, label: 'Body 1' };
    const built = buildHole(editor.document, target, { ...formOn(face('top')), targets: [picked] }, slots(), failed);
    expect(built.ok && built.inputs.targets).toEqual({ bodies: { set: [{ entity: { id: ['b1'] } }] } });
  });
});

describe('hole checks', () => {
  const build = (patch: Partial<HoleForm>) => {
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const target = { part: ids.part, feature: editor.newId('feat'), name: 'Hole 1' };
    return buildHole(
      editor.document,
      target,
      { ...formOn(face('top')), ...patch },
      new ValueSlots(() => editor.newId('val')),
    );
  };

  it('wants a counterbore and a countersink wider than the hole', () => {
    expect(build({ kind: 'counterbore', diameter: '10', counterboreDiameter: '8' })).toMatchObject({
      ok: false,
      message: 'Counterbore diameter must exceed hole diameter',
    });
    expect(build({ kind: 'counterbore', diameter: '5', counterboreDiameter: '8' }).ok).toBe(true);
    expect(build({ kind: 'countersink', diameter: '10', countersinkDiameter: '10' })).toMatchObject({
      ok: false,
      message: 'Countersink diameter must exceed hole diameter',
    });
    expect(build({ kind: 'countersink', diameter: '5', countersinkDiameter: '10' }).ok).toBe(true);
  });

  it('wants a countersink angle under 180 degrees', () => {
    expect(build({ kind: 'countersink', countersinkAngle: '180' })).toMatchObject({
      ok: false,
      message: 'Countersink angle must be in (0, 180) degrees',
    });
  });
});

describe('editing a hole', () => {
  it('keeps referenced positions as they are, and splits plain vectors into x and y', () => {
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const linked = {
      of: {
        ref: {
          inContext: { context: { id: 'ctx_1' }, instance: { instance: 'inst_1' }, ref: { entity: { id: ['e'] } } },
        },
      },
    };
    const value = (text: string) => ({ id: editor.newId('val'), def: { expr: { text, grammar: 1, refs: {} } } });
    const inputs = {
      placement: { face: face('top').reference },
      positions: [
        { id: 'hp_a', at: linked },
        { id: 'hp_b', at: { at: { v: value('vector(3 mm, 4 mm, 0 mm)') } } },
        { id: 'hp_c', at: { at: { v: value('vector(1 mm, 2 mm, 5 mm)') } } },
      ],
      kind: value('"simple"'),
      diameter: value('5 mm'),
      depth: { throughAll: {} },
      tip: { flat: {} },
      thread: { none: {} },
    };
    const form = readHole(editor.document, ids.part, inputs as never);
    if (!form) throw new Error('not read');
    expect(form.positions.map((p) => [p.x, p.y, p.kept !== undefined])).toEqual([
      ['', '', true],
      ['3', '4', false],
      ['', '', true],
    ]);
    const target = { part: ids.part, feature: ids.extrude, base: inputs as never };
    const built = buildHole(editor.document, target, form, new ValueSlots(() => editor.newId('val'), inputs as never));
    if (!built.ok) throw new Error(built.message);
    const positions = built.inputs.positions as { id: string; at: unknown }[];
    expect(positions[0]).toEqual({ id: 'hp_a', at: linked });
    expect(positions[2]).toEqual(inputs.positions[2]);
    expect(positions[1]).toMatchObject({
      id: 'hp_b',
      at: { at: { v: { def: { expr: { text: 'vector(3 mm, 4 mm, 0 mm)' } } } } },
    });
  });
});

describe('a tapped hole sized by a parameter', () => {
  const fixtures = resolvePath(dirname(fileURLToPath(import.meta.url)), '../../../lib/testing/fixtures/v2');
  /** The fixture nut, its Size configuration set to `size`, and its Hole 1. */
  function nut(size = 'M6') {
    const doc = JSON.parse(readFileSync(resolvePath(fixtures, 'hex-nut-iso4032.cadjson'), 'utf8')) as Doc;
    const part = (doc.parts as Json[])[0] as Json;
    for (const table of part.parameters as Json[]) {
      for (const p of table.parameters as Json[])
        if (p.name === 'Size') ((p.value as Json).def as Json).expr = { grammar: 1, refs: {}, text: `"${size}"` };
    }
    const hole = (part.timeline as Json[]).find((f) => f.name === 'Hole 1') as Json;
    const target = editTarget(doc, part.id as string, hole.id as string, 'core.hole');
    if (!target) throw new Error('no hole');
    return { doc, part: part.id as string, target, stored: hole.inputs as Json };
  }
  const slots = (base: Json, doc: Doc) => {
    let n = 0;
    return new ValueSlots(() => `val_new${n++}`, base, doc);
  };
  const thread = (inputs: Json) => (inputs.thread as Json).thread as Json;

  it('reads the size its parameter gives under the configuration, and the binding', () => {
    const { doc, part, stored } = nut();
    const form = readHole(doc, part, stored);
    expect(form).toMatchObject({
      threaded: true,
      designation: 'M6',
      threadClass: '6H',
      kind: 'simple',
      modelled: false,
    });
    const values = slots(stored, doc);
    expect(values.boundText(['thread', 'thread', 'designation'], 'M6')).toBe('thread');
    expect(values.boundText(['thread', 'thread', 'designation'], 'M8')).toBeNull();
    expect(values.boundText(['thread', 'thread', 'class'], '6H')).toBeNull();
    const m10 = nut('M10');
    expect(readHole(m10.doc, m10.part, m10.stored)?.designation).toBe('M10');
  });

  it('keeps the binding when the size is left alone', () => {
    const { doc, part, target, stored } = nut();
    const form = readHole(doc, part, stored)!;
    const built = buildHole(doc, target, form, slots(stored, doc));
    if (!built.ok) throw new Error(built.message);
    expect(thread(built.inputs).designation).toEqual(thread(stored).designation);
  });

  it('writes a literal once another size is picked, under the same value id', () => {
    const { doc, part, target, stored } = nut();
    const form = readHole(doc, part, stored)!;
    const id = (thread(stored).designation as Json).id;
    const built = buildHole(doc, target, { ...form, designation: 'M8' }, slots(stored, doc));
    if (!built.ok) throw new Error(built.message);
    expect(thread(built.inputs).designation).toEqual({ id, def: { expr: { text: '"M8"', grammar: 1, refs: {} } } });
  });

  it('reads and keeps a bound kind and modelled flag', () => {
    const { doc, part, target, stored } = nut();
    // Edited in place: the panel reads a feature of the document.
    const inputs = stored;
    const table = (((doc.parts as Json[])[0] as Json).parameters as Json[])[0] as Json;
    table.parameters = [
      ...(table.parameters as Json[]),
      {
        id: 'par_flag',
        name: 'f',
        type: 'boolean',
        public: true,
        published: false,
        description: '',
        range: { unbounded: {} },
        value: { id: 'val_flag', def: { expr: { grammar: 1, refs: {}, text: 'true' } } },
      },
    ];
    (inputs.kind as Json).def = {
      expr: { grammar: 1, refs: { f: { parameter: { id: 'par_flag' } } }, text: 'f ? "counterbore" : "simple"' },
    };
    (thread(inputs).modelled as Json).def = {
      expr: { grammar: 1, refs: { f: { parameter: { id: 'par_flag' } } }, text: 'f' },
    };
    const form = readHole(doc, part, inputs)!;
    expect(form).toMatchObject({ kind: 'counterbore', modelled: true });
    const values = slots(inputs, doc);
    expect(values.boundText(['kind'], form.kind)).toBe('f ? "counterbore" : "simple"');
    expect(values.boundText(['thread', 'thread', 'modelled'], form.modelled)).toBe('f');
    const edited = { ...target, base: inputs };
    const built = buildHole(doc, edited, { ...form, counterboreDiameter: '8' }, slots(inputs, doc));
    if (!built.ok) throw new Error(built.message);
    expect(built.inputs.kind).toEqual(inputs.kind);
    expect(thread(built.inputs).modelled).toEqual(thread(inputs).modelled);
    const unticked = buildHole(doc, edited, { ...form, counterboreDiameter: '8', modelled: false }, slots(inputs, doc));
    if (!unticked.ok) throw new Error(unticked.message);
    expect(((thread(unticked.inputs).modelled as Json).def as Json).expr).toEqual({
      text: 'false',
      grammar: 1,
      refs: {},
    });
  });
});

describe('the position fields', () => {
  it('name the face axis each runs along, and the world axis it is there', () => {
    // A face whose normal is −X: the frame's x runs along world +Y, its y along −Z.
    const titles = positionTitles({ x: [0, 1, 0], y: [0, 0, -1] });
    expect(titles.x).toContain("face's own X axis");
    expect(titles.x).toContain('world +Y');
    expect(titles.y).toContain("face's own Y axis");
    expect(titles.y).toContain('world −Z');
    // Along no world axis: no world axis is named.
    expect(positionTitles({ x: [Math.SQRT1_2, Math.SQRT1_2, 0], y: [0, 0, 1] }).x).not.toContain('world');
    expect(positionTitles(null).x).toContain("face's own X axis");
  });
});

describe('a position field read as a length', () => {
  it('comes to the number its expression does, for placing a position from edges', () => {
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const length = fieldLength(editor.document, ids.part, editor.newId('feat'));
    expect(length('width / 4')).toBeCloseTo(10, 9);
    expect(length('12')).toBe(12);
    expect(length('-2.5 mm')).toBe(-2.5);
    expect(length('nowhere * 2')).toBeNull();
  });
});

describe('a hole position typed with no unit', () => {
  it('is in millimetres, and a refusal names the position field', () => {
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const added = addParameter(editor, { part: ids.part }, 'n', 'integer', '12');
    if (!added.ok) throw new Error(added.error.message);
    const target = { part: ids.part, feature: editor.newId('feat'), name: 'Hole 1' };
    const build = (x: string) =>
      buildHole(
        editor.document,
        target,
        { ...newHoleForm(), ...clickFace(newHoleForm(), face('wall'), at('hp_a', x, '-15'), false, frame) },
        new ValueSlots(() => editor.newId('val')),
      );
    const built = build('120 / n');
    if (!built.ok) throw new Error(built.message);
    const position = (built.inputs.positions as Json[])[0] as Json;
    expect(exprText(((position.at as Json).at as Json).v)).toBe('vector(120 mm / n, -15 mm, 0 mm)');
    const refused = build('n deg');
    if (refused.ok) throw new Error('built');
    expect(refused.message).toMatch(/^Position 1 x: /);
    expect(refused.message).not.toContain('vector');
  });
});
