import { describe, expect, it } from 'vitest';
import { readDocument } from '@tweakcad/format';
import { Editor, seededIds, type EditorCommand, type Json } from '@tweakcad/editor';
import { newDocument } from '../document';
import { newTarget, ValueSlots, writeFeature } from '../modeling/feature';
import { duplicateDerive } from '../browserActions';
import {
  addConfiguration,
  addConfigurationRow,
  addParameter,
  configurationsOf,
  parametersOf,
  setConfigurationOverride,
} from '../parameters';
import { assemblyOf, instanceLabel, newAssemblyCommands, rowsOf } from './assembly';
import {
  componentEditCommands,
  defaults,
  isOverridden,
  ORIGIN,
  editProblem,
  readComponentEdit,
  resolvedValues,
  type ComponentSite,
} from './componentEdit';
import { buildDerive, formParameters, newDeriveForm, readDerive } from './derive';
import { embedDocument, insertComponentCommands } from './library';

const ok = (r: { ok: boolean; error?: { message: string } }) => {
  if (!r.ok) throw new Error(r.error?.message);
};

/** A component: public width and height (height = width / 2), and a public configuration whose Wide row sets width 40. */
function component(): { doc: Json; width: string; height: string; input: string } {
  const ids = seededIds(51);
  const editor = new Editor(newDocument({ ids, name: 'Block' }), { ids });
  const part = ((editor.document.parts as Json[])[0] as Json).id as string;
  ok(addParameter(editor, { part }, 'width', 'length', '20'));
  ok(addParameter(editor, { part }, 'height', 'length', 'width / 2'));
  ok(addConfiguration(editor, part));
  for (const p of parametersOf(editor.document, { part }))
    ok(editor.dispatch({ type: 'editParameter', parameter: p.id, set: { public: true } }));
  const params = parametersOf(editor.document, { part });
  const width = params.find((p) => p.name === 'width')!;
  ok(editor.dispatch({ type: 'editParameter', parameter: width.id, set: { description: 'Overall width' } }));
  ok(addConfigurationRow(editor, configurationsOf(editor.document, part)[0]!, 'Wide'));
  ok(setConfigurationOverride(editor, part, configurationsOf(editor.document, part)[0]!, 'Wide', width, '40'));
  return {
    doc: editor.document,
    width: width.id,
    height: params.find((p) => p.name === 'height')!.id,
    input: configurationsOf(editor.document, part)[0]!.input.id,
  };
}

function run(editor: Editor, commands: readonly EditorCommand[]) {
  editor.transaction('Edit', () => {
    for (const c of commands) ok(editor.dispatch(c));
    return { ok: true, label: 'Edit', changed: true };
  });
}

function host(designation?: string) {
  const ids = seededIds(53);
  const editor = new Editor(newDocument({ ids, name: 'Host' }), { ids });
  const part = ((editor.document.parts as Json[])[0] as Json).id as string;
  const c = component();
  if (designation !== undefined) {
    const own = structuredClone(c.doc);
    const root = (own.parts as Json[])[0] as Json;
    const value = {
      id: editor.newId('val'),
      def: { expr: { text: JSON.stringify(designation), grammar: 1, refs: {} } },
    };
    root.properties = { ...(root.properties as Json), designation: { type: 'text', value } };
    c.doc = own;
  }
  const embedded = embedDocument(c.doc, 'Block', editor.newId('lib'), {
    catalogue: { id: 'block', version: '1', policy: 'pinned' },
  });
  return { editor, part, embedded, ...c };
}

describe('Edit Component', () => {
  it("takes the host's parts' parameters in an override, as one list, a name two of them share refused", () => {
    const { editor, part, embedded, width } = host();
    // The host's Part 1 has pd 30 mm; a second part has pd and pe, so pd is two parts' and pe one's.
    ok(addParameter(editor, { part }, 'pd', 'length', '30'));
    const made = newAssemblyCommands(editor, 'Assembly 1', [part]);
    run(editor, made.commands);
    run(editor, insertComponentCommands(editor, embedded, { assembly: made.assembly }, []));
    const instance = String((rowsOf(assemblyOf(editor.document, made.assembly), 'instances')[1] as Json).id);
    const site: ComponentSite = { assembly: made.assembly, instance };
    const edit = readComponentEdit(editor.document, site)!;
    const resolved = (text: string) =>
      resolvedValues(editor.document, site, { ...edit, values: { [width]: text } })[width];
    expect(resolved('pd + 5')).toEqual({ ok: true, text: '35 mm' });
    // The panel's check takes what the fields resolve, and still refuses a name the host lacks.
    expect(editProblem(editor.document, site, { ...edit, values: { [width]: 'pd + 1' } })).toBeNull();
    expect(editProblem(editor.document, site, { ...edit, values: { [width]: 'zz' } })).toBe(
      'width: zz is not a parameter or named value here',
    );
    run(editor, componentEditCommands(editor.document, site, { ...edit, values: { [width]: 'pd + 5' } }));
    const row = rowsOf(assemblyOf(editor.document, made.assembly), 'instances')[1] as Json;
    const pd = parametersOf(editor.document, { part }).find((q) => q.name === 'pd')!;
    expect(((row.overrides as Json[])[0] as Json).value).toMatchObject({
      def: { expr: { text: 'pd + 5 mm', refs: { pd: { parameter: { id: pd.id } } } } },
    });
    expect(readDocument(editor.document).refused).toBe(false);

    const other = newDocument({ ids: seededIds(57), name: 'Other' });
    const second = structuredClone((other.parts as Json[])[0] as Json);
    second.id = editor.newId('part');
    second.name = 'Part 2';
    editor.store.replace({ ...editor.document, parts: [...(editor.document.parts as Json[]), second] } as Json);
    ok(addParameter(editor, { part: second.id as string }, 'pd', 'length', '1'));
    ok(addParameter(editor, { part: second.id as string }, 'pe', 'length', '7'));
    expect(resolved('pe')).toEqual({ ok: true, text: '7 mm' });
    // A shared name is said to be shared, by the parts that have it, not unknown.
    expect(resolved('pd')).toEqual({ ok: false, message: 'pd is in Part 1 and Part 2' });
    expect(editProblem(editor.document, site, { ...edit, values: { [width]: 'pd' } })).toBe(
      'width: pd is in Part 1 and Part 2',
    );
  });

  it('reads and writes an instance placement as translation and rotation angles', () => {
    const { editor, part, embedded } = host();
    const made = newAssemblyCommands(editor, 'Assembly 1', [part]);
    run(editor, made.commands);
    run(editor, insertComponentCommands(editor, embedded, { assembly: made.assembly }, []));
    const instance = String((rowsOf(assemblyOf(editor.document, made.assembly), 'instances')[1] as Json).id);
    const site: ComponentSite = { assembly: made.assembly, instance };
    const edit = readComponentEdit(editor.document, site)!;
    expect(edit.origin).toBe('catalog:block');
    expect(edit.placement).toEqual(ORIGIN);
    run(
      editor,
      componentEditCommands(editor.document, site, {
        ...edit,
        placement: { position: ['10', '0', '-5'], rotation: ['0', '0', '90'] },
      }),
    );
    const row = rowsOf(assemblyOf(editor.document, made.assembly), 'instances')[1] as Json;
    const placement = row.placement as { position: number[]; rotation: number[] };
    expect(placement.position).toEqual([10, 0, -5]);
    placement.rotation.forEach((v, i) => expect(v).toBeCloseTo([0, 0, Math.SQRT1_2, Math.SQRT1_2][i] as number, 9));
    expect(readComponentEdit(editor.document, site)?.placement).toEqual({
      position: ['10', '0', '-5'],
      rotation: ['0', '0', '90'],
    });
    // A field that does not read keeps the placement stored.
    const kept = componentEditCommands(editor.document, site, {
      ...edit,
      placement: { position: ['x', '0', '0'], rotation: ['0', '0', '0'] },
    });
    expect(((kept[0] as { set: Json }).set as Json).placement).toBeUndefined();
    expect(readDocument(editor.document).refused).toBe(false);
  });

  it('writes a derive placement into its frame, which the Derive panel keeps, and cuts', () => {
    const { editor, part, embedded } = host();
    run(editor, insertComponentCommands(editor, embedded, { part }, []));
    const feature = String(((((editor.document.parts as Json[])[0] as Json).timeline as Json[]).at(-1) as Json).id);
    const site: ComponentSite = { feature };
    const edit = readComponentEdit(editor.document, site)!;
    expect(edit.operation).toBe('new');
    expect(edit.placement).toEqual(ORIGIN);
    run(
      editor,
      componentEditCommands(editor.document, site, {
        ...edit,
        operation: 'cut',
        placement: { position: ['5', '2 * 3 mm', '0'], rotation: ['90', '0', '0'] },
      }),
    );
    const read = readComponentEdit(editor.document, site)!;
    expect(read.operation).toBe('cut');
    expect(read.placement).toEqual({ position: ['5', '2 * 3 mm', '0'], rotation: ['90', '0', '0'] });
    expect(readDocument(editor.document).refused).toBe(false);

    // The Derive panel reads the turned frame as angles, offers Cut, and writes the rotation back as it found it.
    const featureRow = (((editor.document.parts as Json[])[0] as Json).timeline as Json[]).at(-1) as Json;
    const form = readDerive(editor.document, part, featureRow.inputs as Json)!;
    expect(form.operation).toBe('cut');
    expect(form.angles).toEqual(['90', '0', '0']);
    expect(form.rotation).toBeUndefined();
    const target = newTarget(editor, part, 'Derive');
    const built = buildDerive(
      editor.document,
      { ...target, base: featureRow.inputs as Json },
      { ...form, x: '7' },
      new ValueSlots(() => editor.newId('val')),
    );
    if (!built.ok) throw new Error(built.message);
    const text = ((((built.inputs.frame as Json).fixed as Json).placement as Json).def as Json).expr as Json;
    expect(text.text).toBe('placement(vector(7 mm, 2 * 3 mm, 0 mm), rotate(vector(1, 0, 0), 90 deg))');
  });

  it("writes a derive's target bodies, with their names, and all bodies again for a new body", () => {
    const { editor, part, embedded } = host();
    run(editor, insertComponentCommands(editor, embedded, { part }, [], 'cut'));
    const feature = String(((((editor.document.parts as Json[])[0] as Json).timeline as Json[]).at(-1) as Json).id);
    const site: ComponentSite = { feature };
    const edit = readComponentEdit(editor.document, site)!;
    expect(edit.targets).toEqual([]);
    const plate = { reference: { entity: { id: ['plate'] } }, names: { plate: { kind: 'body' } }, label: 'Plate' };
    const [command] = componentEditCommands(editor.document, site, { ...edit, targets: [plate] }) as Json[];
    const operation = (command!.with as Json).operation as Json;
    expect(operation.targets).toEqual({ bodies: { set: [plate.reference] } });
    expect(command!.names).toEqual(plate.names);
    const [asNew] = componentEditCommands(editor.document, site, {
      ...edit,
      operation: 'new',
      targets: [plate],
    }) as Json[];
    expect(((asNew!.with as Json).operation as Json).targets).toEqual({ all: {} });
    expect(asNew!.names).toBeUndefined();
  });

  it('names a derive and an instance by the designation, and renames the derive with the size', () => {
    const { editor, part, embedded, width } = host('{width} wide block');
    run(editor, insertComponentCommands(editor, embedded, { part }, []));
    const row = () => (((editor.document.parts as Json[])[0] as Json).timeline as Json[]).at(-1) as Json;
    expect(row().name).toBe('20 wide block');
    const site: ComponentSite = { feature: String(row().id) };
    const edit = readComponentEdit(editor.document, site)!;
    run(editor, componentEditCommands(editor.document, site, { ...edit, values: { ...edit.values, [width]: '30' } }));
    expect(row().name).toBe('30 wide block');
    // A name of the user's own stays.
    run(editor, [{ type: 'renameFeature', feature: String(row().id), name: 'Spacer' }]);
    const again = readComponentEdit(editor.document, site)!;
    run(editor, componentEditCommands(editor.document, site, { ...again, values: { ...again.values, [width]: '35' } }));
    expect(row().name).toBe('Spacer');

    const asm = newAssemblyCommands(editor, 'Rig', []);
    run(editor, asm.commands);
    run(editor, insertComponentCommands(editor, embedded, { assembly: asm.assembly }, []));
    const a = assemblyOf(editor.document, asm.assembly)!;
    const instance = String(rowsOf(a, 'instances').at(-1)!.id);
    expect(instanceLabel(editor.document, a, instance)).toBe('20 wide block:1');
  });

  it("chooses a component's configuration row and turns it by angles in the Derive panel", () => {
    const { editor, part, embedded, input } = host();
    run(editor, insertComponentCommands(editor, embedded, { part }, []));
    const row = (((editor.document.parts as Json[])[0] as Json).timeline as Json[]).at(-1) as Json;
    const form = readDerive(editor.document, part, row.inputs as Json)!;
    expect(form.rows).toEqual({ [input]: null });
    expect(form.angles).toEqual(['0', '0', '0']);
    const target = { part, feature: String(row.id), base: row.inputs as Json };
    const built = buildDerive(
      editor.document,
      target,
      { ...form, rows: { [input]: 'Wide' }, angles: ['0', '90', '0'] },
      new ValueSlots(() => editor.newId('val')),
    );
    if (!built.ok) throw new Error(built.message);
    const overrides = built.inputs.overrides as Json[];
    expect(overrides.map((o) => ((o.value as Json).def as Json).expr)).toEqual([
      expect.objectContaining({ text: '"Wide"' }),
    ]);
    const text = ((((built.inputs.frame as Json).fixed as Json).placement as Json).def as Json).expr as Json;
    expect(text.text).toBe('placement(vector(0 mm, 0 mm, 0 mm), rotate(vector(0, 1, 0), 90 deg))');
    // Read back, the row and the angles are as chosen.
    run(editor, [{ type: 'replaceInput', feature: String(row.id), pointer: '', with: built.inputs }]);
    const stored = (((editor.document.parts as Json[])[0] as Json).timeline as Json[]).at(-1) as Json;
    const again = readDerive(editor.document, part, stored.inputs as Json)!;
    expect(again.rows).toEqual({ [input]: 'Wide' });
    expect(again.angles).toEqual(['0', '90', '0']);
  });

  it('names derives by the designation on every path: the panel, a second insertion, Duplicate, a size edit', () => {
    const { editor, part, embedded, input } = host('{width} wide block');
    run(editor, insertComponentCommands(editor, embedded, { part }, []));
    run(editor, insertComponentCommands(editor, embedded, { part }, []));
    const derives = () =>
      ((((editor.document.parts as Json[])[0] as Json).timeline as Json[]) ?? []).filter(
        (f) => f.type === 'core.derive',
      );
    expect(derives().map((f) => f.name)).toEqual(['20 wide block', '20 wide block']);

    // The Derive panel's new derive of the same component.
    const source = readDerive(editor.document, part, derives()[0]!.inputs as Json)!.source;
    const target = newTarget(editor, part, 'Derive');
    const form = { ...newDeriveForm(editor.document, part, editor.newId('inst')), source };
    const made = buildDerive(editor.document, target, form, new ValueSlots(() => editor.newId('val')));
    if (!made.ok) throw new Error(made.message);
    expect(writeFeature(editor, target, 'core.derive', made, 'Derive').ok).toBe(true);
    expect(derives().at(-1)!.name).toBe('20 wide block');

    // Duplicate keeps it.
    expect(duplicateDerive(editor, target.feature).ok).toBe(true);
    expect(derives().at(-1)!.name).toBe('20 wide block');

    // The panel's edit to the Wide row renames it, keeping what follows the designation.
    ok(editor.dispatch({ type: 'renameFeature', feature: target.feature, name: '20 wide block, left' }));
    const row = derives().find((f) => f.id === target.feature)!;
    const edit = { part, feature: target.feature, base: row.inputs as Json };
    const wide = buildDerive(
      editor.document,
      edit,
      { ...readDerive(editor.document, part, row.inputs as Json)!, rows: { [input]: 'Wide' } },
      new ValueSlots(() => editor.newId('val')),
    );
    if (!wide.ok) throw new Error(wide.message);
    expect(writeFeature(editor, edit, 'core.derive', wide, 'Derive').ok).toBe(true);
    expect(derives().find((f) => f.id === target.feature)!.name).toBe('40 wide block, left');
    expect(readDocument(editor.document).refused).toBe(false);
  });

  it('sets public values in the Derive panel as Edit Component does, keeping a stored override as it was', () => {
    const { editor, part, embedded, width, height } = host('{width} wide block');
    run(editor, insertComponentCommands(editor, embedded, { part }, []));
    const row = () => (((editor.document.parts as Json[])[0] as Json).timeline as Json[]).at(-1) as Json;
    const form = readDerive(editor.document, part, row().inputs as Json)!;
    const fields = formParameters(editor.document, form);
    expect(fields.params.map((p) => p.id)).toEqual([width, height]);
    expect(fields.values).toEqual({ [width]: '', [height]: '' });

    const target = { part, feature: String(row().id), base: row().inputs as Json };
    const built = buildDerive(
      editor.document,
      target,
      { ...form, values: { [width]: '25' } },
      new ValueSlots(() => editor.newId('val')),
    );
    if (!built.ok) throw new Error(built.message);
    expect(writeFeature(editor, target, 'core.derive', built, 'Derive').ok).toBe(true);
    expect(row().name).toBe('25 wide block');
    const again = readDerive(editor.document, part, row().inputs as Json)!;
    expect(again.values).toEqual({ [width]: '25 mm', [height]: '' });
    // Edit Component reads the same value.
    expect(readComponentEdit(editor.document, { feature: String(row().id) })!.values[width]).toBe('25 mm');

    // Written again unchanged, the override is the one stored, value id and all.
    const stored = (row().inputs as Json).overrides as Json[];
    const unchanged = buildDerive(
      editor.document,
      { part, feature: String(row().id), base: row().inputs as Json },
      again,
      new ValueSlots(() => editor.newId('val')),
    );
    if (!unchanged.ok) throw new Error(unchanged.message);
    expect(unchanged.inputs.overrides).toEqual(stored);
    expect(readDocument(editor.document).refused).toBe(false);
  });

  it('stands a derive on a picked plane, flipped and turned, and reads it back so', () => {
    const { editor, part, embedded } = host();
    run(editor, insertComponentCommands(editor, embedded, { part }, []));
    const row = () => (((editor.document.parts as Json[])[0] as Json).timeline as Json[]).at(-1) as Json;
    const form = readDerive(editor.document, part, row().inputs as Json)!;
    expect(form.place).toBeNull();
    const place = { reference: { standard: { name: 'xz' } }, names: {}, label: 'XZ plane' };
    const built = buildDerive(
      editor.document,
      { part, feature: String(row().id), base: row().inputs as Json },
      { ...form, place, flip: true, x: '5', y: '-2', z: '1', angles: ['0', '30', '0'] },
      new ValueSlots(() => editor.newId('val')),
    );
    if (!built.ok) throw new Error(built.message);
    const attach = (built.inputs.frame as Json).attach as Json;
    expect(attach.support).toEqual([place.reference]);
    run(editor, [{ type: 'replaceInput', feature: String(row().id), pointer: '', with: built.inputs }]);
    const again = readDerive(editor.document, part, row().inputs as Json)!;
    expect(again).toMatchObject({
      place: { reference: place.reference, label: 'XZ plane' },
      flip: true,
      x: '5',
      y: '-2',
      z: '1',
    });
    expect(again.angles).toEqual(['0', '30', '0']);
    expect(readDocument(editor.document).refused).toBe(false);
  });

  it('stands a derive on a plane in Edit Component, and puts it back in the part frame', () => {
    const { editor, part, embedded } = host();
    run(editor, insertComponentCommands(editor, embedded, { part }, []));
    const row = () => (((editor.document.parts as Json[])[0] as Json).timeline as Json[]).at(-1) as Json;
    const site: ComponentSite = { feature: String(row().id) };
    const edit = readComponentEdit(editor.document, site)!;
    expect(edit.place).toBeNull();
    const place = { reference: { standard: { name: 'yz' } }, names: {}, label: 'YZ plane' };
    const newId = (kind: string) => editor.newId(kind);
    run(
      editor,
      componentEditCommands(
        editor.document,
        site,
        { ...edit, place, flip: true, placement: { position: ['4', '5', '-1'], rotation: ['0', '45', '0'] } },
        newId,
      ),
    );
    expect(((row().inputs as Json).frame as Json).attach).toBeDefined();
    const placed = readComponentEdit(editor.document, site)!;
    expect(placed).toMatchObject({ place: { reference: place.reference }, flip: true });
    expect(placed.placement).toEqual({ position: ['4', '5', '-1'], rotation: ['0', '45', '0'] });
    expect(readDocument(editor.document).refused).toBe(false);
    run(editor, componentEditCommands(editor.document, site, { ...placed, place: null, flip: false }, newId));
    expect(((row().inputs as Json).frame as Json).fixed).toBeDefined();
    expect(readComponentEdit(editor.document, site)!.placement).toEqual({
      position: ['4', '5', '-1'],
      rotation: ['0', '45', '0'],
    });
  });

  it("reads a derive's operation set by a parameter, and keeps it until another is picked", () => {
    const { editor, part, embedded } = host();
    run(editor, insertComponentCommands(editor, embedded, { part }, []));
    ok(addParameter(editor, { part }, 'how', 'text', '"join"'));
    const how = parametersOf(editor.document, { part }).find((p) => p.name === 'how')!;
    const featureRow = () => (((editor.document.parts as Json[])[0] as Json).timeline as Json[]).at(-1) as Json;
    const feature = String(featureRow().id);
    const op = () => ((featureRow().inputs as Json).operation as Json).op as Json;
    ok(
      editor.dispatch({
        type: 'setValueDef',
        value: String(op().id),
        def: { expr: { text: 'how', grammar: 1, refs: { how: { parameter: { id: how.id } } } } },
      }),
    );
    const site: ComponentSite = { feature };
    const edit = readComponentEdit(editor.document, site)!;
    expect(edit).toMatchObject({ operation: 'join', operationBound: 'how' });
    run(editor, componentEditCommands(editor.document, site, edit));
    expect(((op().def as Json).expr as Json).text).toBe('how');
    run(editor, componentEditCommands(editor.document, site, { ...edit, operation: 'cut' }));
    expect(((op().def as Json).expr as Json).text).toBe('"cut"');
  });

  it('shows what each public parameter resolves to under the edit, and which are overridden', () => {
    const { editor, part, embedded, width, height, input } = host();
    run(editor, insertComponentCommands(editor, embedded, { part }, []));
    const feature = String(((((editor.document.parts as Json[])[0] as Json).timeline as Json[]).at(-1) as Json).id);
    const site: ComponentSite = { feature };
    const edit = readComponentEdit(editor.document, site)!;
    expect(edit.params.map((p) => [p.name, p.description])).toEqual([
      ['width', 'Overall width'],
      ['height', ''],
    ]);
    expect(resolvedValues(editor.document, site, edit)).toEqual({
      [width]: { ok: true, text: '20 mm' },
      [height]: { ok: true, text: '10 mm' },
    });
    // A value the insertion does not set has an empty field (the panel greys in what it resolves to), never the component's own text beside a row's value.
    expect(edit.values).toEqual({ [width]: '', [height]: '' });
    expect(defaults({ ...edit, values: { [width]: '30', [height]: '' } }).values).toEqual({
      [width]: '',
      [height]: '',
    });
    // The Wide row, then a typed width over it; the height follows.
    expect(resolvedValues(editor.document, site, { ...edit, rows: { [input]: 'Wide' } })).toMatchObject({
      [width]: { text: '40 mm' },
      [height]: { text: '20 mm' },
    });
    const typed = { ...edit, values: { ...edit.values, [width]: '30' } };
    expect(resolvedValues(editor.document, site, typed)).toMatchObject({
      [width]: { text: '30 mm' },
      [height]: { text: '15 mm' },
    });
    expect(isOverridden(typed, edit.params[0]!)).toBe(true);
    expect(isOverridden(edit, edit.params[0]!)).toBe(false);
    expect(
      resolvedValues(editor.document, site, { ...edit, values: { ...edit.values, [width]: '3 +' } })[width],
    ).toMatchObject({ ok: false });
  });
  it("binds the host's parameters in overrides and placements, on insert, on edit and in the Derive panel", () => {
    const { editor, part, embedded, width } = host();
    ok(addParameter(editor, { part }, 'gap', 'length', '3'));
    const gap = parametersOf(editor.document, { part }).find((p) => p.name === 'gap')!.id;
    const override = {
      value: { target: { parameter: { id: width } }, def: { expr: { text: 'gap * 10', grammar: 1, refs: {} } } },
    };
    run(editor, insertComponentCommands(editor, embedded, { part }, [override]));
    const derive = () => (((editor.document.parts as Json[])[0] as Json).timeline as Json[]).at(-1) as Json;
    const refsOf = (v: unknown) => ((v as Json).def as Json).expr as Json;
    expect(refsOf(((derive().inputs as Json).overrides as Json[])[0]!.value).refs).toEqual({
      gap: { parameter: { id: gap } },
    });
    const site: ComponentSite = { feature: String(derive().id) };
    const edit = readComponentEdit(editor.document, site)!;
    expect(edit.values[width]).toBe('gap * 10');
    // What the fields resolve to reads the host's parameters too.
    expect(resolvedValues(editor.document, site, edit)[width]).toEqual({ ok: true, text: '30 mm' });
    expect(
      resolvedValues(editor.document, site, { ...edit, values: { ...edit.values, [width]: 'gap' } })[width],
    ).toEqual({ ok: true, text: '3 mm' });
    expect(
      resolvedValues(editor.document, site, { ...edit, values: { ...edit.values, [width]: 'module' } })[width],
    ).toEqual({ ok: false, message: 'module is not a parameter or named value here' });

    // Unchanged, the override is kept as stored; a placement naming the parameter binds it.
    const stored = ((derive().inputs as Json).overrides as Json[])[0];
    run(
      editor,
      componentEditCommands(editor.document, site, {
        ...edit,
        placement: { position: ['gap', '0', '0'], rotation: ['0', '0', '0'] },
      }),
    );
    expect(((derive().inputs as Json).overrides as Json[])[0]).toEqual(stored);
    const placement = (((derive().inputs as Json).frame as Json).fixed as Json).placement;
    expect(refsOf(placement)).toMatchObject({
      text: 'placement(vector(gap, 0 mm, 0 mm), rotate(vector(0, 0, 1), 0 deg))',
      refs: { gap: { parameter: { id: gap } } },
    });

    // The Derive panel binds the name too.
    const form = readDerive(editor.document, part, derive().inputs as Json)!;
    const built = buildDerive(
      editor.document,
      { part, feature: String(derive().id), base: derive().inputs as Json },
      { ...form, y: 'gap * 2' },
      new ValueSlots(() => editor.newId('val'), derive().inputs as Json),
    );
    if (!built.ok) throw new Error(built.message);
    expect(refsOf(((built.inputs.frame as Json).fixed as Json).placement).refs).toEqual({
      gap: { parameter: { id: gap } },
    });
    run(editor, [{ type: 'replaceInput', feature: String(derive().id), pointer: '', with: built.inputs }]);
    expect(readDocument(editor.document).refused).toBe(false);
  });

  it('says in words, by the parameter, an override naming what the host does not have', () => {
    const { editor, part, embedded, width } = host();
    run(editor, insertComponentCommands(editor, embedded, { part }, []));
    const derive = () => (((editor.document.parts as Json[])[0] as Json).timeline as Json[]).at(-1) as Json;
    const site: ComponentSite = { feature: String(derive().id) };
    const edit = readComponentEdit(editor.document, site)!;
    expect(editProblem(editor.document, site, edit)).toBeNull();
    const unknown = { ...edit, values: { ...edit.values, [width]: 'zz * 2' } };
    expect(editProblem(editor.document, site, unknown)).toBe('width: zz is not a parameter or named value here');

    // The Derive panel refuses it the same way, naming no offset.
    const form = readDerive(editor.document, part, derive().inputs as Json)!;
    const built = buildDerive(
      editor.document,
      { part, feature: String(derive().id), base: derive().inputs as Json },
      { ...form, values: { ...form.values, [width]: 'zz * 2' } },
      new ValueSlots(() => editor.newId('val'), derive().inputs as Json),
    );
    expect(built).toMatchObject({ ok: false, message: 'width: zz is not a parameter or named value here' });
  });
});
