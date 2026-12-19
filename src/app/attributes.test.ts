import { describe, expect, it } from 'vitest';
import { NameTable, ladderOf, readDocument } from '@tweakcad/format';
import { Editor, seededIds, type Json } from '@tweakcad/editor';
import { emptyPart, newDocument } from './document';
import {
  ORIGIN_ITEMS,
  attributeFor,
  bomOf,
  originShown,
  partHidden,
  setBom,
  setColor,
  setName,
  setOriginShown,
  setPartsVisible,
  setVisible,
} from './attributes';

function setup() {
  const ids = seededIds(81);
  const editor = new Editor(newDocument({ ids, name: 'Origin' }), { ids });
  const part = ((editor.document.parts as Json[])[0] as Json).id as string;
  return { editor, part };
}

describe('origin visibility', () => {
  it('is kept in the document for each plane, axis and the point, so a reload shows them as they were left', () => {
    const { editor, part } = setup();
    expect([...originShown(editor.document, part)]).toEqual([]);
    expect(setOriginShown(editor, part, ['xy', 'z'], true).ok).toBe(true);
    expect([...originShown(editor.document, part)]).toEqual(['xy', 'z']);
    // As saved and read back.
    const reloaded = readDocument(JSON.parse(editor.save()));
    expect(reloaded.refused).toBe(false);
    expect([...originShown(JSON.parse(editor.save()) as Json, part)]).toEqual(['xy', 'z']);
    expect(setOriginShown(editor, part, ORIGIN_ITEMS, true).ok).toBe(true);
    expect([...originShown(editor.document, part)]).toEqual(ORIGIN_ITEMS);
    expect(setOriginShown(editor, part, ORIGIN_ITEMS, false).ok).toBe(true);
    expect([...originShown(editor.document, part)]).toEqual([]);
    expect((((editor.document.parts as Json[])[0] as Json).attributes as Json[] | undefined) ?? []).toEqual([]);
  });

  it("is each part's own: two parts can show the same item", () => {
    const { editor, part } = setup();
    const other = editor.newId('part');
    expect(editor.dispatch({ type: 'addPart', part: emptyPart(other, 'Other') }).ok).toBe(true);
    expect(setOriginShown(editor, part, ['x'], true).ok).toBe(true);
    const second = setOriginShown(editor, other, ['x', 'y'], true);
    expect(second.ok).toBe(true);
    expect([...originShown(editor.document, part)]).toEqual(['x']);
    expect([...originShown(editor.document, other)]).toEqual(['x', 'y']);
    expect(readDocument(JSON.parse(editor.save())).refused).toBe(false);
  });

  it('is one undo step each way', () => {
    const { editor, part } = setup();
    setOriginShown(editor, part, ORIGIN_ITEMS, true);
    expect(editor.store.undoLabel()).toBe('Show origin');
    editor.undo();
    expect([...originShown(editor.document, part)]).toEqual([]);
  });
});

describe('bill-of-materials kind', () => {
  it('marks parts purchased or reference as one undo step, kept through a save, and normal clears it', () => {
    const { editor, part } = setup();
    expect(bomOf(editor.document, part)).toBe('normal');
    expect(setBom(editor, [part], 'purchased').ok).toBe(true);
    expect(editor.store.undoLabel()).toBe('Mark Purchased');
    expect(bomOf(JSON.parse(editor.save()) as Json, part)).toBe('purchased');
    expect(readDocument(JSON.parse(editor.save())).refused).toBe(false);
    expect(setBom(editor, [part], 'reference').ok).toBe(true);
    expect(bomOf(editor.document, part)).toBe('reference');
    expect(setBom(editor, [part], 'normal').ok).toBe(true);
    expect((((editor.document.parts as Json[])[0] as Json).attributes as Json[] | undefined) ?? []).toEqual([]);
    editor.undo();
    expect(bomOf(editor.document, part)).toBe('reference');
  });

  it('takes back every part when one is refused', () => {
    const { editor, part } = setup();
    const before = editor.save();
    expect(setBom(editor, [part, 'part_none'], 'purchased').ok).toBe(false);
    expect(editor.save()).toBe(before);
  });
});

describe('joined body visibility', () => {
  const attributes = (editor: Editor) =>
    (((editor.document.parts as Json[])[0] as Json).attributes as Json[] | undefined) ?? [];
  const names = new NameTable();
  const ids = seededIds(5);
  /** A body's reference: one feature's body. */
  const body = (feature: string) => ({
    reference: {
      entity: {
        id: ladderOf({ kind: 'body', chain: [], feature, role: 'body' }, names),
        branch: [],
        side: [],
        nb: { set: [] },
        n: 1,
        snapshot: {},
      },
    } as Json,
    names: names.toJson() as unknown as Json,
  });
  const block = ids('feat');
  const bar = ids('feat');

  it('hides and shows each identity a joined body holds, as one undo step', () => {
    const { editor, part } = setup();
    const joined = { ...body(block), merged: [body(bar)] };
    expect(setVisible(editor, part, joined, false)).toMatchObject({ ok: true, changed: true });
    expect(editor.store.undoLabel()).toBe('Hide');
    expect(attributes(editor)).toHaveLength(2);
    editor.undo();
    expect(attributes(editor)).toEqual([]);
    editor.redo();
    // Show clears both, the merged one hidden before the join included.
    expect(setVisible(editor, part, joined, true)).toMatchObject({ ok: true, changed: true });
    expect(attributes(editor)).toEqual([]);
  });
});

describe('part visibility', () => {
  const attributes = (editor: Editor) =>
    (((editor.document.parts as Json[])[0] as Json).attributes as Json[] | undefined) ?? [];

  it('hides a part as an attribute on it, kept through a save, and showing clears it', () => {
    const { editor, part } = setup();
    expect(partHidden(editor.document, part)).toBe(false);
    expect(setPartsVisible(editor, [part], false)).toMatchObject({ ok: true, changed: true });
    expect(editor.store.undoLabel()).toBe('Hide');
    expect(attributes(editor)).toHaveLength(1);
    expect(attributes(editor)[0]!.target).toEqual({ object: { part: { id: part } } });
    expect(readDocument(JSON.parse(editor.save())).refused).toBe(false);
    expect(partHidden(JSON.parse(editor.save()) as Json, part)).toBe(true);
    // Hiding again changes nothing.
    expect(setPartsVisible(editor, [part], false)).toMatchObject({ ok: true, changed: false });
    expect(setPartsVisible(editor, [part], true)).toMatchObject({ ok: true, changed: true });
    expect(partHidden(editor.document, part)).toBe(false);
    expect(attributes(editor)).toEqual([]);
  });

  it('is one undo step for several parts', () => {
    const { editor, part } = setup();
    const second = editor.newId('part');
    expect(editor.dispatch({ type: 'addPart', part: emptyPart(second, 'Second') }).ok).toBe(true);
    expect(setPartsVisible(editor, [part, second], false).ok).toBe(true);
    expect(partHidden(editor.document, part)).toBe(true);
    expect(partHidden(editor.document, second)).toBe(true);
    editor.undo();
    expect(partHidden(editor.document, part)).toBe(false);
    expect(partHidden(editor.document, second)).toBe(false);
    editor.redo();
    expect(partHidden(editor.document, second)).toBe(true);
  });

  it("shares the part's attribute with its BOM kind", () => {
    const { editor, part } = setup();
    setBom(editor, [part], 'purchased');
    setPartsVisible(editor, [part], false);
    expect(attributes(editor)).toHaveLength(1);
    setPartsVisible(editor, [part], true);
    expect(bomOf(editor.document, part)).toBe('purchased');
    expect(Object.keys(attributes(editor)[0]!.properties as Json)).toEqual(['bom']);
  });

  it('is shown again, in the same undo step, by showing a feature inside it', () => {
    const { editor, part } = setup();
    const feature = editor.newId('feat');
    setVisible(editor, part, { feature }, false);
    setPartsVisible(editor, [part], false);
    expect(setVisible(editor, part, { feature }, true)).toMatchObject({ ok: true, changed: true });
    expect(partHidden(editor.document, part)).toBe(false);
    expect(attributes(editor)).toEqual([]);
    editor.undo();
    expect(partHidden(editor.document, part)).toBe(true);
    expect(attributes(editor)).toHaveLength(2);
    // Hiding something inside leaves the part as it is.
    setVisible(editor, part, { feature }, false);
    expect(partHidden(editor.document, part)).toBe(true);
  });

  it('takes back every part when one is refused', () => {
    const { editor, part } = setup();
    const before = editor.save();
    expect(setPartsVisible(editor, [part, 'part_none'], false).ok).toBe(false);
    expect(editor.save()).toBe(before);
  });
});

describe('colours of split pieces', () => {
  // Two pieces of one split body: the same names, either side of the split.
  const [a, b, p, q] = [
    '2zvpucxbvnzwyr6so47winlagm',
    'dzbvbxw2of7nzwtcwvhl2gzhba',
    'murcezws2xy6vo77zo5yzqusii',
    'jv3ycuuuxnzucbm7l7gz3nynem',
  ];
  const piece = (sign: number): Json => ({
    entity: {
      id: [a, b],
      branch: [
        {
          split: { id: 'feat_idipxwspelcgginyjm52ozj2jm' },
          side: [
            { of: p, sign: -1 },
            { of: q, sign },
          ],
        },
      ],
      side: [],
      nb: { set: [] },
      n: 1,
      snapshot: {},
    },
  });
  const colorOf = (editor: Editor, part: string, reference: Json) => {
    const v = (attributeFor(editor.document, part, { reference, names: {} })?.properties as Json | undefined)?.color as
      Json | undefined;
    return ((v?.def as Json | undefined)?.expr as Json | undefined)?.text;
  };

  it('keeps one colour for each piece, and recolours only the piece picked', () => {
    const { editor, part } = setup();
    expect(setColor(editor, part, { reference: piece(-1), names: {} }, '#FAFAFA').ok).toBe(true);
    expect(setColor(editor, part, { reference: piece(1), names: {} }, '#43a047').ok).toBe(true);
    expect(colorOf(editor, part, piece(-1))).toBe('"#fafafa"');
    expect(colorOf(editor, part, piece(1))).toBe('"#43a047"');
    expect(setColor(editor, part, { reference: piece(1), names: {} }, '#e53935').ok).toBe(true);
    expect(colorOf(editor, part, piece(-1))).toBe('"#fafafa"');
    expect(colorOf(editor, part, piece(1))).toBe('"#e53935"');
  });

  /** The body before the split: the pieces' names, no branch. */
  const whole: Json = { entity: { ...(piece(1).entity as Json), branch: [] } };
  const attributes = (editor: Editor, part: string) =>
    ((editor.document.parts as Json[]).find((x) => x.id === part)!.attributes as Json[] | undefined) ?? [];
  const textOf = (attribute: Json, property: string) =>
    (
      (((attribute.properties as Json)[property] as Json | undefined)?.def as Json | undefined)?.expr as
        Json | undefined
    )?.text;

  it('leaves what was set before the split on every piece, and gives a piece its own colour, name and Hide', () => {
    const { editor, part } = setup();
    expect(setColor(editor, part, { reference: whole, names: {} }, '#43a047').ok).toBe(true);
    expect(setName(editor, part, { reference: whole, names: {} }, 'Main').ok).toBe(true);
    expect(attributes(editor, part)).toHaveLength(1);
    // Neither piece has an attribute of its own yet.
    expect(attributeFor(editor.document, part, { reference: piece(1), names: {} })).toBeUndefined();

    expect(setColor(editor, part, { reference: piece(1), names: {} }, '#8e24aa').ok).toBe(true);
    expect(setName(editor, part, { reference: piece(1), names: {} }, 'Freed').ok).toBe(true);
    expect(setVisible(editor, part, { reference: piece(-1), names: {} }, false).ok).toBe(true);
    const [before, freed, hidden] = attributes(editor, part) as [Json, Json, Json];
    expect([textOf(before, 'color'), textOf(before, 'name'), textOf(before, 'visible')]).toEqual([
      '"#43a047"',
      '"Main"',
      undefined,
    ]);
    expect(freed.target).toEqual(piece(1));
    expect([textOf(freed, 'color'), textOf(freed, 'name')]).toEqual(['"#8e24aa"', '"Freed"']);
    expect(hidden.target).toEqual(piece(-1));
    expect(textOf(hidden, 'visible')).toBe('false');
    // Show takes the piece's Hide away again.
    expect(setVisible(editor, part, { reference: piece(-1), names: {} }, true).ok).toBe(true);
    expect(attributes(editor, part)).toHaveLength(2);
  });

  it('shows one piece of a body hidden before the split with an attribute of its own', () => {
    const { editor, part } = setup();
    expect(setVisible(editor, part, { reference: whole, names: {} }, false).ok).toBe(true);
    expect(setVisible(editor, part, { reference: piece(1), names: {} }, true).ok).toBe(true);
    const [before, shown] = attributes(editor, part) as [Json, Json];
    expect(textOf(before, 'visible')).toBe('false');
    expect(shown.target).toEqual(piece(1));
    expect(textOf(shown, 'visible')).toBe('true');
    // Hidden again, then shown: the same attribute, never a second one.
    expect(setVisible(editor, part, { reference: piece(1), names: {} }, false).ok).toBe(true);
    expect(textOf(attributes(editor, part)[1] as Json, 'visible')).toBe('false');
    expect(setVisible(editor, part, { reference: piece(1), names: {} }, true).ok).toBe(true);
    expect(attributes(editor, part)).toHaveLength(2);
    expect(textOf(attributes(editor, part)[1] as Json, 'visible')).toBe('true');
  });

  it('gives one piece the default colour and name back with defaults of its own, and takes them away when set', () => {
    const { editor, part } = setup();
    expect(setColor(editor, part, { reference: whole, names: {} }, '#43a047').ok).toBe(true);
    expect(setName(editor, part, { reference: whole, names: {} }, 'Main').ok).toBe(true);
    expect(setColor(editor, part, { reference: piece(1), names: {} }, null).ok).toBe(true);
    expect(setName(editor, part, { reference: piece(1), names: {} }, null).ok).toBe(true);
    const [before, own] = attributes(editor, part) as [Json, Json];
    expect([textOf(before, 'color'), textOf(before, 'name')]).toEqual(['"#43a047"', '"Main"']);
    expect(own).toMatchObject({ target: piece(1), properties: {}, defaults: { set: ['color', 'name'] } });
    expect(readDocument(JSON.parse(editor.save())).refused).toBe(false);
    // Default again writes nothing; the other piece has no attribute of its own.
    expect(setColor(editor, part, { reference: piece(1), names: {} }, null).changed).toBe(false);
    expect(attributeFor(editor.document, part, { reference: piece(-1), names: {} })).toBeUndefined();
    // A colour set again leaves the defaults; the name cleared too, the attribute goes.
    expect(setColor(editor, part, { reference: piece(1), names: {} }, '#e53935').ok).toBe(true);
    expect(attributes(editor, part)[1]).toMatchObject({ defaults: { set: ['name'] } });
    expect(textOf(attributes(editor, part)[1] as Json, 'color')).toBe('"#e53935"');
    expect(setName(editor, part, { reference: piece(1), names: {} }, 'Freed').ok).toBe(true);
    expect((attributes(editor, part)[1] as Json).defaults).toBeUndefined();
    expect(setColor(editor, part, { reference: piece(1), names: {} }, null).ok).toBe(true);
    expect(attributes(editor, part)[1]).toMatchObject({ defaults: { set: ['color'] } });
    expect(textOf(attributes(editor, part)[1] as Json, 'color')).toBeUndefined();
    expect(readDocument(JSON.parse(editor.save())).refused).toBe(false);
  });

  it('finds the attribute of a piece whose record lists a side entry twice', () => {
    const { editor, part } = setup();
    const twice = structuredClone(piece(1));
    const entry = ((twice.entity as Json).branch as Json[])[0]!;
    entry.side = [...(entry.side as Json[]), ...(entry.side as Json[])];
    expect(setColor(editor, part, { reference: twice, names: {} }, '#e53935').ok).toBe(true);
    expect(colorOf(editor, part, piece(1))).toBe('"#e53935"');
    expect(colorOf(editor, part, piece(-1))).toBeUndefined();
  });
});
