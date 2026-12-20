import { describe, expect, it } from 'vitest';
import { Editor, seededIds, type Json } from '@tweakcad/editor';
import { DocBuilder } from '@tweakcad/worker/src/v2/docBuilder';
import { newDocument } from './document';
import { findFeature } from './features';
import { buildConstruction, newConstructionForm, readConstruction } from './modeling/construction';
import { ValueSlots, writeFeature } from './modeling/feature';
import { buildHole, newHoleForm } from './modeling/hole';
import { modelParametersOf, setModelParameter, valueLabel, type ModelParameter } from './modelParameters';
import { addParameter } from './parameters';
import { initialParametersTab } from './ParametersDialog';

/** A 60 × 40 sketch dimensioned along x, extruded 10 mm. */
function plate() {
  const d = new DocBuilder();
  const s = d.sketch('xy', (x) => {
    const r = x.rect(0, 0, 60, 40);
    x.distanceX(r.points[0] as string, r.points[1] as string, '60 mm');
  });
  const extrude = d.extrude({ sketch: s.feature, profiles: [s.region([1, 1])], sides: [{ distance: '10 mm' }] });
  return { doc: d.document(), part: d.partId, sketch: s.feature, extrude };
}

describe('model parameters', () => {
  it('lists the numbers each feature is built from, by feature, with what they come to', () => {
    const { doc, part, sketch, extrude } = plate();
    const groups = modelParametersOf(doc, part);
    expect(groups.map((g) => [g.feature, g.name])).toEqual([
      [sketch, 'Sketch 1'],
      [extrude, 'Extrude 1'],
    ]);
    expect(groups[0]?.parameters.map((p) => [p.label, p.text, p.value])).toEqual([['Dimension', '60 mm', '60 mm']]);
    const distance = groups[1]?.parameters.find((p) => p.label === 'Distance');
    expect(distance).toMatchObject({ text: '10 mm', value: '10 mm', quantity: 'length' });
    // Flags and choices (the operation, the direction's reversal) are not listed.
    expect(groups[1]?.parameters.every((p) => p.quantity !== undefined && !/op|reversed/i.test(p.label))).toBe(true);
  });

  it('shows a value by its name when it has one', () => {
    const { doc, part } = plate();
    const sketch = (doc.parts as Json[])[0]?.timeline as Json[];
    const dimension = ((sketch[0]?.inputs as Json).constraints as Json[]).find((c) => c.kind === 'distanceX') as Json;
    (dimension.value as Json).name = 'width';
    expect(modelParametersOf(doc, part)[0]?.parameters[0]).toMatchObject({ name: 'width', label: 'Dimension' });
  });

  it('edits a value in its unit, as one undo step, and refuses what does not evaluate', () => {
    const { doc, part } = plate();
    const editor = new Editor(doc);
    const distance = () => modelParametersOf(editor.document, part)[1]?.parameters.find((p) => p.label === 'Distance');
    expect(setModelParameter(editor, part, distance()!, '15').ok).toBe(true);
    expect(distance()).toMatchObject({ text: '15 mm', value: '15 mm' });
    expect(setModelParameter(editor, part, distance()!, 'nope').ok).toBe(false);
    editor.undo();
    expect(distance()?.text).toBe('10 mm');
  });

  it("lists an offset plane's offset, and an edit rewrites it as the plane's panel would", () => {
    const ids = seededIds(17);
    const editor = new Editor(newDocument({ ids, name: 'p' }), { ids });
    const part = ((editor.document.parts as Json[])[0] as Json).id as string;
    const ok = (r: { ok: boolean; error?: { message: string } }) => {
      if (!r.ok) throw new Error(r.error?.message);
    };
    ok(addParameter(editor, { part }, 'handle_root', 'length', '36'));
    // The plane as its panel writes it: 36 mm below XY, then shifted 5 mm along x.
    const feature = editor.newId('feat');
    const target = { part, feature, name: 'Plane 1' };
    const form = {
      ...newConstructionForm('plane'),
      supports: [{ reference: { standard: { name: 'xy' } }, names: {}, label: 'XY plane' }],
      offset: '-36',
      shiftX: '5',
    };
    const built = buildConstruction(editor.document, target, form, new ValueSlots(() => editor.newId('val')));
    if (!built.ok) throw new Error(built.message);
    ok(writeFeature(editor, target, 'core.constructionPlane', built, 'Plane'));

    const plane = () => modelParametersOf(editor.document, part).find((g) => g.feature === feature);
    expect(plane()?.name).toBe('Plane 1');
    // The offset always, the shift because it is set; the shift along y and the angle are zero, so left out.
    expect(plane()?.parameters.map((p) => [p.label, p.text, p.value, p.quantity])).toEqual([
      ['Offset', '-36 mm', '-36 mm', 'length'],
      ['Shift X', '5 mm', '5 mm', 'length'],
    ]);

    const offset = plane()?.parameters[0] as ModelParameter;
    ok(setModelParameter(editor, part, offset, '-handle_root'));
    expect(plane()?.parameters[0]).toMatchObject({ text: '-handle_root', value: '-36 mm' });
    const base = (findFeature(editor.document, feature) as Json).inputs as Json;
    expect(readConstruction('plane')(editor.document, part, base)).toMatchObject({
      offset: '-handle_root',
      shiftX: '5',
      shiftY: '0',
      angle: '0',
    });
    // A bare number takes the field's unit; text that is no length is refused and changes nothing.
    ok(setModelParameter(editor, part, plane()?.parameters[1] as ModelParameter, '7'));
    expect(plane()?.parameters[1]).toMatchObject({ text: '7 mm', value: '7 mm' });
    expect(setModelParameter(editor, part, plane()?.parameters[1] as ModelParameter, '30 deg').ok).toBe(false);
    editor.undo();
    editor.undo();
    expect(plane()?.parameters.map((p) => p.text)).toEqual(['-36 mm', '5 mm']);
  });

  it("lists a hole's diameter only when the hole uses it: a tapped hole takes its size from its thread", () => {
    const { doc, part } = plate();
    const editor = new Editor(doc, { ids: seededIds(23) });
    const face = { reference: { standard: { name: 'xy' } }, names: {}, label: 'Face' };
    const add = (threaded: boolean) => {
      const feature = editor.newId('feat');
      const target = { part, feature, name: 'Hole' };
      const form = { ...newHoleForm(), face, positions: [{ id: editor.newId('hp'), x: '10', y: '10' }], threaded };
      const built = buildHole(editor.document, target, form, new ValueSlots(() => editor.newId('val')));
      if (!built.ok) throw new Error(built.message);
      const r = writeFeature(editor, target, 'core.hole', built, 'Hole');
      if (!r.ok) throw new Error(r.error.message);
      return feature;
    };
    const plain = add(false);
    const tapped = add(true);
    const labels = (feature: string) =>
      modelParametersOf(editor.document, part)
        .find((g) => g.feature === feature)
        ?.parameters.map((p) => p.label) ?? [];
    expect(labels(plain)).toContain('Diameter');
    expect(labels(tapped)).not.toContain('Diameter');
    expect(labels(tapped)).toContain('Distance');
  });

  it('labels a value by its innermost telling key', () => {
    expect(valueLabel(['sides', '0', 'extent', 'distance', 'd'])).toBe('Distance');
    expect(valueLabel(['sides', '1', 'extent', 'distance', 'd'])).toBe('Distance (side 2)');
    expect(valueLabel(['sides', '0', 'taper'])).toBe('Taper');
    expect(valueLabel(['countersinkAngle'])).toBe('Countersink angle');
  });
});

describe('the parameters dialog', () => {
  it('opens on the part shown, or the document tab when none is', () => {
    const { doc, part } = plate();
    expect(initialParametersTab(doc, part)).toBe(part);
    expect(initialParametersTab(doc, null)).toBe('document');
    expect(initialParametersTab(doc, 'part_gone')).toBe('document');
  });
});

describe('a placement field set from the parameters list', () => {
  it('reads an angle with no unit in degrees, and writes the placement', () => {
    const ids = seededIds(19);
    const editor = new Editor(newDocument({ ids, name: 'p' }), { ids });
    const part = ((editor.document.parts as Json[])[0] as Json).id as string;
    const ok = (r: { ok: boolean; error?: { message: string } }) => {
      if (!r.ok) throw new Error(r.error?.message);
    };
    ok(addParameter(editor, { part }, 'n', 'integer', '12'));
    const feature = editor.newId('feat');
    const target = { part, feature, name: 'Plane 1' };
    const form = {
      ...newConstructionForm('plane'),
      supports: [{ reference: { standard: { name: 'xy' } }, names: {}, label: 'XY plane' }],
      angle: '30',
    };
    const built = buildConstruction(editor.document, target, form, new ValueSlots(() => editor.newId('val')));
    if (!built.ok) throw new Error(built.message);
    ok(writeFeature(editor, target, 'core.constructionPlane', built, 'Plane'));
    const angle = () =>
      modelParametersOf(editor.document, part)
        .find((g) => g.feature === feature)
        ?.parameters.find((p) => p.label === 'Angle') as ModelParameter;
    ok(setModelParameter(editor, part, angle(), '180 / n'));
    expect(angle()).toMatchObject({ text: '180 deg / n', value: '15 deg' });
  });
});
