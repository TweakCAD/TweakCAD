import { describe, expect, it } from 'vitest';
import { Editor, seededIds, type Json } from '@tweakcad/editor';
import { standardDocument } from '../../../lib/editor/src/testDocs';
import { buildCoil, newCoilForm, readCoil, withCoilType, type CoilForm } from './coil';
import { coilFields } from './CoilPanel';
import { at, ValueSlots, type PickedRef } from './feature';

const text = (inputs: Json, ...path: string[]) => at(inputs, ...path, 'def', 'expr', 'text');

describe('the Coil model', () => {
  const { doc, ids } = standardDocument();
  const editor = new Editor(doc, { ids: seededIds(13) });
  const target = { part: ids.part, feature: editor.newId('feat'), name: 'Coil 1' };
  const build = (patch: Partial<CoilForm>) => {
    const built = buildCoil(
      editor.document,
      target,
      { ...newCoilForm(false), ...patch },
      new ValueSlots(() => editor.newId('val')),
    );
    if (!built.ok) throw new Error(built.message);
    return built.inputs;
  };

  it('stands on the XY plane about the origin, by turns and height, and reads back as made', () => {
    const inputs = build({});
    expect(at(inputs, 'axis', 'through', 'point', 'of', 'ref')).toEqual({ standard: { name: 'origin' } });
    expect(at(inputs, 'axis', 'through', 'direction', 'normal', 'ref')).toEqual({ standard: { name: 'xy' } });
    expect([text(inputs, 'advance', 'turns', 't'), text(inputs, 'height'), text(inputs, 'diameter')]).toEqual([
      '5',
      '20 mm',
      '20 mm',
    ]);
    expect(text(inputs, 'section', 'shape', 'kind')).toBe('"round"');
    expect(readCoil(editor.document, ids.part, inputs)).toEqual(newCoilForm(false));
  });

  it('writes turns and pitch with no height, and height and pitch, each read back as its type', () => {
    const byTurns = build({ type: 'turnsPitch', turns: '3', pitch: '5' });
    expect(byTurns.height).toBeUndefined();
    expect([text(byTurns, 'advance', 'turnsAndPitch', 't'), text(byTurns, 'advance', 'turnsAndPitch', 'p')]).toEqual([
      '3',
      '5 mm',
    ]);
    expect(readCoil(editor.document, ids.part, byTurns)).toMatchObject({ type: 'turnsPitch', turns: '3', pitch: '5' });
    const byPitch = build({ type: 'heightPitch', height: '12', pitch: '3' });
    expect(text(byPitch, 'advance', 'pitch', 'p')).toBe('3 mm');
    expect(readCoil(editor.document, ids.part, byPitch)).toMatchObject({
      type: 'heightPitch',
      height: '12',
      pitch: '3',
    });
  });

  it('writes a picked plane and centre, flip, hand, section and a cut with its target bodies', () => {
    const plane: PickedRef = { reference: { entity: { id: ['top'] } }, names: {}, label: 'Face of Body 1' };
    const centre: PickedRef = { reference: { entity: { id: ['rim'] } }, names: {}, label: 'Edge of Body 1' };
    const body: PickedRef = { reference: { entity: { id: ['b1'] } }, names: {}, label: 'Body 1' };
    const inputs = build({
      plane,
      centre,
      flip: true,
      hand: 'left',
      section: 'triangleExternal',
      size: '1.5',
      operation: 'cut',
      targets: [body],
    });
    const read = readCoil(editor.document, ids.part, inputs);
    expect(read).toMatchObject({
      flip: true,
      hand: 'left',
      section: 'triangleExternal',
      size: '1.5',
      operation: 'cut',
      plane: { reference: plane.reference },
      centre: { reference: centre.reference },
    });
    expect(read?.targets.map((t) => t.reference)).toEqual([body.reference]);
  });

  it('refuses no turns and a section of no size', () => {
    const refused = (patch: Partial<CoilForm>) =>
      buildCoil(
        editor.document,
        target,
        { ...newCoilForm(false), ...patch },
        new ValueSlots(() => editor.newId('val')),
      );
    const r1 = refused({ turns: '0' });
    expect(!r1.ok && r1.field).toBe('turns');
    const r2 = refused({ size: '0' });
    expect(!r2.ok && r2.field).toBe('size');
  });

  it('does not show a coil of sketch profiles', () => {
    const inputs = { ...build({}), section: { profiles: { set: [] } } };
    expect(readCoil(editor.document, ids.part, inputs)).toBeNull();
  });
});

describe('the Coil panel types', () => {
  it('shows the two values each type is given by', () => {
    expect(coilFields('turnsHeight')).toEqual(['turns', 'height']);
    expect(coilFields('turnsPitch')).toEqual(['turns', 'pitch']);
    expect(coilFields('heightPitch')).toEqual(['height', 'pitch']);
  });

  it('keeps the coil the same when the type changes, working out the value it newly shows', () => {
    const form = newCoilForm(false);
    expect(withCoilType(form, 'turnsPitch')).toEqual({ type: 'turnsPitch', turns: '5', height: '20', pitch: '4' });
    expect(withCoilType({ ...form, type: 'turnsPitch', turns: '3', pitch: '2.5' }, 'heightPitch')).toMatchObject({
      height: '7.5',
    });
    expect(withCoilType({ ...form, type: 'heightPitch', height: '10', pitch: '4' }, 'turnsHeight')).toMatchObject({
      turns: '2.5',
    });
    // An expression is left as it is.
    expect(withCoilType({ ...form, height: 'len * 2' }, 'turnsPitch')).toEqual({ type: 'turnsPitch', turns: '5' });
  });
});
