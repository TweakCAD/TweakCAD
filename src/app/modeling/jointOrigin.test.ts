import { describe, expect, it } from 'vitest';
import { readDocument } from '@tweakcad/format';
import { Editor, seededIds, type Json } from '@tweakcad/editor';
import { newDocument } from '../document';
import { addParameter } from '../parameters';
import {
  jointOriginCommand,
  jointOriginProblem,
  jointOriginsOf,
  newJointOriginForm,
  partOfJointOrigin,
  readJointOrigin,
} from './jointOrigin';

function setup() {
  const ids = seededIds(71);
  const editor = new Editor(newDocument({ ids, name: 'Motor' }), { ids });
  const part = ((editor.document.parts as Json[])[0] as Json).id as string;
  const newId = (kind: string) => editor.newId(kind);
  return { editor, part, newId };
}

describe('joint origins of a part', () => {
  it('adds one on a plane, reads it back, edits it in place, and puts it in the part frame', () => {
    const { editor, part, newId } = setup();
    const id = editor.newId('jor');
    const place = { reference: { standard: { name: 'xz' } }, names: {}, label: 'XZ plane' };
    const form = {
      ...newJointOriginForm('Mount'),
      place,
      flip: true,
      position: ['1', '2', '3'] as [string, string, string],
    };
    expect(jointOriginProblem(form)).toBeNull();
    expect(editor.dispatch(jointOriginCommand(editor.document, part, id, form, newId)).ok).toBe(true);
    expect(jointOriginsOf(editor.document, part)).toEqual([{ id, name: 'Mount' }]);
    expect(partOfJointOrigin(editor.document, id)).toBe(part);
    expect(readJointOrigin(editor.document, part, id)).toMatchObject({
      name: 'Mount',
      place: { reference: place.reference, label: 'XZ plane' },
      flip: true,
      position: ['1', '2', '3'],
      rotation: ['0', '0', '0'],
    });
    expect(readDocument(editor.document).refused).toBe(false);

    const before = ((editor.document.parts as Json[])[0] as Json).jointOrigins as Json[];
    const offsetId = (((before[0] as Json).frame as Json).attach as Json).offset as Json;
    const edited = {
      ...readJointOrigin(editor.document, part, id)!,
      rotation: ['0', '0', '90'] as [string, string, string],
    };
    expect(editor.dispatch(jointOriginCommand(editor.document, part, id, edited, newId)).ok).toBe(true);
    const after = (((editor.document.parts as Json[])[0] as Json).jointOrigins as Json[])[0] as Json;
    // The offset keeps its value id through the edit.
    expect((((after.frame as Json).attach as Json).offset as Json).id).toBe(offsetId.id);
    expect(readJointOrigin(editor.document, part, id)?.rotation).toEqual(['0', '0', '90']);

    const fixed = { ...edited, place: null, flip: false };
    expect(editor.dispatch(jointOriginCommand(editor.document, part, id, fixed, newId)).ok).toBe(true);
    expect(readJointOrigin(editor.document, part, id)).toMatchObject({ place: null, position: ['1', '2', '3'] });
    expect(readDocument(editor.document).refused).toBe(false);
  });

  it('numbers an unnamed origin, and refuses an empty offset', () => {
    const { editor, part, newId } = setup();
    const id = editor.newId('jor');
    expect(editor.dispatch(jointOriginCommand(editor.document, part, id, newJointOriginForm(''), newId)).ok).toBe(true);
    expect(jointOriginsOf(editor.document, part)).toEqual([{ id, name: 'Origin 1' }]);
    expect(jointOriginProblem({ ...newJointOriginForm('x'), position: ['', '0', '0'] })).toBe('Type the offset');
  });
});

describe('a joint origin position typed with no unit', () => {
  it('is in millimetres', () => {
    const { editor, part, newId } = setup();
    const added = addParameter(editor, { part }, 'n', 'integer', '12');
    if (!added.ok) throw new Error(added.error.message);
    const id = editor.newId('jor');
    const form = { ...newJointOriginForm('Mount'), position: ['120 / n', '0', '0'] as [string, string, string] };
    expect(editor.dispatch(jointOriginCommand(editor.document, part, id, form, newId)).ok).toBe(true);
    expect(readDocument(editor.document).refused).toBe(false);
    expect(readJointOrigin(editor.document, part, id)?.position).toEqual(['120 mm / n', '0', '0']);
  });
});
