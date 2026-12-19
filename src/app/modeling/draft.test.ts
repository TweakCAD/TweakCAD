import { describe, expect, it } from 'vitest';
import { Editor, seededIds, type Json } from '@tweakcad/editor';
import { standardDocument } from '../../../lib/editor/src/testDocs';
import { buildDraft, newDraftForm, planePick, readDraft, type DraftForm } from './draft';
import { toggledFaces } from './DraftPanel';
import { at, ValueSlots, type PickedRef } from './feature';

const face = (n: number): PickedRef => ({ reference: { entity: { id: [`f${n}`] } }, names: {}, label: `Face ${n}` });

describe('the Draft model', () => {
  const { doc, ids } = standardDocument();
  const editor = new Editor(doc, { ids: seededIds(11) });
  const target = { part: ids.part, feature: editor.newId('feat'), name: 'Draft 1' };
  const build = (patch: Partial<DraftForm>) =>
    buildDraft(editor.document, target, { ...newDraftForm(), ...patch }, new ValueSlots(() => editor.newId('val')));

  it('waits for the plane, then the faces, without showing either as an error', () => {
    const noPlane = build({ faces: [face(1)] });
    expect(!noPlane.ok && [noPlane.field, noPlane.quiet]).toEqual(['plane', true]);
    const noFaces = build({ plane: planePick({ standard: { name: 'xy' } }) });
    expect(!noFaces.ok && [noFaces.field, noFaces.quiet]).toEqual(['faces', true]);
  });

  it('pulls along the plane it tilts about, flipped when asked, and reads the form back', () => {
    const plane: PickedRef = { reference: { entity: { id: ['top'] } }, names: {}, label: 'Face of Body 1' };
    const built = build({ plane, faces: [face(1), face(2)], flip: true, angle: '5' });
    if (!built.ok) throw new Error(built.message);
    expect(built.inputs.neutral).toEqual(plane.reference);
    expect(at(built.inputs, 'pull', 'normal', 'ref')).toEqual(plane.reference);
    expect(at(built.inputs, 'angle', 'def', 'expr', 'text')).toBe('5 deg');
    const read = readDraft(editor.document, ids.part, built.inputs);
    expect(read).toMatchObject({ flip: true, angle: '5', plane: { reference: plane.reference, label: 'Plane' } });
    expect(read?.faces.map((f) => f.reference)).toEqual([face(1).reference, face(2).reference]);
    const onXz = build({ plane: planePick({ standard: { name: 'xz' } }), faces: [face(1)] });
    if (!onXz.ok) throw new Error(onXz.message);
    expect(readDraft(editor.document, ids.part, onXz.inputs)?.plane?.label).toBe('XZ plane');
  });

  it('refuses an angle of 0 or of a right angle and more', () => {
    const plane = planePick({ standard: { name: 'xy' } });
    for (const angle of ['0', '90', '-95']) {
      const built = build({ plane, faces: [face(1)], angle });
      expect(!built.ok && built.field, angle).toBe('angle');
    }
    expect(build({ plane, faces: [face(1)], angle: '-3' }).ok).toBe(true);
  });

  it('does not show a draft pulled along anything but its neutral plane', () => {
    const inputs: Json = {
      faces: { set: [face(1).reference] },
      neutral: { standard: { name: 'xy' } },
      pull: { along: { ref: { standard: { name: 'x' } }, reversed: {} } },
      angle: {},
    };
    expect(readDraft(editor.document, ids.part, inputs)).toBeNull();
  });
});

describe('the Draft panel faces', () => {
  it('adds a face with its tangent chain, and drops only that face when it is clicked again', () => {
    const faces = toggledFaces([], face(1), [face(2), face(3)]);
    expect(faces.map((f) => f.label)).toEqual(['Face 1', 'Face 2', 'Face 3']);
    expect(toggledFaces(faces, face(2), [face(1)]).map((f) => f.label)).toEqual(['Face 1', 'Face 3']);
  });
});
