import { describe, expect, it } from 'vitest';
import { Editor, seededIds } from '@tweakcad/editor';
import { standardDocument } from '../../../lib/editor/src/testDocs';
import { findFeature } from '../features';
import { editTarget, newTarget, ValueSlots, writeFeature } from './feature';
import {
  buildPrimitive,
  baseOffset,
  newPrimitiveForm,
  readPrimitive,
  SHAPE_FIELDS,
  SHAPE_NAMES,
  type PrimitiveShape,
} from './primitive';

function build(shape: PrimitiveShape, dims: Record<string, string>) {
  const { doc, ids } = standardDocument();
  const editor = new Editor(doc, { ids: seededIds(5) });
  const target = { part: ids.part, feature: editor.newId('feat'), name: 'Primitive 1' };
  const form = newPrimitiveForm(shape);
  return buildPrimitive(
    editor.document,
    target,
    { ...form, dims: { ...form.dims, ...dims } },
    new ValueSlots(() => editor.newId('val')),
  );
}

describe('primitive checks', () => {
  it('wants a cone with at least one radius', () => {
    expect(build('cone', { bottomRadius: '0', topRadius: '0' })).toMatchObject({
      ok: false,
      message: 'A cone needs at least one non-zero radius',
    });
    expect(build('cone', { bottomRadius: '0', topRadius: '4' }).ok).toBe(true);
  });

  it('wants a torus tube thinner than its ring', () => {
    expect(build('torus', { majorRadius: '5', minorRadius: '5' })).toMatchObject({
      ok: false,
      message: 'Tube radius must be smaller than ring radius',
    });
    expect(build('torus', { majorRadius: '20', minorRadius: '5' }).ok).toBe(true);
    expect(SHAPE_FIELDS.torus.map((f) => f.label)).toEqual(['Ring R', 'Tube R']);
  });
});

describe('a new primitive', () => {
  it('is a new body standing on the XY plane where it has a height, centred on it otherwise', () => {
    expect(newPrimitiveForm('box')).toMatchObject({
      operation: 'new',
      anchor: 'base',
      z: '0',
      plane: { label: 'XY plane' },
    });
    expect(newPrimitiveForm('cylinder').z).toBe('0');
    expect(newPrimitiveForm('sphere').z).toBe('0');
  });

  it('stands on a picked plane, attached to it, and reads back on it', () => {
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const target = { part: ids.part, feature: editor.newId('feat'), name: 'Primitive 1' };
    const plane = { reference: { standard: { name: 'yz' } }, names: {}, label: 'YZ plane' };
    const built = buildPrimitive(
      editor.document,
      target,
      { ...newPrimitiveForm('box'), plane, x: '5' },
      new ValueSlots(() => editor.newId('val')),
    );
    if (!built.ok) throw new Error(built.message);
    expect((built.inputs.frame as { attach?: { support: unknown[] } }).attach?.support).toEqual([plane.reference]);
    const read = readPrimitive(editor.document, ids.part, built.inputs);
    expect(read).toMatchObject({ plane: { reference: plane.reference, label: 'YZ plane' }, x: '5', z: '0' });
    expect(read?.keptFrame).toBeUndefined();
  });
});

describe('standing on the plane', () => {
  it('writes its base on the plane, and keeps the offset when its height or shape changes', () => {
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const target = { part: ids.part, feature: editor.newId('feat'), name: 'Cylinder 1' };
    const form = { ...newPrimitiveForm('cylinder'), dims: { ...newPrimitiveForm('cylinder').dims, height: '40' } };
    const built = buildPrimitive(editor.document, target, form, new ValueSlots(() => editor.newId('val')));
    if (!built.ok) throw new Error(built.message);
    expect(built.inputs.anchor).toEqual({ base: {} });
    expect(readPrimitive(editor.document, ids.part, built.inputs)).toMatchObject({ anchor: 'base', z: '0' });
  });

  it('takes a negative height on its base, and refuses one on a centre it keeps', () => {
    expect(build('cylinder', { height: '-15' }).ok).toBe(true);
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const target = { part: ids.part, feature: editor.newId('feat'), name: 'Cylinder 1' };
    const centred = { ...newPrimitiveForm('cylinder'), anchor: 'centre' as const };
    const built = buildPrimitive(
      editor.document,
      target,
      { ...centred, dims: { ...centred.dims, height: '-15' } },
      new ValueSlots(() => editor.newId('val')),
    );
    expect(built.ok).toBe(false);
  });

  it('reads one stored centred on its frame as the same solid on its base', () => {
    const dims = newPrimitiveForm('cylinder').dims;
    expect(baseOffset('cylinder', { ...dims, height: '40' }, '20')).toBe('0');
    expect(baseOffset('cylinder', { ...dims, height: '40' }, '0')).toBe('-20');
    expect(baseOffset('cylinder', { ...dims, height: 'h' }, '(h) / 2')).toBe('0');
    expect(baseOffset('box', { ...dims, height: 'h' }, '5')).toBe('(5) - (h) / 2');
    expect(baseOffset('sphere', dims, '7')).toBe('7');
    // A stored primitive with no anchor: its centre 10 above XY, 20 tall.
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const target = { part: ids.part, feature: editor.newId('feat'), name: 'Box 1' };
    const built = buildPrimitive(
      editor.document,
      target,
      newPrimitiveForm('box'),
      new ValueSlots(() => editor.newId('val')),
    );
    if (!built.ok) throw new Error(built.message);
    const stored = { ...built.inputs };
    delete stored.anchor;
    const frame = stored.frame as { fixed: { placement: { def: { expr: { text: string } } } } };
    frame.fixed.placement.def.expr.text = 'placement(vector(0 mm, 0 mm, 10 mm), rotate(vector(0, 0, 1), 0 deg))';
    expect(readPrimitive(editor.document, ids.part, stored)).toMatchObject({ anchor: 'base', z: '0' });
  });

  it('writes nothing while the base is still to be drawn', () => {
    expect(build('box', {}).ok).toBe(true);
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const target = { part: ids.part, feature: editor.newId('feat'), name: 'Box 1' };
    expect(
      buildPrimitive(
        editor.document,
        target,
        { ...newPrimitiveForm('box'), drawing: true },
        new ValueSlots(() => editor.newId('val')),
      ),
    ).toMatchObject({ ok: false, quiet: true });
  });
});

describe('a primitive is named after its shape', () => {
  const setup = () => {
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const values = () => new ValueSlots(() => editor.newId('val'));
    /** Adds a primitive of `shape` as the panel does, opened as `opened`, and returns its id. */
    const add = (opened: PrimitiveShape, shape: PrimitiveShape) => {
      const target = newTarget(editor, ids.part, SHAPE_NAMES[opened]);
      const built = buildPrimitive(editor.document, target, newPrimitiveForm(shape), values());
      if (!built.ok) throw new Error(built.message);
      const r = writeFeature(editor, target, 'core.primitive', built, SHAPE_NAMES[opened]);
      if (!r.ok) throw new Error(r.error.message);
      return target.feature;
    };
    /** Edits primitive `feature` to `shape`, as the panel does. */
    const edit = (feature: string, shape: PrimitiveShape) => {
      const target = editTarget(editor.document, ids.part, feature, 'core.primitive');
      if (!target) throw new Error('no primitive');
      const built = buildPrimitive(editor.document, target, newPrimitiveForm(shape), values());
      if (!built.ok) throw new Error(built.message);
      const r = writeFeature(editor, target, 'core.primitive', built);
      if (!r.ok) throw new Error(r.error.message);
    };
    const name = (feature: string) => findFeature(editor.document, feature)?.name;
    return { editor, add, edit, name };
  };

  it('takes the name of the shape it ends up as when new, whichever it was opened as', () => {
    const { add, name } = setup();
    expect(name(add('cylinder', 'cone'))).toBe('Cone 1');
    expect(name(add('cylinder', 'cylinder'))).toBe('Cylinder 1');
    expect(name(add('box', 'cone'))).toBe('Cone 2');
  });

  it('follows a changed shape while it bears its old automatic name, keeping what was added after it', () => {
    const { editor, add, edit, name } = setup();
    const plain = add('cylinder', 'cylinder');
    edit(plain, 'cone');
    expect(name(plain)).toBe('Cone 1');
    const suffixed = add('cylinder', 'cylinder');
    editor.dispatch({ type: 'renameFeature', feature: suffixed, name: 'Cylinder 1 left' });
    edit(suffixed, 'box');
    expect(name(suffixed)).toBe('Box 1 left');
    // A name of the user's own, or an edit that keeps the shape, leaves the name alone.
    const renamed = add('cylinder', 'cylinder');
    editor.dispatch({ type: 'renameFeature', feature: renamed, name: 'Axle' });
    edit(renamed, 'cone');
    expect(name(renamed)).toBe('Axle');
    edit(plain, 'cone');
    expect(name(plain)).toBe('Cone 1');
  });
});

describe('a position field with a square root', () => {
  const setup = () => {
    const { doc, ids } = standardDocument();
    const editor = new Editor(doc, { ids: seededIds(5) });
    const target = { part: ids.part, feature: editor.newId('feat'), name: 'Cylinder 1' };
    const build = (y: string) =>
      buildPrimitive(
        editor.document,
        target,
        { ...newPrimitiveForm('cylinder'), x: 'width / 4', y },
        new ValueSlots(() => editor.newId('val')),
      );
    return { build };
  };

  it('takes the root of an area as a length', () => {
    // width is 40 mm and height 20 mm: the root of 40^2 + 10^2 mm^2.
    const built = setup().build('-sqrt(width^2 + (height - 10 mm)^2) / 2');
    if (!built.ok) throw new Error(built.message);
  });

  it("names the user's own field and the real cause when it does not evaluate, not the placement it is written into", () => {
    const built = setup().build('sqrt(width)');
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.message).toMatch(/^Y: sqrt cannot take a scalar of length: only an even power/);
    expect(built.message).not.toContain('vector');
    expect(built.message).not.toContain('offset');
    expect(built.field).toBe('y');
  });
});

describe('a size field that does not evaluate', () => {
  const refusal = (shape: PrimitiveShape, dims: Record<string, string>) => {
    const built = build(shape, dims);
    if (built.ok) throw new Error('built');
    return built;
  };

  it('names the field and marks it, as the position fields do', () => {
    // width and height are lengths: their product is an area, and so is its square.
    const height = refusal('cylinder', { height: 'sqrt(width^2 * height^2)' });
    expect(height.message).toMatch(/^Height: /);
    expect(height.message).not.toContain('offset');
    expect(height.field).toBe('height');
    const radius = refusal('cylinder', { radius: 'width * height' });
    expect(radius.message).toMatch(/^Radius: /);
    expect(radius.message).not.toContain('offset');
    expect(radius.field).toBe('radius');
    expect(refusal('torus', { minorRadius: 'nothing' })).toMatchObject({ field: 'minorRadius' });
    expect(refusal('torus', { minorRadius: 'nothing' }).message).toMatch(/^Tube R: /);
  });

  it('says a field out of range once, by its name', () => {
    expect(refusal('box', { width: '0' }).message).toBe('Width must be positive');
  });
});
