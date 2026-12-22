/**
 * Assemblies in the app, headless, on the real kernel: a document of two
 * parts becomes an assembly; the second part is inserted, joined to the
 * first by a revolute joint picked on their faces, driven, held in a
 * position and exploded, each edit with the pose its solve gives written
 * back; a part derives another; a part edited in the assembly's context
 * references the other part through a captured context; a hole goes
 * through both parts with one diameter, and the second part's hole follows
 * the first through automatic context updates, undone in one step.
 */
import { OcctKernel } from 'occt-wasm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeSet, newId, readDocument } from '@tweakcad/format';
import { seededIds, type Json } from '@tweakcad/editor';
import { EvaluationService } from '@tweakcad/worker/src/v2/service/service';
import { raycast } from '@tweakcad/worker/src/v2/service/testKit';
import type { Display, Placement } from '@tweakcad/worker/src/v2/service/types';
import { Docs } from '@tweakcad/worker/src/v2/assemblyDocs';
import { bootApp, type AppServiceClient, type AppServices } from '../services';
import { MemoryWorkingCopy } from '../storage/workingCopy';
import { newTarget, ValueSlots, writeFeature } from '../modeling/feature';
import {
  explodedRow,
  instanceRow,
  jointOriginRow,
  jointRow,
  newAssemblyCommands,
  positionRow,
  removeInstanceCommands,
  assemblyView,
  assemblyOf,
  rowsOf,
  type JointKind,
} from './assembly';
import { commitSolved } from './commit';
import { addParameter, parametersOf, setParameterText } from '../parameters';
import { followContextUpdates, inContextPick, contextsOf } from './contexts';
import { buildDerive, newDeriveForm } from './derive';
import {
  asBuiltOffset,
  componentAt,
  componentEnd,
  endFrame,
  fitEnds,
  jointCommands,
  jointFrame,
  axisPlace,
  jointEnd,
  newJointForm,
  jointsOf,
  originRefusal,
  readJoint,
  type JointEnd,
  type JointForm,
} from './joints';
import { exprText } from '../modeling/feature';
import { writeMultiHole } from './multiHole';
import { jointValues } from './pose';
import { editJoint, jointTimelineRows } from './jointActions';
import { activePartOf, assemblyDisplay, inContextOf, instanceIndex, openedPartOf, partsBeside, shownOf } from './focus';
import { activatePart, newPart, open } from './commands';
import { planeProblem, sketchOn } from '../modeling/commands';
import { externalPick } from '../modeling/externalPick';
import { sketchesOf } from '../modeling/profiles';
import { embedDocument, insertComponentCommands, overridesFrom, publicParameters } from './library';
import { Editor, saveDocument } from '@tweakcad/editor';
import { partOf, partView } from '../features';
import { setPartsVisible } from '../attributes';
import {
  addConfiguration,
  addConfigurationRow,
  configurationsOf,
  parametersOf,
  setConfigurationOverride,
} from '../parameters';
import { componentEditCommands, readComponentEdit } from './componentEdit';
import { importComponent } from './importComponent';
import { negatedRatio, newRelationForm, readRelation, relationCommands, reversed } from './relations';
import { buildHole, newHoleForm } from '../modeling/hole';
import { kindOf, pickFor, planarFrame } from '../modeling/picks';
import { pickBody } from '../modeling/BodyPanels';

let k: OcctKernel;
let service: EvaluationService;

beforeAll(async () => {
  k = await OcctKernel.init();
  service = new EvaluationService(k);
}, 60_000);

afterAll(() => {
  service.release();
  k.releaseAll();
});

function client(): AppServiceClient {
  return {
    init: () => Promise.resolve({ loadTimeMs: 0 }),
    evaluate: (doc) => Promise.resolve(service.evaluate(doc as Json)),
    pick: (target, options) => Promise.resolve(service.pick(target, options)),
    billOfMaterials: (assembly) => Promise.resolve(service.billOfMaterials(assembly)),
    exportFile: (format, scope, options) => Promise.resolve(service.exportFile(format, scope, options)),
    properties: (key) => Promise.resolve(service.properties(key)),
    measure: (kind, targets) => Promise.resolve(service.measure(kind, targets)),
    resolve: (record, scope) => Promise.resolve(service.resolve(record, scope)),
    externalCurves: (target, mode, frame, options) =>
      Promise.resolve(service.externalCurves(target, mode, frame, options)),
    neighbours: (key) => Promise.resolve(service.neighbours(key)),
    threadAt: (key) => Promise.resolve(service.threadAt(key)),
    updateContexts: (doc, requests, options) => Promise.resolve(service.updateContexts(doc as Json, requests, options)),
    assemblyFrames: (assembly, frames) => Promise.resolve(service.assemblyFrames(assembly, frames as Json[])),
  };
}

async function settled(s: AppServices): Promise<Display> {
  do await s.scheduler.whenIdle();
  while (s.scheduler.busy);
  const display = s.display.getState().display;
  if (!display) throw new Error('nothing shown');
  return display;
}

/** A document of two parts: a 60 × 40 × 10 base on the XY plane and a 40 × 10 × 6 arm, the base its root. */
function twoParts(): { doc: Json; base: string; arm: string; baseBox: string; armBox: string } {
  const d = new Docs(7);
  const base = d.part('Base');
  const baseBox = base.box('60 mm', '40 mm', '10 mm', [0, 0, 5]);
  const arm = d.part('Arm');
  const armBox = arm.box('40 mm', '10 mm', '6 mm', [0, 0, 3]);
  return { doc: d.document({ part: { id: base.id } }), base: base.id, arm: arm.id, baseBox, armBox };
}

async function boot(): Promise<{ s: AppServices } & ReturnType<typeof twoParts>> {
  const { services: s } = await bootApp({
    client: client(),
    workingCopy: new MemoryWorkingCopy(),
    localId: null,
    ids: seededIds(31),
    name: () => 'assembly',
  });
  const parts = twoParts();
  s.editor.store.replace(parts.doc);
  await settled(s);
  return { s, ...parts };
}

const asmOf = (s: AppServices) => ((s.editor.document.root as Json).assembly as Json).id as string;
const placements = (d: Display, assembly: string) =>
  (d.assemblies.find((a) => a.id === assembly)?.instances ?? []).map((i) => i.placement);
const near = (a: readonly number[], b: readonly number[], tol = 1e-6) =>
  a.every((v, i) => Math.abs(v - (b[i] as number)) <= tol);
const stored = (s: AppServices, instance: string) =>
  (((assemblyOf(s.editor.document, asmOf(s)) as Json).instances as Json[]).find((r) => r.id === instance) as Json)
    .placement as Placement;

/** `v` turned by the unit quaternion `q` ([x, y, z, w]). */
function turn(q: readonly number[], v: readonly number[]): number[] {
  const [x, y, z, w] = q as [number, number, number, number];
  const [a, b, c] = v as [number, number, number];
  const t = [2 * (y * c - z * b), 2 * (z * a - x * c), 2 * (x * b - y * a)] as [number, number, number];
  return [
    a + w * t[0] + (y * t[2] - z * t[1]),
    b + w * t[1] + (z * t[0] - x * t[2]),
    c + w * t[2] + (x * t[1] - y * t[0]),
  ];
}
const conjugate = (q: readonly number[]) => [-(q[0] as number), -(q[1] as number), -(q[2] as number), q[3] as number];

/** The components shown at `first` and `second`, as a joint made as built takes them. */
function componentsAt(s: AppServices, d: Display, assembly: string, first: number, second: number) {
  const [b, a] = [
    componentAt(s.editor.document, d, assembly, first),
    componentAt(s.editor.document, d, assembly, second),
  ];
  if (!a || !b) throw new Error('no components');
  return { first: b, second: a };
}

/**
 * A joint made as built on two picks, as the Joint panel wrote it before
 * the joint origin: the second pick's frame is the joint's, and the first
 * end is attached to its own pick with the offset that puts it there.
 */
async function pickedAsBuilt(s: AppServices, assembly: string, kind: JointKind, b: JointEnd, a: JointEnd) {
  const worked = await asBuiltOffset(s, assembly, { first: b, second: a });
  if (!worked.ok) throw new Error(worked.message);
  const aRow = jointOriginRow(s.editor, endFrame(s.editor, a));
  const bRow = jointOriginRow(s.editor, endFrame(s.editor, b, { placed: worked.built.offset }));
  const joint = jointRow(s.editor, kind, aRow.id as string, bRow.id as string);
  const commands = [
    { type: 'addAssemblyRow' as const, assembly, table: 'jointOrigins', row: aRow, names: { ...a.names, ...b.names } },
    { type: 'addAssemblyRow' as const, assembly, table: 'jointOrigins', row: bRow },
    { type: 'addAssemblyRow' as const, assembly, table: 'joints', row: joint },
  ];
  expect(await commitSolved(s, 'Joint', commands)).toEqual({ ok: true });
  return joint.id as string;
}

/** The face key of a part's definition hit by a ray. */
function faceOf(
  d: Display,
  part: string,
  origin: [number, number, number],
  direction: [number, number, number],
): number {
  const hit = raycast(d, d.parts[part] as number, origin, direction);
  if (!hit) throw new Error('no face there');
  return hit.key;
}

/** The first entity of `kind` on a part's definition whose measures `test` holds for. */
function entityOf(
  d: Display,
  part: string,
  kind: 'edge' | 'vertex',
  test: (m: { curve?: string; center?: number[]; midpoint?: number[]; point?: number[]; bbox?: number[][] }) => boolean,
): number {
  const definition = d.parts[part];
  const found = d.entities.find(
    (e) =>
      e?.kind === kind &&
      'definition' in e.scope &&
      e.scope.definition === definition &&
      test((service.properties(e.key)?.measures ?? {}) as Parameters<typeof test>[0]),
  );
  if (!found) throw new Error(`no such ${kind}`);
  return found.key;
}

/** A cylinder of a part draft: `radius` and `height` along z, centred on `at`. */
function cylinderIn(
  d: Docs,
  part: { add(f: Json): string },
  radius: string,
  height: string,
  at: [number, number, number],
  op: string,
) {
  return part.add(
    d.feature('core.primitive', {
      shape: { cylinder: { radius: d.val(radius), height: d.val(height) } },
      frame: d.fixedFrame(at),
      operation: { op: d.val(`"${op}"`), targets: { all: {} }, keepTools: d.flag(false) },
    }),
  );
}

/** Bore faces of a part: cylinders, with their centroid and radius. */
function bores(d: Display, part: string): { x: number; y: number; area: number }[] {
  const def = d.definitions[d.parts[part] as number];
  const out: { x: number; y: number; area: number }[] = [];
  for (const b of def?.bodies ?? []) {
    for (let i = 0; i + 2 < b.mesh.faces.length; i += 3) {
      const key = b.mesh.faces[i + 2] as number;
      const m = service.properties(key)?.measures as
        { surface?: string; centroid?: number[]; area?: number } | undefined;
      if (m?.surface === 'cylinder' && m.centroid)
        out.push({ x: m.centroid[0] as number, y: m.centroid[1] as number, area: m.area as number });
    }
  }
  return out;
}

/** Makes an assembly of the base (grounded), inserts the arm, and joins the arm's underside to the base's top by a revolute joint. */
async function hinged(
  s: AppServices,
  base: string,
  arm: string,
): Promise<{ assembly: string; armInstance: string; joint: string }> {
  const made = newAssemblyCommands(s.editor, 'Assembly 1', [base]);
  expect(await commitSolved(s, 'New Assembly', made.commands)).toEqual({ ok: true });
  const assembly = made.assembly;
  const row = instanceRow(
    s.editor,
    { part: { id: arm } },
    { placement: { position: [100, 0, 0], rotation: [0, 0, 0, 1] } },
  );
  expect(await commitSolved(s, 'Insert Arm', [{ type: 'addAssemblyRow', assembly, table: 'instances', row }])).toEqual({
    ok: true,
  });
  const d = await settled(s);
  const top = faceOf(d, base, [10, 5, 50], [0, 0, -1]);
  const under = faceOf(d, arm, [5, 2, -50], [0, 0, 1]);
  const a = await jointEnd(s, { key: top, instance: { assembly, index: 0 } }, 'Base:1');
  const b = await jointEnd(s, { key: under, instance: { assembly, index: 1 } }, 'Arm:1');
  if ('problem' in a || 'problem' in b) throw new Error('no joint end');
  const built = jointCommands(s.editor, assembly, { ...newJointForm(), kind: 'revolute', first: b, second: a });
  if (!built.ok) throw new Error(built.message);
  expect(await commitSolved(s, 'Joint', built.commands)).toEqual({ ok: true });
  return { assembly, armInstance: row.id as string, joint: built.joint };
}

describe('assemblies in the app', { timeout: 120_000 }, () => {
  it('makes an assembly, inserts a part, joins it and writes the solved pose back', async () => {
    const { s, base, arm } = await boot();
    const { assembly, armInstance, joint } = await hinged(s, base, arm);
    expect(shownOf(s.editor.document, null)).toEqual({ assembly });
    expect(activePartOf(s.editor.document, null)).toBeNull();
    const d = await settled(s);
    expect(d.pauses).toEqual([]);
    // The joint is in the assembly's timeline.
    expect(jointTimelineRows(s.editor.document, assembly, d).map((r) => [r.id, r.name, r.joint, r.status])).toEqual([
      [joint, 'Revolute 1', true, 'success'],
    ]);
    // The arm's underside sits on the base's top, centre on centre.
    const [, armAt] = placements(d, assembly);
    expect(near(armAt?.position ?? [], [0, 0, 10])).toBe(true);
    expect(near(stored(s, armInstance).position, [0, 0, 10])).toBe(true);
    const shown = d.assemblies[0];
    const frames = shown?.jointFrames[joint];
    expect(frames && jointValues(['rz'], frames.a, frames.b).rz).toBeCloseTo(0, 9);
    expect(jointsOf(s.editor.document, assembly, armInstance).map((j) => j.side)).toEqual(['b']);
    expect(readDocument(s.editor.document).refused).toBe(false);

    // Driving the joint turns the arm and stores the turn; one undo puts it back.
    expect(
      await commitSolved(s, 'Drive', [{ type: 'editAssemblyRow', row: joint, set: { state: { rz: 90 } } }]),
    ).toEqual({ ok: true });
    const turned = await settled(s);
    expect(near(placements(turned, assembly)[1]?.rotation ?? [], [0, 0, Math.SQRT1_2, Math.SQRT1_2], 1e-9)).toBe(true);
    expect(near(stored(s, armInstance).rotation, [0, 0, Math.SQRT1_2, Math.SQRT1_2], 1e-9)).toBe(true);
    s.editor.undo();
    expect(near(stored(s, armInstance).rotation, [0, 0, 0, 1])).toBe(true);
    s.editor.redo();

    // A position holds the turn; going back to 0 and then to the position turns the arm again, its state written back.
    const position = positionRow(s.editor, 'Open', (await settled(s)).assemblies[0]);
    expect(
      await commitSolved(s, 'Capture Position', [
        { type: 'addAssemblyRow', assembly, table: 'positions', row: position },
      ]),
    ).toEqual({ ok: true });
    expect(
      await commitSolved(s, 'Drive', [{ type: 'editAssemblyRow', row: joint, set: { state: { rz: 0 } } }]),
    ).toEqual({ ok: true });
    expect(
      await commitSolved(s, 'Position', [{ type: 'setActivePosition', assembly, position: position.id as string }]),
    ).toEqual({ ok: true });
    const held = await settled(s);
    expect(held.assemblies[0]?.activePosition).toBe(position.id);
    expect(
      ((((assemblyOf(s.editor.document, assembly) as Json).joints as Json[])[0] as Json).state as Json).rz,
    ).toBeCloseTo(90, 9);

    // An exploded view lifts the arm 50 mm; the pose itself stays.
    const exploded = explodedRow(s.editor, 'Exploded', [
      {
        instances: [armInstance],
        move: {
          id: s.editor.newId('val'),
          def: {
            expr: {
              text: 'placement(vector(0 mm, 0 mm, 50 mm), rotate(vector(0, 0, 1), 0 deg))',
              grammar: 1,
              refs: {},
            },
          },
        },
      },
    ]);
    expect(
      await commitSolved(s, 'Exploded View', [
        { type: 'addAssemblyRow', assembly, table: 'explodedViews', row: exploded },
      ]),
    ).toEqual({ ok: true });
    const view = await settled(s);
    expect(view.assemblies[0]?.exploded[exploded.id as string]?.[1]?.position[2]).toBeCloseTo(60, 9);
    expect(placements(view, assembly)[1]?.position[2]).toBeCloseTo(10, 9);
    expect(assemblyView(s.editor.document, assembly, view)?.instances.map((i) => i.label)).toEqual(['Base:1', 'Arm:1']);

    // Removing the arm takes its joint and joint origins with it.
    const removal = removeInstanceCommands(
      s.editor.document,
      assemblyOf(s.editor.document, assembly) as Json,
      armInstance,
    );
    expect(await commitSolved(s, 'Delete Arm:1', removal)).toEqual({ ok: true });
    const left = assemblyOf(s.editor.document, assembly) as Json;
    expect([
      (left.instances as Json[]).length,
      (left.joints as Json[]).length,
      (left.jointOrigins as Json[]).length,
    ]).toEqual([1, 0, 0]);
    expect(readDocument(s.editor.document).refused).toBe(false);
  });

  it('inserts a library component with a public parameter set, as an instance and derived into a part', async () => {
    const { s, base } = await boot();
    // A component: one part, a box whose width is a public parameter.
    const c = new Docs(9);
    const block = c.part('Block');
    const width = block.parameter('width', '20 mm');
    block.box(width, '10 mm', '10 mm', [0, 0, 5]);
    const component = c.document({ part: { id: block.id } });
    const params = publicParameters(component);
    expect(params.map((p) => [p.name, p.text, p.unit])).toEqual([['width', '20 mm', 'mm']]);
    const overrides = overridesFrom(params, { [width]: '30' });
    expect(overridesFrom(params, { [width]: '20 mm' })).toEqual([]);

    const made = newAssemblyCommands(s.editor, 'Assembly 1', [base]);
    expect(await commitSolved(s, 'New Assembly', made.commands)).toEqual({ ok: true });
    const embedded = embedDocument(component, 'Block', s.editor.newId('lib'), {
      catalogue: { id: 'block', version: '1', policy: 'pinned' },
    });
    expect(
      await commitSolved(
        s,
        'Insert Block',
        insertComponentCommands(s.editor, embedded, { assembly: made.assembly }, overrides),
      ),
    ).toEqual({ ok: true });
    // A second insertion of the same content reuses the library entry.
    expect(
      await commitSolved(s, 'Insert Block', insertComponentCommands(s.editor, embedded, { part: base }, overrides)),
    ).toEqual({ ok: true });
    expect((s.editor.document.library as Json[]).length).toBe(1);
    expect(readDocument(s.editor.document).refused).toBe(false);
    const d = await settled(s);
    expect(d.pauses).toEqual([]);
    const placed = d.assemblies[0]?.instances[1];
    const def = placed ? d.definitions[placed.definition] : undefined;
    const xs = Array.from(def?.bodies[0]?.mesh.positions ?? []).filter((_, i) => i % 3 === 0);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(30, 6);
    expect(d.definitions[d.parts[base] as number]?.bodies).toHaveLength(2);
  });

  it('edits an inserted component: its public values and configuration row, and the operation of a derive; imports one from a file', async () => {
    const { s, base } = await boot();
    // A component: a box whose width is public, with a configuration (its input made public) whose Wide row widens it.
    const c = new Docs(11);
    const block = c.part('Block');
    const width = block.parameter('width', '20 mm');
    block.box(width, '10 mm', '10 mm', [0, 0, 5]);
    const author = new Editor(c.document({ part: { id: block.id } }), { ids: seededIds(12) });
    expect(addConfiguration(author, block.id).ok).toBe(true);
    const input = parametersOf(author.document, { part: block.id }).find((p) => p.name === 'configuration')!;
    expect(author.dispatch({ type: 'editParameter', parameter: input.id, set: { public: true } }).ok).toBe(true);
    expect(addConfigurationRow(author, configurationsOf(author.document, block.id)[0]!, 'Wide').ok).toBe(true);
    const widthRow = parametersOf(author.document, { part: block.id }).find((p) => p.name === 'width')!;
    expect(
      setConfigurationOverride(
        author,
        block.id,
        configurationsOf(author.document, block.id)[0]!,
        'Wide',
        widthRow,
        '40',
      ).ok,
    ).toBe(true);
    const component = author.document;

    const made = newAssemblyCommands(s.editor, 'Assembly 1', [base]);
    expect(await commitSolved(s, 'New Assembly', made.commands)).toEqual({ ok: true });
    const embedded = embedDocument(component, 'Block', s.editor.newId('lib'), { local: {} });
    expect(
      await commitSolved(
        s,
        'Insert Block',
        insertComponentCommands(s.editor, embedded, { assembly: made.assembly }, []),
      ),
    ).toEqual({ ok: true });
    const instance = String((rowsOf(assemblyOf(s.editor.document, made.assembly), 'instances')[1] as Json).id);
    const site = { assembly: made.assembly, instance };
    const widthOf = async () => {
      const d = await settled(s);
      expect(d.pauses).toEqual([]);
      const placed = d.assemblies[0]?.instances[1];
      const xs = Array.from(
        (placed ? d.definitions[placed.definition] : undefined)?.bodies[0]?.mesh.positions ?? [],
      ).filter((_, i) => i % 3 === 0);
      return Math.round(Math.max(...xs) - Math.min(...xs));
    };
    expect(await widthOf()).toBe(20);

    const edit = readComponentEdit(s.editor.document, site)!;
    expect(edit.params.map((p) => p.name)).toEqual(['width']);
    // Nothing set for this insertion: the field is empty, and the panel greys in what the component gives.
    expect(edit.values).toEqual({ [width]: '' });
    expect(edit.configurations.map((x) => [x.input.name, x.options, x.own])).toEqual([
      ['configuration', ['Default', 'Wide'], 'Default'],
    ]);
    expect(edit.operation).toBeUndefined();

    // The Wide row, chosen by overriding the configuration's input.
    const wide = { ...edit, rows: { [input.id]: 'Wide' } };
    expect(await commitSolved(s, 'Edit Block:1', componentEditCommands(s.editor.document, site, wide))).toEqual({
      ok: true,
    });
    expect(await widthOf()).toBe(40);
    expect(readComponentEdit(s.editor.document, site)?.rows).toEqual({ [input.id]: 'Wide' });
    // A value of its own, with the component's own row again; undo goes back to Wide.
    const own = { ...edit, values: { [width]: '30' } };
    expect(await commitSolved(s, 'Edit Block:1', componentEditCommands(s.editor.document, site, own))).toEqual({
      ok: true,
    });
    expect(await widthOf()).toBe(30);
    expect(readComponentEdit(s.editor.document, site)?.values).toEqual({ [width]: '30 mm' });
    s.editor.undo();
    expect(await widthOf()).toBe(40);
    expect(readDocument(s.editor.document).refused).toBe(false);

    // Derived into the base part: Edit Component edits its overrides and operation.
    expect(
      await commitSolved(s, 'Insert Block', insertComponentCommands(s.editor, embedded, { part: base }, [])),
    ).toEqual({ ok: true });
    const derive = (partView(s.editor.document, base, null)?.features ?? []).find((f) => f.component)!;
    expect(derive.type).toBe('core.derive');
    const derived = readComponentEdit(s.editor.document, { feature: derive.id })!;
    expect(derived.operation).toBe('new');
    expect(
      await commitSolved(
        s,
        'Edit Block 1',
        componentEditCommands(
          s.editor.document,
          { feature: derive.id },
          { ...derived, operation: 'join', values: { [width]: '25' } },
        ),
      ),
    ).toEqual({ ok: true });
    expect(readComponentEdit(s.editor.document, { feature: derive.id })).toMatchObject({
      operation: 'join',
      values: { [width]: '25 mm' },
    });
    expect((await settled(s)).pauses).toEqual([]);

    // The component as a file, imported into the shown assembly: the same content reuses its library entry.
    const bytes = new TextEncoder().encode(saveDocument(component));
    expect(await importComponent(s, { name: 'block.cadjson', bytes })).toMatchObject({ ok: true, into: 'assembly' });
    expect(rowsOf(assemblyOf(s.editor.document, made.assembly), 'instances')).toHaveLength(3);
    expect((s.editor.document.library as Json[]).length).toBe(1);
    expect(await importComponent(s, { name: 'bad.cadjson', bytes: new TextEncoder().encode('{') })).toMatchObject({
      ok: false,
    });
    expect(readDocument(s.editor.document).refused).toBe(false);
  });

  it('derives one part from another', async () => {
    const { s, base, arm } = await boot();
    const target = newTarget(s.editor, base, 'Derive');
    const form = { ...newDeriveForm(s.editor.document, base, s.editor.newId('inst')), source: { part: arm }, z: '20' };
    const built = buildDerive(s.editor.document, target, form, new ValueSlots(() => s.editor.newId('val')));
    if (!built.ok) throw new Error(built.message);
    expect(writeFeature(s.editor, target, 'core.derive', built, 'Derive').ok).toBe(true);
    const d = await settled(s);
    expect(d.pauses).toEqual([]);
    expect(d.definitions[d.parts[base] as number]?.bodies).toHaveLength(2);
  });

  it('makes a part active in the assembly around it, and shows the whole design again', async () => {
    const { s, base, arm } = await boot();
    const { assembly, armInstance } = await hinged(s, base, arm);
    const focus = () => s.app.getState().focus;
    activatePart(s, arm);
    expect(focus()).toMatchObject({ part: arm, context: { assembly } });
    expect(JSON.stringify(focus())).toContain(armInstance);
    expect(shownOf(s.editor.document, focus())).toEqual({ assembly });
    activatePart(s, null);
    expect(focus()).toBeNull();
    // From a part opened on its own, the radio makes another part active in the document's root assembly.
    s.app.setState({ focus: { part: base } });
    activatePart(s, arm);
    expect(activePartOf(s.editor.document, focus())).toBe(arm);
    expect(shownOf(s.editor.document, focus())).toEqual({ assembly });
  });

  it('draws a new part edited in place before it has a body, so its first sketch opens', async () => {
    const { s, base, arm } = await boot();
    const { assembly } = await hinged(s, base, arm);
    expect(await newPart(s)).toEqual({ ok: true });
    const context = inContextOf(s.editor.document, s.app.getState().focus);
    const part = activePartOf(s.editor.document, s.app.getState().focus);
    if (!context || !part) throw new Error('not editing in place');
    expect(await sketchOn(s, { standard: 'xz' })).toEqual({ ok: true });
    const mode = s.app.getState().mode;
    if (mode.kind !== 'sketch') throw new Error('no sketch opened');
    const d = await settled(s);
    // The edited instance is drawn, with its sketch, so sketch mode finds the sketch's frame.
    const shownAssembly = assemblyDisplay(d, assembly);
    const index = instanceIndex(shownAssembly, context.at);
    expect(index).toBeGreaterThanOrEqual(0);
    const definition = d.definitions[shownAssembly?.instances[index]?.definition ?? -1];
    expect(definition?.sketches.map((sk) => sk.feature)).toEqual([mode.feature]);
    s.app.setState({ mode: { kind: 'model' } });
  });

  it('shows every part of a document whose root is a part, and makes one active with the rest faded around it', async () => {
    const { s, base, arm } = await boot();
    const doc = () => s.editor.document;
    const focus = () => s.app.getState().focus;
    // The whole design: the root part active, every other part drawn beside it.
    expect(partsBeside(doc(), focus())).toEqual({ parts: [arm], faded: false });
    activatePart(s, arm);
    expect(focus()).toEqual({ part: arm, design: true });
    expect(activePartOf(doc(), focus())).toBe(arm);
    expect(shownOf(doc(), focus())).toEqual({ part: arm });
    expect(partsBeside(doc(), focus())).toEqual({ parts: [base], faded: true });
    expect(openedPartOf(doc(), focus())).toBeNull();
    // Working in another part from the design keeps the design; the root part is the design with no focus.
    open(s, { part: base });
    expect(focus()).toBeNull();
    open(s, { part: arm });
    expect(focus()).toEqual({ part: arm, design: true });
    activatePart(s, null);
    expect(focus()).toBeNull();
    // A part opened on its own draws alone; the radio brings the design back.
    s.app.setState({ focus: { part: arm } });
    expect(partsBeside(doc(), focus())).toBeNull();
    expect(openedPartOf(doc(), focus())).toBe(arm);
    open(s, { part: base });
    expect(focus()).toBeNull();
    s.app.setState({ focus: { part: arm } });
    activatePart(s, base);
    expect(focus()).toEqual({ part: base, design: true });
  });

  it('exports every part of the design that is not hidden, and a part opened on its own alone', async () => {
    const { s, base, arm } = await boot();
    const triangles = (stl: Uint8Array) => new DataView(stl.buffer, stl.byteOffset).getUint32(80, true);
    const alone = async (part: string) => {
      s.app.setState({ focus: { part } });
      const n = triangles(await s.exportShown('stl'));
      s.app.setState({ focus: null });
      return n;
    };
    const baseOnly = await alone(base);
    const armOnly = await alone(arm);
    expect(triangles(await s.exportShown('stl'))).toBe(baseOnly + armOnly);
    activatePart(s, arm);
    expect(triangles(await s.exportShown('stl'))).toBe(baseOnly + armOnly);
    expect(await s.exportChoices()).toEqual({
      kind: 'design',
      name: expect.any(String),
      instances: 2,
      purchased: 0,
      reference: 0,
    });
    // The root part hidden: the design still exports the rest.
    activatePart(s, null);
    expect(setPartsVisible(s.editor, [base], false).ok).toBe(true);
    expect(triangles(await s.exportShown('stl'))).toBe(armOnly);
  });

  it('references another instance in context through a captured context', async () => {
    const { s, base, arm } = await boot();
    const { assembly } = await hinged(s, base, arm);
    s.app.setState({
      focus: {
        part: base,
        context: {
          assembly,
          at: {
            path: [
              { instance: { id: ((assemblyOf(s.editor.document, assembly) as Json).instances as Json[])[0]?.id } },
            ],
          },
        },
      },
    });
    expect(activePartOf(s.editor.document, s.app.getState().focus)).toBe(base);
    const d = await settled(s);
    const armTop = faceOf(d, arm, [5, 2, 50], [0, 0, -1]);
    const item = { key: armTop, instance: { assembly, index: 1 } };
    const picked = await inContextPick(s, item);
    expect(picked && 'reference' in picked && 'inContext' in picked.reference).toBe(true);
    const [context] = contextsOf(s.editor.document, base);
    expect((((context as Json).captured as Json).set as Json[]).length).toBe(1);
    expect(readDocument(s.editor.document).refused).toBe(false);
    expect(s.editor.store.undoLabel()).toBe('Capture Arm:1');

    // A sketch of the base on the arm's top face, through the context: its plane is where the arm's top stands.
    expect(await planeProblem(s, item)).toBeNull();
    expect(await sketchOn(s, item)).toEqual({ ok: true });
    const shown = await settled(s);
    expect(shown.pauses).toEqual([]);
    const sketch = sketchesOf(shown, base).at(-1);
    expect(sketch?.frame.origin[2]).toBeCloseTo(16, 9);
    expect(sketch?.frame.normal).toEqual([0, 0, 1]);
    s.app.setState({ mode: { kind: 'model' } });
  });

  it('puts a joint end on a threaded nut face at the hole axis, and on a round face on its axis', async () => {
    // A 30 × 30 × 10 block with a plain Ø8 bore up the Z axis, and a 13 × 13 × 6.8 nut with a modelled M8
    // tapped hole up its own Z axis: the thread cuts the nut's top face off-symmetric.
    const d = new Docs(9);
    const hole = (part: { add: (f: Json) => string }, top: number, thread: boolean) =>
      part.add(
        d.feature('core.hole', {
          placement: {
            frame: {
              attach: {
                support: [{ standard: { name: 'xy' } }],
                mode: d.val('"plane"'),
                offset: d.placementValue([0, 0, top]),
                flip: d.flag(false),
              },
            },
          },
          positions: [{ id: d.id('hp'), at: { at: { v: d.val('vector(0 mm, 0 mm, 0 mm)') } } }],
          kind: d.val('"simple"'),
          diameter: d.val('8 mm'),
          depth: { throughAll: {} },
          tip: { flat: {} },
          thread: thread
            ? {
                thread: {
                  standard: d.val('"ISO metric"'),
                  designation: d.val('"M8"'),
                  class: d.val('"6H"'),
                  modelled: d.flag(true),
                },
              }
            : { none: {} },
        }),
      );
    const block = d.part('Block');
    block.box('30 mm', '30 mm', '10 mm', [0, 0, 5]);
    hole(block, 10, false);
    const nut = d.part('Nut');
    nut.box('13 mm', '13 mm', '6.8 mm', [0, 0, 3.4]);
    hole(nut, 6.8, true);
    const { services: s } = await bootApp({
      client: client(),
      workingCopy: new MemoryWorkingCopy(),
      localId: null,
      ids: seededIds(33),
      name: () => 'nut',
    });
    s.editor.store.replace(d.document({ part: { id: block.id } }));
    let shown = await settled(s);
    expect(shown.pauses).toEqual([]);
    const made = newAssemblyCommands(s.editor, 'Assembly 1', [block.id]);
    expect(await commitSolved(s, 'New Assembly', made.commands)).toEqual({ ok: true });
    const assembly = made.assembly;
    const row = instanceRow(
      s.editor,
      { part: { id: nut.id } },
      { placement: { position: [40, 7, 3], rotation: [0, 0, 0, 1] } },
    );
    expect(
      await commitSolved(s, 'Insert Nut', [{ type: 'addAssemblyRow', assembly, table: 'instances', row }]),
    ).toEqual({ ok: true });
    shown = await settled(s);

    // The nut's top face: its area's centre is pulled off the axis by the thread, the joint end is not.
    const nutTop = faceOf(shown, nut.id, [5, 5, 50], [0, 0, -1]);
    const areaCentre = (await s.client.properties(nutTop))?.measures.centroid as number[];
    expect(Math.hypot(areaCentre[0] as number, areaCentre[1] as number)).toBeGreaterThan(0.01);
    const a = await jointEnd(s, { key: nutTop, instance: { assembly, index: 1 } }, 'Nut:1');
    if ('problem' in a) throw new Error(a.problem);
    // Attached at the face's centre, found again at each build: no point of the plane is stored.
    expect(a).toMatchObject({ mode: 'face' });
    expect(a.centre).toBeUndefined();

    // The block's bore: a round face, whose end lies on its axis.
    const bore = faceOf(shown, block.id, [0, 0, 5], [1, 0, 0]);
    expect((await s.client.properties(bore))?.measures.surface).toBe('cylinder');
    const b = await jointEnd(s, { key: bore, instance: { assembly, index: 0 } }, 'Block:1');
    if ('problem' in b) throw new Error(b.problem);
    expect(b).toMatchObject({ mode: 'axis', label: 'Axis of Block:1' });
    // The panel says where on its axis the end sits: the bore runs through the 10 mm block, the end at its middle.
    expect(await axisPlace(s, assembly, b)).toBe('At the middle of its face, 5 mm from each end');
    expect(await axisPlace(s, assembly, a)).toBeNull();

    // A cylindrical joint, the nut's top face on the bore's axis: the nut sits coaxial with the bore.
    const built = jointCommands(s.editor, assembly, { ...newJointForm(), kind: 'cylindrical', first: a, second: b });
    if (!built.ok) throw new Error(built.message);
    expect(await commitSolved(s, 'Joint', built.commands)).toEqual({ ok: true });
    shown = await settled(s);
    expect(shown.pauses).toEqual([]);
    const placed = stored(s, row.id as string).position;
    expect(placed[0]).toBeCloseTo(0, 6);
    expect(placed[1]).toBeCloseTo(0, 6);
    // Both ends read back as written.
    expect(readJoint(s.editor.document, shown, assembly, built.joint)).toMatchObject({
      kind: 'cylindrical',
      second: { mode: 'axis', index: 0 },
      first: { mode: 'face', index: 1 },
    });
    const back = readJoint(s.editor.document, shown, assembly, built.joint);
    if (!back?.second) throw new Error('not read back');
    expect(await axisPlace(s, assembly, back.second)).toBe('At the middle of its face, 5 mm from each end');

    // A click on the modelled thread itself, a flank face, a round patch of it or a helical edge, gives the thread's
    // axis at the thread's middle, wherever along it the click lands, as the bore's round face gives its middle.
    const nutDefinition = shown.parts[nut.id] as number;
    const threadPicks = async (kind: 'face' | 'edge', curve: string) => {
      const keys: number[] = [];
      for (const e of shown.entities) {
        if (e?.kind !== kind || !('definition' in e.scope) || e.scope.definition !== nutDefinition) continue;
        const m = (await s.client.properties(e.key))?.measures;
        if ((kind === 'face' ? m?.surface : m?.curve) !== curve) continue;
        // An edge between the thread's faces, away from the nut's top and bottom it ends on.
        const beside = kind === 'edge' ? ((await s.client.neighbours?.(e.key)) ?? []) : [];
        const surfaces = await Promise.all(beside.map(async (f) => (await s.client.properties(f))?.measures.surface));
        if (!surfaces.includes('plane')) keys.push(e.key);
      }
      if (keys.length < 2) throw new Error(`no ${curve} ${kind}s on the nut`);
      // The first and the last: two places along the thread.
      return [keys[0] as number, keys.at(-1) as number];
    };
    const nutZ = stored(s, row.id as string).position[2] as number;
    for (const [kind, curve] of [
      ['face', 'freeform'],
      ['face', 'cylinder'],
      ['edge', 'freeform'],
    ] as const) {
      for (const key of await threadPicks(kind, curve)) {
        const end = await jointEnd(s, { key, instance: { assembly, index: 1 } }, 'Nut:1');
        if ('problem' in end) throw new Error(end.problem);
        expect(end).toMatchObject({ mode: 'thread', label: 'Axis of Nut:1' });
        expect(await axisPlace(s, assembly, end)).toBe('At the middle of its thread, 3.4 mm from each end');
        const [frame] = (await s.client.assemblyFrames?.(assembly, [endFrame(s.editor, end)])) ?? [];
        if (!frame) throw new Error('the end does not resolve');
        // On the nut's axis, which the joint above put on the block's: x = y = 0, along z; at the middle of the
        // thread, which runs the nut's whole 6.8 mm (the joint turned the nut over, face to face).
        expect(frame.position[0]).toBeCloseTo(0, 6);
        expect(frame.position[1]).toBeCloseTo(0, 6);
        expect(Math.abs((frame.position[2] as number) - nutZ)).toBeCloseTo(3.4, 6);
        // Its z along the axis, either way: the z component of the frame's z is ±1.
        const [x, y] = frame.rotation as number[];
        expect(Math.abs(1 - 2 * ((x as number) ** 2 + (y as number) ** 2))).toBeCloseTo(1, 6);
      }
    }
    s.dispose();
  });

  it("gives a thread's axis from its edges after a later feature rebuilds the body, in a tapped hole and on a shaft", async () => {
    // A 30 � 20 � 20 block from x 0, a modelled M10 tapped hole 15 deep along +X from its x 0 face, then a plain �4 hole
    // down Z at x 25: the second cut makes the thread's edges anew. A �10 shaft along Z with a modelled M10 thread,
    // then a �16 head joined under it.
    const d = new Docs(9);
    const block = d.part('Block');
    block.box('30 mm', '20 mm', '20 mm', [15, 0, 0]);
    const drill = (frame: Json, at: string, diameter: string, depth: Json, thread: Json) =>
      block.add(
        d.feature('core.hole', {
          placement: { frame },
          positions: [{ id: d.id('hp'), at: { at: { v: d.val(at) } } }],
          kind: d.val('"simple"'),
          diameter: d.val(diameter),
          depth,
          tip: { flat: {} },
          thread,
        }),
      );
    const attach = (plane: string, top: number, flip: boolean) => ({
      attach: {
        support: [{ standard: { name: plane } }],
        mode: d.val('"plane"'),
        offset: d.placementValue([0, 0, top]),
        flip: d.flag(flip),
      },
    });
    drill(
      attach('yz', 0, true),
      'vector(0 mm, 0 mm, 0 mm)',
      '10 mm',
      { distance: { d: d.val('15 mm') } },
      {
        thread: {
          standard: d.val('"ISO metric"'),
          designation: d.val('"M10"'),
          class: d.val('"6H"'),
          modelled: d.flag(true),
        },
      },
    );
    drill(attach('xy', 10, false), 'vector(25 mm, 0 mm, 0 mm)', '4 mm', { throughAll: {} }, { none: {} });
    const screw = d.part('Screw');
    const cylinder = (radius: string, height: string, at: [number, number, number], op: string) =>
      screw.add(
        d.feature('core.primitive', {
          shape: { cylinder: { radius: d.val(radius), height: d.val(height) } },
          frame: d.fixedFrame(at),
          operation: { op: d.val(op), targets: { all: {} }, keepTools: d.flag(false) },
        }),
      );
    cylinder('5 mm', '20 mm', [0, 0, 0], '"new"');
    const { services: s } = await bootApp({
      client: client(),
      workingCopy: new MemoryWorkingCopy(),
      localId: null,
      ids: seededIds(35),
      name: () => 'threads',
    });
    s.editor.store.replace(d.document({ part: { id: block.id } }));
    let shown = await settled(s);
    const side = faceOf(shown, screw.id, [50, 0, 10], [-1, 0, 0]);
    const picked = await s.pick({ key: side });
    if (!picked || 'region' in picked) throw new Error('no side face');
    const doc = structuredClone(s.editor.document) as Json;
    const timeline = ((doc.parts as Json[]).find((p) => p.id === screw.id) as Json).timeline as Json[];
    timeline.push(
      d.feature('core.thread', {
        faces: makeSet([picked.reference]),
        standard: d.val('"ISO metric"'),
        designation: d.val('"M10"'),
        class: d.val('"6g"'),
        modelled: d.flag(true),
        length: { full: {} },
      }),
      d.feature('core.primitive', {
        shape: { cylinder: { radius: d.val('8 mm'), height: d.val('4 mm') } },
        frame: d.fixedFrame([0, 0, -12]),
        operation: { op: d.val('"join"'), targets: { all: {} }, keepTools: d.flag(false) },
      }),
    );
    s.editor.store.replace(doc);
    shown = await settled(s);
    expect(shown.pauses).toEqual([]);
    const made = newAssemblyCommands(s.editor, 'Assembly 1', [block.id, screw.id]);
    expect(await commitSolved(s, 'New Assembly', made.commands)).toEqual({ ok: true });
    shown = await settled(s);
    const { assembly } = made;

    // Edges on each thread, shown as made by the feature after it; each gives the thread's axis.
    const checked = new Set<string>();
    for (const [part, index, axis, centre] of [
      [block.id, 0, 0, [7.5, 0, 0]],
      [screw.id, 1, 2, [0, 0, 0]],
    ] as const) {
      const definition = shown.parts[part] as number;
      const last = ((partOf(s.editor.document, part) as Json).timeline as Json[]).at(-1)?.id;
      for (const curve of ['freeform', 'line'] as const) {
        let key: number | undefined;
        for (const e of shown.entities) {
          if (e?.kind !== 'edge' || !('definition' in e.scope) || e.scope.definition !== definition) continue;
          if (e.feature !== last || (await s.client.properties(e.key))?.measures.curve !== curve) continue;
          const names = (await s.pick({ key: e.key }))?.names as Json | undefined;
          if (!Object.values(names ?? {}).some((n) => String((n as Json).role).startsWith('flank'))) continue;
          // Between the thread's own faces, away from a flat face it ends on.
          const beside = (await s.client.neighbours?.(e.key)) ?? [];
          const flat = await Promise.all(
            beside.map(async (f) => (await s.client.properties(f))?.measures.surface === 'plane'),
          );
          if (!flat.includes(true)) key = e.key;
          if (key !== undefined) break;
        }
        if (key === undefined) throw new Error(`no ${curve} thread edge on ${part}`);
        const end = await jointEnd(s, { key, instance: { assembly, index } }, 'Part:1');
        if ('problem' in end) throw new Error(end.problem);
        expect(end).toMatchObject({ mode: 'thread', label: 'Axis of Part:1' });
        const [frame] = (await s.client.assemblyFrames?.(assembly, [endFrame(s.editor, end)])) ?? [];
        if (!frame) throw new Error('the end does not resolve');
        // In the part's own frame: on the thread's axis (the block's X axis, the shaft's Z axis), and along it.
        const placed = placements(shown, assembly)[index] as Placement;
        const back = (v: readonly number[]) => turn(conjugate(placed.rotation), v);
        const at = back(frame.position.map((v, i) => v - (placed.position[i] as number)));
        for (const i of [0, 1, 2]) expect(at[i]).toBeCloseTo(centre[i] as number, 6);
        const z = back(turn(frame.rotation, [0, 0, 1]));
        expect(Math.abs(z[axis] as number)).toBeCloseTo(1, 6);
        // The tapped hole's z points out of its entry, the x 0 face it was drilled from, so Face to face brings a screw in
        // through that face as a pick on the rim's circle does.
        if (part === block.id) expect(z[0]).toBeCloseTo(-1, 6);
        checked.add(`${part}:${curve}`);
      }
    }
    expect(checked.size).toBe(4);

    // An edge where the hole's thread meets the block's x 0 face: the end is where the axis meets that face, its z the
    // face's outward normal, as a plain bore's rim circle gives.
    const blockDefinition = shown.parts[block.id] as number;
    const mouth = faceOf(shown, block.id, [-10, 8, 8], [1, 0, 0]);
    let rim: number | undefined;
    for (const e of shown.entities) {
      if (e?.kind !== 'edge' || !('definition' in e.scope) || e.scope.definition !== blockDefinition) continue;
      const beside = (await s.client.neighbours?.(e.key)) ?? [];
      // A piece of the rim that is not an arc of the bore's circle (that one gives the circle's centre, the same point).
      if (!beside.includes(mouth) || (await s.client.properties(e.key))?.measures.curve === 'circle') continue;
      const names = (await s.pick({ key: e.key }))?.names as Json | undefined;
      if (Object.values(names ?? {}).some((n) => String((n as Json).role).startsWith('flank'))) rim = e.key;
      if (rim !== undefined) break;
    }
    if (rim === undefined) throw new Error('no edge where the thread meets the x 0 face');
    const end = await jointEnd(s, { key: rim, instance: { assembly, index: 0 } }, 'Block:1');
    if ('problem' in end) throw new Error(end.problem);
    expect(end).toMatchObject({ mode: 'threadEnd', label: 'Thread end of Block:1' });
    const [frame] = (await s.client.assemblyFrames?.(assembly, [endFrame(s.editor, end)])) ?? [];
    if (!frame) throw new Error('the end does not resolve');
    const placed = placements(shown, assembly)[0] as Placement;
    const back = (v: readonly number[]) => turn(conjugate(placed.rotation), v);
    const at = back(frame.position.map((v, i) => v - (placed.position[i] as number)));
    for (const i of [0, 1, 2]) expect(at[i]).toBeCloseTo(0, 6);
    const z = back(turn(frame.rotation, [0, 0, 1]));
    expect(z[0]).toBeCloseTo(-1, 6);
    s.dispose();
  });

  it("puts a joint end on the flat tip of a threaded shaft at its centre, which the build puts on the thread's axis", async () => {
    // A Ø10 × 20 shaft along Z, centred on the origin, a modelled M10 thread over its whole length: the thread runs out through
    // both ends and notches them, so the tip's area centre is off the axis.
    const d = new Docs(9);
    const screw = d.part('Screw');
    screw.add(
      d.feature('core.primitive', {
        shape: { cylinder: { radius: d.val('5 mm'), height: d.val('20 mm') } },
        frame: d.fixedFrame(),
        operation: { op: d.val('"new"'), targets: { all: {} }, keepTools: d.flag(false) },
      }),
    );
    const { services: s } = await bootApp({
      client: client(),
      workingCopy: new MemoryWorkingCopy(),
      localId: null,
      ids: seededIds(34),
      name: () => 'screw',
    });
    s.editor.store.replace(d.document({ part: { id: screw.id } }));
    let shown = await settled(s);
    const side = faceOf(shown, screw.id, [50, 0, 10], [-1, 0, 0]);
    const picked = await s.pick({ key: side });
    if (!picked || 'region' in picked) throw new Error('no side face');
    const doc = structuredClone(s.editor.document) as Json;
    const part = (doc.parts as Json[]).find((p) => p.id === screw.id) as Json;
    (part.timeline as Json[]).push(
      d.feature('core.thread', {
        faces: makeSet([picked.reference]),
        standard: d.val('"ISO metric"'),
        designation: d.val('"M10"'),
        class: d.val('"6g"'),
        modelled: d.flag(true),
        length: { full: {} },
      }),
    );
    s.editor.store.replace(doc);
    shown = await settled(s);
    expect(shown.pauses).toEqual([]);
    const made = newAssemblyCommands(s.editor, 'Assembly 1', [screw.id]);
    expect(await commitSolved(s, 'New Assembly', made.commands)).toEqual({ ok: true });
    shown = await settled(s);

    const tip = faceOf(shown, screw.id, [0.5, 0.5, 50], [0, 0, -1]);
    const areaCentre = (await s.client.properties(tip))?.measures.centroid as number[];
    expect(Math.hypot(areaCentre[0] as number, areaCentre[1] as number)).toBeGreaterThan(0.01);
    const end = await jointEnd(s, { key: tip, instance: { assembly: made.assembly, index: 0 } }, 'Screw:1');
    if ('problem' in end) throw new Error(end.problem);
    expect(end).toMatchObject({ mode: 'face', label: 'Face of Screw:1' });
    const [frame] = (await s.client.assemblyFrames?.(made.assembly, [endFrame(s.editor, end)])) ?? [];
    if (!frame) throw new Error('the end does not resolve');
    // On the axis, on the tip.
    expect(frame.position[0]).toBeCloseTo(0, 6);
    expect(frame.position[1]).toBeCloseTo(0, 6);
    expect(frame.position[2]).toBeCloseTo(10, 6);
    s.dispose();
  });

  it('opens Edit Joint on a document just opened once its parts are placed, the joint read back', async () => {
    const { s, base, arm, doc: plain } = await boot();
    const made = newAssemblyCommands(s.editor, 'Assembly 1', [base]);
    expect(await commitSolved(s, 'New Assembly', made.commands)).toEqual({ ok: true });
    const assembly = made.assembly;
    const row = instanceRow(
      s.editor,
      { part: { id: arm } },
      { placement: { position: [100, 0, 0], rotation: [0, 0, 0, 1] } },
    );
    expect(
      await commitSolved(s, 'Insert Arm', [{ type: 'addAssemblyRow', assembly, table: 'instances', row }]),
    ).toEqual({ ok: true });
    let d = await settled(s);
    const a = await jointEnd(
      s,
      { key: faceOf(d, base, [10, 5, 50], [0, 0, -1]), instance: { assembly, index: 0 } },
      'Base:1',
    );
    const b = await jointEnd(
      s,
      { key: faceOf(d, arm, [5, 2, -50], [0, 0, 1]), instance: { assembly, index: 1 } },
      'Arm:1',
    );
    if ('problem' in a || 'problem' in b) throw new Error('no joint end');
    const built = jointCommands(s.editor, assembly, { ...newJointForm(), kind: 'rigid', first: b, second: a });
    if (!built.ok) throw new Error(built.message);
    expect(await commitSolved(s, 'Joint', built.commands)).toEqual({ ok: true });
    const saved = structuredClone(s.editor.document);

    // Another document shown, as after a fresh start; then the saved one opens and its parts are being placed.
    s.editor.store.replace(plain);
    await settled(s);
    s.editor.store.replace(saved);
    expect(s.scheduler.busy).toBe(true);
    // Read now, the display shows no instance of the assembly to read the joint's ends against.
    expect(readJoint(s.editor.document, s.display.getState().display, assembly, built.joint)).toBeNull();
    editJoint(s, built.joint);
    expect(s.app.getState().panel).toBeNull();
    d = await settled(s);
    expect(s.app.getState().panel).toMatchObject({ kind: 'assembly.joint', from: built.joint });
    expect(readJoint(s.editor.document, d, assembly, built.joint)).toMatchObject({
      kind: 'rigid',
      second: { mode: 'face', index: 0 },
      first: { mode: 'face', index: 1 },
    });
    s.dispose();
  });

  it('joins two parts as built: nothing moves, the joint starts at 0, and it reads back and drives from there', async () => {
    const { s, base, arm } = await boot();
    const made = newAssemblyCommands(s.editor, 'Assembly 1', [base]);
    expect(await commitSolved(s, 'New Assembly', made.commands)).toEqual({ ok: true });
    const assembly = made.assembly;
    // The arm off to the side, raised and turned 30 degrees about z.
    const turn = Math.PI / 12;
    const where: Placement = { position: [100, 20, 30], rotation: [0, 0, Math.sin(turn), Math.cos(turn)] };
    const row = instanceRow(s.editor, { part: { id: arm } }, { placement: where });
    const insert = [{ type: 'addAssemblyRow' as const, assembly, table: 'instances', row }];
    expect(await commitSolved(s, 'Insert Arm', insert)).toEqual({ ok: true });
    let d = await settled(s);
    const top = faceOf(d, base, [10, 5, 50], [0, 0, -1]);
    // The two components, and the joint origin on the base's top.
    const origin = await jointEnd(s, { key: top, instance: { assembly, index: 0 } }, 'Base:1');
    if ('problem' in origin) throw new Error(origin.problem);
    const { first: b, second: a } = componentsAt(s, d, assembly, 1, 0);
    const worked = await asBuiltOffset(s, assembly, { first: b, second: a, origin });
    if (!worked.ok) throw new Error(worked.message);
    expect(worked.built.on).toBe('second');
    const form = {
      ...newJointForm(),
      kind: 'slider' as const,
      first: b,
      second: a,
      origin,
      asBuilt: true,
      built: worked.built,
    };
    // Until the offset is worked out for these picks, the joint is not ready; nor before its joint origin is picked.
    expect(jointCommands(s.editor, assembly, { ...form, built: { ...form.built, first: a } }).ok).toBe(false);
    expect(jointCommands(s.editor, assembly, { ...form, origin: null })).toEqual({
      ok: false,
      message: 'Click the joint origin: a face, an edge or a vertex of either component',
    });
    const built = jointCommands(s.editor, assembly, form);
    if (!built.ok) throw new Error(built.message);
    expect(await commitSolved(s, 'Joint', built.commands)).toEqual({ ok: true });
    d = await settled(s);
    expect(d.pauses).toEqual([]);
    const placed = stored(s, row.id as string);
    expect(near(placed.position, where.position)).toBe(true);
    expect(near(placed.rotation, where.rotation)).toBe(true);
    const joint = built.joint;
    expect(d.assemblies[0]?.joints[joint]?.tz).toBeCloseTo(0, 6);

    // Edit Joint reads it back as built; an unchanged edit writes the joint row only.
    const read = readJoint(s.editor.document, d, assembly, joint);
    expect(read).toMatchObject({
      kind: 'slider',
      asBuilt: true,
      first: { mode: 'instance', label: 'Arm:1' },
      second: { mode: 'instance', label: 'Base:1' },
      origin: { mode: 'face', label: 'Face of Base:1' },
    });
    const same = jointCommands(s.editor, assembly, read!);
    expect(same.ok && same.commands.map((c) => c.type)).toEqual(['editAssemblyRow']);

    // The slide runs along the base's top normal, from where the arm stood.
    const drive = [{ type: 'editAssemblyRow' as const, row: joint, set: { state: { tz: 10 } } }];
    expect(await commitSolved(s, 'Drive', drive)).toEqual({ ok: true });
    expect(near(stored(s, row.id as string).position, [100, 20, 40])).toBe(true);

    // Edit Joint keeps the value it is driven to, unchanged or with limits.
    for (const change of [{}, { limits: { tz: { min: '-20', max: '20' } } }]) {
      const again = readJoint(s.editor.document, await settled(s), assembly, joint);
      const edited = jointCommands(s.editor, assembly, { ...again!, ...change });
      if (!edited.ok) throw new Error(edited.message);
      expect(await commitSolved(s, 'Edit Joint', edited.commands)).toEqual({ ok: true });
      expect((await settled(s)).assemblies[0]?.joints[joint]?.tz).toBeCloseTo(10, 6);
      expect(near(stored(s, row.id as string).position, [100, 20, 40])).toBe(true);
    }
    // Another slide axis starts the value at 0 where the parts stand: the placed end is worked out again for it.
    const again = readJoint(s.editor.document, await settled(s), assembly, joint)!;
    const across = { ...again, slide: 'y' as const, limits: {} };
    expect(jointCommands(s.editor, assembly, across)).toEqual({
      ok: false,
      message: 'Working out where the parts stand',
    });
    const ends = { first: again.first!, second: again.second!, origin: again.origin };
    const reworked = await asBuiltOffset(s, assembly, ends, { joint, kind: 'slider', slide: 'y' });
    if (!reworked.ok) throw new Error(reworked.message);
    const turned = jointCommands(s.editor, assembly, { ...across, built: reworked.built });
    if (!turned.ok) throw new Error(turned.message);
    expect(await commitSolved(s, 'Edit Joint', turned.commands)).toEqual({ ok: true });
    expect((await settled(s)).assemblies[0]?.joints[joint]).toEqual({ ty: 0 });
    expect(near(stored(s, row.id as string).position, [100, 20, 40])).toBe(true);
    s.dispose();
  });

  it('reads back an as-built joint made on two picks whose first end is only shifted in its face, as a clip beside a rail end', async () => {
    const { s, base, arm } = await boot();
    const made = newAssemblyCommands(s.editor, 'Assembly 1', [base]);
    expect(await commitSolved(s, 'New Assembly', made.commands)).toEqual({ ok: true });
    const assembly = made.assembly;
    // The arm's top (6 mm up its part) level with the base's top (10 mm), off its centre: two parallel faces.
    const where: Placement = { position: [7, -3, 4], rotation: [0, 0, 0, 1] };
    const row = instanceRow(s.editor, { part: { id: arm } }, { placement: where });
    const insert = [{ type: 'addAssemblyRow' as const, assembly, table: 'instances', row }];
    expect(await commitSolved(s, 'Insert Arm', insert)).toEqual({ ok: true });
    let d = await settled(s);
    const top = faceOf(d, base, [-20, -15, 50], [0, 0, -1]);
    const armTop = faceOf(d, arm, [5, 2, 50], [0, 0, -1]);
    const a = await jointEnd(s, { key: top, instance: { assembly, index: 0 } }, 'Base:1');
    const b = await jointEnd(s, { key: armTop, instance: { assembly, index: 1 } }, 'Arm:1');
    if ('problem' in a || 'problem' in b) throw new Error('no joint end');
    const joint = await pickedAsBuilt(s, assembly, 'slider', b, a);
    d = await settled(s);
    expect(near(stored(s, row.id as string).position, where.position)).toBe(true);
    // Read on its components, its joint origin the second pick, whose frame is the joint's.
    const read = readJoint(s.editor.document, d, assembly, joint);
    expect(read).toMatchObject({
      kind: 'slider',
      asBuilt: true,
      first: { mode: 'instance', label: 'Arm:1' },
      second: { mode: 'instance', label: 'Base:1' },
      origin: { mode: 'face', label: 'Face of Base:1' },
    });
    const same = jointCommands(s.editor, assembly, read!);
    expect(same.ok && same.commands.map((c) => c.type)).toEqual(['editAssemblyRow']);
    s.dispose();
  });

  it("keeps a part joined to a pin's top face on the pin when an edit moves the pin", async () => {
    const d = new Docs(11);
    const plate = d.part('Plate');
    plate.box('60 mm', '40 mm', '10 mm', [0, 0, 5]);
    const pinFeature = plate.box('6 mm', '6 mm', '10 mm', [20, 5, 15], 'join');
    const arm = d.part('Arm');
    arm.box('10 mm', '10 mm', '4 mm', [0, 0, 2]);
    const { s } = await boot();
    s.editor.store.replace(d.document({ part: { id: plate.id } }));
    await settled(s);
    const made = newAssemblyCommands(s.editor, 'Assembly 1', [plate.id]);
    expect(await commitSolved(s, 'New Assembly', made.commands)).toEqual({ ok: true });
    const assembly = made.assembly;
    const row = instanceRow(
      s.editor,
      { part: { id: arm.id } },
      { placement: { position: [80, 0, 0], rotation: [0, 0, 0, 1] } },
    );
    const insert = [{ type: 'addAssemblyRow' as const, assembly, table: 'instances', row }];
    expect(await commitSolved(s, 'Insert Arm', insert)).toEqual({ ok: true });
    let shown = await settled(s);
    const pinTop = faceOf(shown, plate.id, [20, 5, 50], [0, 0, -1]);
    const under = faceOf(shown, arm.id, [0, 0, -50], [0, 0, 1]);
    const a = await jointEnd(s, { key: pinTop, instance: { assembly, index: 0 } }, 'Plate:1');
    const b = await jointEnd(s, { key: under, instance: { assembly, index: 1 } }, 'Arm:1');
    if ('problem' in a || 'problem' in b) throw new Error('no joint end');
    const built = jointCommands(s.editor, assembly, { ...newJointForm(), kind: 'revolute', first: b, second: a });
    if (!built.ok) throw new Error(built.message);
    expect(await commitSolved(s, 'Joint', built.commands)).toEqual({ ok: true });
    expect(near(stored(s, row.id as string).position, [20, 5, 20])).toBe(true);

    // The pin moves: the arm stays on its top face's centre.
    const feature = rowsOf(partOf(s.editor.document, plate.id), 'timeline').find((f) => f.id === pinFeature) as Json;
    const moved = (((feature.inputs as Json).frame as Json).fixed as Json).placement as Json;
    const def = {
      expr: { grammar: 1, refs: {}, text: 'placement(vector(-15 mm, 8 mm, 15 mm), rotate(vector(0, 0, 1), 0 deg))' },
    };
    expect(await commitSolved(s, 'Move pin', [{ type: 'setValueDef', value: moved.id as string, def }])).toEqual({
      ok: true,
    });
    shown = await settled(s);
    expect(shown.pauses).toEqual([]);
    expect(near(stored(s, row.id as string).position, [-15, 8, 20])).toBe(true);
    s.dispose();
  });

  it('joins a ball at its centre: a sphere face is a joint end, read back by Edit Joint', async () => {
    const d = new Docs(19);
    const plate = d.part('Plate');
    plate.box('60 mm', '40 mm', '10 mm', [0, 0, 5]);
    const head = d.part('Head');
    head.add(
      d.feature('core.primitive', {
        shape: { sphere: { radius: d.val('8 mm') } },
        frame: d.fixedFrame([0, 0, 0]),
        operation: { op: d.val('"new"'), targets: { all: {} }, keepTools: d.flag(false) },
      }),
    );
    const { s } = await boot();
    s.editor.store.replace(d.document({ part: { id: plate.id } }));
    await settled(s);
    const made = newAssemblyCommands(s.editor, 'Assembly 1', [plate.id]);
    expect(await commitSolved(s, 'New Assembly', made.commands)).toEqual({ ok: true });
    const assembly = made.assembly;
    const row = instanceRow(
      s.editor,
      { part: { id: head.id } },
      { placement: { position: [80, 0, 0], rotation: [0, 0, 0, 1] } },
    );
    const insert = [{ type: 'addAssemblyRow' as const, assembly, table: 'instances', row }];
    expect(await commitSolved(s, 'Insert Head', insert)).toEqual({ ok: true });
    const shown = await settled(s);
    const top = faceOf(shown, plate.id, [10, 5, 50], [0, 0, -1]);
    const ball = faceOf(shown, head.id, [0, 0, 50], [0, 0, -1]);
    // A sphere's poles, where only its seam meets, are no vertices to draw or pick.
    const headDefinition = shown.definitions[shown.parts[head.id] as number];
    expect(headDefinition?.bodies.flatMap((body) => [...body.mesh.vertices])).toEqual([]);
    // A pick the build could not find on its own is refused in the panel, not left to fail when the joint builds.
    const resolve = s.client.resolve.bind(s.client);
    s.client.resolve = async (record, scope) => {
      const found = await resolve(record, scope);
      return found.outcome === 'same' ? { outcome: 'same', keys: [...found.keys, ...found.keys] } : found;
    };
    expect(await jointEnd(s, { key: ball, instance: { assembly, index: 1 } }, 'Head:1')).toEqual({
      problem: 'That pick cannot be told apart from others; click another face, edge or vertex',
    });
    s.client.resolve = resolve;
    const a = await jointEnd(s, { key: top, instance: { assembly, index: 0 } }, 'Plate:1');
    const b = await jointEnd(s, { key: ball, instance: { assembly, index: 1 } }, 'Head:1');
    if ('problem' in a) throw new Error(a.problem);
    if ('problem' in b) throw new Error(b.problem);
    expect(b).toMatchObject({ mode: 'sphere', label: 'Centre of Head:1' });
    const built = jointCommands(s.editor, assembly, { ...newJointForm(), kind: 'ball', first: b, second: a });
    if (!built.ok) throw new Error(built.message);
    expect(await commitSolved(s, 'Joint', built.commands)).toEqual({ ok: true });
    const after = await settled(s);
    expect(after.pauses).toEqual([]);
    // The ball's centre on the centre of the plate's top.
    expect(near(stored(s, row.id as string).position, [0, 0, 10])).toBe(true);
    expect(readJoint(s.editor.document, after, assembly, built.joint)).toMatchObject({
      kind: 'ball',
      first: { mode: 'sphere' },
    });
    s.dispose();
  });

  it('joins at the centre of an arc: a boss whose rim an arm joined over it cuts open', async () => {
    const d = new Docs(13);
    const plate = d.part('Plate');
    plate.box('60 mm', '40 mm', '10 mm', [0, 0, 5]);
    // A boss of radius 5 on the plate's top, and an arm level with its top that runs out of it: its rim is an arc.
    cylinderIn(d, plate, '5 mm', '2 mm', [20, 5, 11], 'join');
    plate.box('4 mm', '20 mm', '2 mm', [20, 18, 11], 'join');
    const arm = d.part('Arm');
    arm.box('10 mm', '10 mm', '4 mm', [0, 0, 2]);
    const { s } = await boot();
    s.editor.store.replace(d.document({ part: { id: plate.id } }));
    await settled(s);
    const made = newAssemblyCommands(s.editor, 'Assembly 1', [plate.id]);
    expect(await commitSolved(s, 'New Assembly', made.commands)).toEqual({ ok: true });
    const assembly = made.assembly;
    const row = instanceRow(
      s.editor,
      { part: { id: arm.id } },
      { placement: { position: [80, 0, 0], rotation: [0, 0, 0, 1] } },
    );
    const insert = [{ type: 'addAssemblyRow' as const, assembly, table: 'instances', row }];
    expect(await commitSolved(s, 'Insert Arm', insert)).toEqual({ ok: true });
    const shown = await settled(s);
    const arc = entityOf(
      shown,
      plate.id,
      'edge',
      (m) => m.curve === 'circle' && !m.center && (m.bbox?.[0]?.[2] ?? 0) > 11,
    );
    const under = faceOf(shown, arm.id, [0, 0, -50], [0, 0, 1]);
    const a = await jointEnd(s, { key: arc, instance: { assembly, index: 0 } }, 'Plate:1');
    const b = await jointEnd(s, { key: under, instance: { assembly, index: 1 } }, 'Arm:1');
    if ('problem' in a || 'problem' in b) throw new Error('problem' in a ? a.problem : 'no second end');
    expect(a).toMatchObject({ mode: 'circle', label: 'Circle of Plate:1' });
    const built = jointCommands(s.editor, assembly, { ...newJointForm(), kind: 'revolute', first: b, second: a });
    if (!built.ok) throw new Error(built.message);
    expect(await commitSolved(s, 'Joint', built.commands)).toEqual({ ok: true });
    expect((await settled(s)).pauses).toEqual([]);
    expect(near(stored(s, row.id as string).position, [20, 5, 12])).toBe(true);
    s.dispose();
  });

  it("joins as built at a straight edge's midpoint, and stays on the edge when a parameter moves it", async () => {
    const d = new Docs(17);
    const plate = d.part('Plate');
    const len = plate.parameter('len', '60 mm');
    plate.box(len, '40 mm', '10 mm', [0, 0, 5]);
    const arm = d.part('Arm');
    arm.box('10 mm', '10 mm', '4 mm', [0, 0, 2]);
    const { s } = await boot();
    s.editor.store.replace(d.document({ part: { id: plate.id } }));
    await settled(s);
    const made = newAssemblyCommands(s.editor, 'Assembly 1', [plate.id]);
    expect(await commitSolved(s, 'New Assembly', made.commands)).toEqual({ ok: true });
    const assembly = made.assembly;
    // The arm on the plate's top, just past its +x end.
    const where: Placement = { position: [35, 0, 10], rotation: [0, 0, 0, 1] };
    const row = instanceRow(s.editor, { part: { id: arm.id } }, { placement: where });
    const insert = [{ type: 'addAssemblyRow' as const, assembly, table: 'instances', row }];
    expect(await commitSolved(s, 'Insert Arm', insert)).toEqual({ ok: true });
    let shown = await settled(s);
    const at = (p: number[] | undefined, q: number[]) => !!p && near(p, q);
    const end = entityOf(shown, plate.id, 'edge', (m) => m.curve === 'line' && at(m.midpoint, [30, 0, 10]));
    const origin = await jointEnd(s, { key: end, instance: { assembly, index: 0 } }, 'Plate:1');
    if ('problem' in origin) throw new Error(origin.problem);
    expect(origin).toMatchObject({ mode: 'edge', label: 'Midpoint of Plate:1' });
    // The joint origin on the first component: its end is attached to the edge, the arm's placed on it.
    const { first: b, second: a } = componentsAt(s, shown, assembly, 0, 1);
    const worked = await asBuiltOffset(s, assembly, { first: b, second: a, origin });
    if (!worked.ok) throw new Error(worked.message);
    expect(worked.built.on).toBe('first');
    const form = {
      ...newJointForm(),
      kind: 'revolute' as const,
      first: b,
      second: a,
      origin,
      asBuilt: true,
      built: worked.built,
    };
    const built = jointCommands(s.editor, assembly, form);
    if (!built.ok) throw new Error(built.message);
    expect(await commitSolved(s, 'Joint', built.commands)).toEqual({ ok: true });
    shown = await settled(s);
    expect(shown.pauses).toEqual([]);
    expect(near(stored(s, row.id as string).position, where.position)).toBe(true);
    expect(readJoint(s.editor.document, shown, assembly, built.joint)).toMatchObject({
      asBuilt: true,
      first: { mode: 'instance', label: 'Plate:1' },
      second: { mode: 'instance', label: 'Arm:1' },
      origin: { mode: 'edge' },
    });

    // The plate grows 10 mm each way: its end edge, and the arm on it, go 10 mm further out.
    const p = parametersOf(s.editor.document, { part: plate.id }).find((q) => q.name === 'len');
    expect(setParameterText(s.editor, { part: plate.id }, p!, '80 mm').ok).toBe(true);
    const [, followed] = placements(await settled(s), assembly);
    expect(near(followed?.position ?? [], [45, 0, 10])).toBe(true);
    s.dispose();
  });

  it('keeps the parts where they stand when the joint origin is picked again on the other component with the joint turned', async () => {
    const { s, base, arm } = await boot();
    const made = newAssemblyCommands(s.editor, 'Assembly 1', [base]);
    expect(await commitSolved(s, 'New Assembly', made.commands)).toEqual({ ok: true });
    const assembly = made.assembly;
    const row = instanceRow(
      s.editor,
      { part: { id: arm } },
      { placement: { position: [5, 3, 10], rotation: [0, 0, 0, 1] } },
    );
    const insert = [{ type: 'addAssemblyRow' as const, assembly, table: 'instances', row }];
    expect(await commitSolved(s, 'Insert Arm', insert)).toEqual({ ok: true });
    let d = await settled(s);
    const top = faceOf(d, base, [10, 5, 50], [0, 0, -1]);
    const under = () => faceOf(d, arm, [5, 2, -50], [0, 0, 1]);
    const origin = await jointEnd(s, { key: top, instance: { assembly, index: 0 } }, 'Base:1');
    if ('problem' in origin) throw new Error(origin.problem);
    const { first: b, second: a } = componentsAt(s, d, assembly, 1, 0);
    const worked = await asBuiltOffset(s, assembly, { first: b, second: a, origin });
    if (!worked.ok) throw new Error(worked.message);
    const built = jointCommands(s.editor, assembly, {
      ...newJointForm(),
      kind: 'revolute',
      first: b,
      second: a,
      origin,
      asBuilt: true,
      built: worked.built,
    });
    if (!built.ok) throw new Error(built.message);
    expect(await commitSolved(s, 'Joint', built.commands)).toEqual({ ok: true });
    const joint = built.joint;
    const drive = [{ type: 'editAssemblyRow' as const, row: joint, set: { state: { rz: -90 } } }];
    expect(await commitSolved(s, 'Drive', drive)).toEqual({ ok: true });
    d = await settled(s);
    const turned = stored(s, row.id as string);

    // Edit Joint: the joint origin picked again on the arm, as built, with the joint at -90 degrees.
    const read = readJoint(s.editor.document, d, assembly, joint);
    if (!read?.first || !read.second) throw new Error('not read back');
    const again = await jointEnd(s, { key: under(), instance: { assembly, index: 1 } }, 'Arm:1');
    if ('problem' in again) throw new Error(again.problem);
    const ends = { first: read.first, second: read.second, origin: again };
    const reworked = await asBuiltOffset(s, assembly, ends, { joint, kind: 'revolute' });
    if (!reworked.ok) throw new Error(reworked.message);
    expect(reworked.built.on).toBe('first');
    const edit = jointCommands(s.editor, assembly, { ...read, origin: again, built: reworked.built });
    if (!edit.ok) throw new Error(edit.message);
    expect(await commitSolved(s, 'Edit Joint', edit.commands)).toEqual({ ok: true });
    d = await settled(s);
    const kept = stored(s, row.id as string);
    expect(near(kept.position, turned.position)).toBe(true);
    expect(near(kept.rotation, turned.rotation)).toBe(true);
    expect(d.assemblies[0]?.joints[joint]?.rz).toBeCloseTo(-90, 6);
    s.dispose();
  });

  /** The base with the arm on its top, and the arm's corner over the base: a pin, and the base's top face. */
  async function pinOnBase() {
    const { s, base, arm } = await boot();
    const made = newAssemblyCommands(s.editor, 'Assembly 1', [base]);
    expect(await commitSolved(s, 'New Assembly', made.commands)).toEqual({ ok: true });
    const assembly = made.assembly;
    const at: Placement = { position: [10, 5, 10], rotation: [0, 0, 0, 1] };
    const row = instanceRow(s.editor, { part: { id: arm } }, { placement: at });
    const insert = [{ type: 'addAssemblyRow' as const, assembly, table: 'instances', row }];
    expect(await commitSolved(s, 'Insert Arm', insert)).toEqual({ ok: true });
    const d = await settled(s);
    const corner = entityOf(d, arm, 'vertex', (m) => !!m.point && near(m.point, [-20, -5, 0]));
    const pin = await jointEnd(s, { key: corner, instance: { assembly, index: 1 } }, 'Arm:1');
    const top = faceOf(d, base, [10, 5, 50], [0, 0, -1]);
    const face = await jointEnd(s, { key: top, instance: { assembly, index: 0 } }, 'Base:1');
    if ('problem' in pin) throw new Error(pin.problem);
    if ('problem' in face) throw new Error(face.problem);
    // Where the arm's corner stands now, in the assembly.
    const cornerAt = () => {
      const p = stored(s, row.id as string);
      return turn(p.rotation, [-20, -5, 0]).map((c, i) => c + (p.position[i] as number));
    };
    const drive = async (joint: string, rz: number) => {
      const set = [{ type: 'editAssemblyRow' as const, row: joint, set: { state: { rz } } }];
      expect(await commitSolved(s, 'Drive', set)).toEqual({ ok: true });
      return settled(s);
    };
    return { s, assembly, d, pin, face, cornerAt, drive, armRow: row.id as string };
  }

  it('turns a revolute made as built about its joint origin, picked on the first component (a pin)', async () => {
    const { s, assembly, d, pin, cornerAt, drive, armRow } = await pinOnBase();
    const { first, second } = componentsAt(s, d, assembly, 1, 0);
    // The joint origin lies on one of the two components, picked once they are.
    const plane: JointEnd = { mode: 'standard', supports: [], names: {}, index: null, label: 'XY plane' };
    expect(originRefusal(s.editor.document, d, assembly, { first, second }, plane, 'XY plane')).toBe(
      'XY plane is neither component: click a face, an edge or a vertex of Arm:1 or Base:1',
    );
    expect(originRefusal(s.editor.document, d, assembly, { first, second: null }, pin, 'Arm:1')).toBe(
      'Click the two components first, then the joint origin on either',
    );
    expect(originRefusal(s.editor.document, d, assembly, { first, second }, pin, 'Arm:1')).toBeNull();
    const worked = await asBuiltOffset(s, assembly, { first, second, origin: pin });
    if (!worked.ok) throw new Error(worked.message);
    expect(worked.built.on).toBe('first');
    const form = { ...newJointForm(), kind: 'revolute' as const, first, second, origin: pin, asBuilt: true };
    // The panel draws the joint's frame where the arm will turn: at the pin's corner, none before it is picked.
    expect(jointFrame(s.editor, assembly, { ...form, origin: null })).toBeNull();
    const [glyph] = (await s.client.assemblyFrames?.(assembly, [jointFrame(s.editor, assembly, form)])) ?? [];
    expect(near(glyph!.position, [-10, 0, 10])).toBe(true);
    const [placed] =
      (await s.client.assemblyFrames?.(assembly, [jointFrame(s.editor, assembly, { ...form, built: worked.built })])) ??
      [];
    expect(near(placed!.position, [-10, 0, 10])).toBe(true);
    const built = jointCommands(s.editor, assembly, { ...form, built: worked.built });
    if (!built.ok) throw new Error(built.message);
    expect(await commitSolved(s, 'Joint', built.commands)).toEqual({ ok: true });
    expect((await settled(s)).pauses).toEqual([]);
    // The arm's end is attached to the pin as it is; the base's is placed where the pin stands.
    const asm = assemblyOf(s.editor.document, assembly);
    const row = rowsOf(asm, 'joints').find((j) => j.id === built.joint) as Json;
    const frameOf = (end: unknown) =>
      rowsOf(asm, 'jointOrigins').find((o) => o.id === ((end as Json).origin as Json).id)?.frame as Json;
    expect(frameOf(row.b)).toMatchObject({ attach: {} });
    expect(frameOf(row.a)).toMatchObject({ fixed: {} });
    expect(near(cornerAt(), [-10, 0, 10])).toBe(true);
    // Driven, it turns about the pin, which stays where it is.
    await drive(built.joint, 90);
    expect(near(cornerAt(), [-10, 0, 10])).toBe(true);
    expect(near(turn(stored(s, armRow).rotation, [1, 0, 0]), [0, 1, 0])).toBe(true);
    s.dispose();
  });

  it('keeps an as-built joint made on two picks as it stands, and turns it about the pin once that is its joint origin', async () => {
    const { s, assembly, pin, face, cornerAt, drive } = await pinOnBase();
    // Made before the joint origin, pin first and face second: the face's centre is the axis.
    const joint = await pickedAsBuilt(s, assembly, 'revolute', pin, face);
    let d = await settled(s);
    const read = readJoint(s.editor.document, d, assembly, joint);
    if (!read?.first || !read.second) throw new Error('not read back');
    expect(read).toMatchObject({
      asBuilt: true,
      first: { mode: 'instance', label: 'Arm:1' },
      second: { mode: 'instance', label: 'Base:1' },
      origin: { mode: 'face', label: 'Face of Base:1' },
      built: { on: 'second' },
    });
    // The panel draws its frame at the face's centre, where it turns.
    const [glyph] = (await s.client.assemblyFrames?.(assembly, [jointFrame(s.editor, assembly, read)])) ?? [];
    expect(near(glyph!.position.slice(0, 2), [0, 0])).toBe(true);
    // Unchanged, an edit writes the joint row only, and it still turns about the face's centre at (0, 0).
    const same = jointCommands(s.editor, assembly, read);
    if (!same.ok) throw new Error(same.message);
    expect(same.commands.map((c) => c.type)).toEqual(['editAssemblyRow']);
    expect(await commitSolved(s, 'Edit Joint', same.commands)).toEqual({ ok: true });
    d = await drive(joint, 90);
    expect(near(cornerAt(), [0, -10, 10])).toBe(true);
    // The pin picked as its joint origin, at 90 degrees: nothing moves, and from there it turns about the pin.
    const turned = readJoint(s.editor.document, d, assembly, joint);
    if (!turned?.first || !turned.second) throw new Error('not read back');
    const ends = { first: turned.first, second: turned.second, origin: pin };
    const reworked = await asBuiltOffset(s, assembly, ends, { joint, kind: 'revolute' });
    if (!reworked.ok) throw new Error(reworked.message);
    const edit = jointCommands(s.editor, assembly, { ...turned, origin: pin, built: reworked.built });
    if (!edit.ok) throw new Error(edit.message);
    expect(await commitSolved(s, 'Edit Joint', edit.commands)).toEqual({ ok: true });
    d = await settled(s);
    expect(d.assemblies[0]?.joints[joint]?.rz).toBeCloseTo(90, 6);
    expect(near(cornerAt(), [0, -10, 10])).toBe(true);
    await drive(joint, 0);
    expect(near(cornerAt(), [0, -10, 10])).toBe(true);
    s.dispose();
  });

  /**
   * Three gears of one part on one axis, as in a clock's train: the first
   * grounded, the second 3 mm under it and the third 6 mm under it, all of
   * a `size` parameter, the box off its axis so its side faces' centres
   * move unevenly as it grows. The second is joined rigidly as built by
   * components; the third as built by picks (a side face of each), as
   * documents written before components were.
   */
  async function clockTrain() {
    const d = new Docs(19);
    const gear = d.part('Gear');
    const size = gear.parameter('size', '20 mm');
    gear.box(size, size, '3 mm', [5, 0, 1.5]);
    const { s } = await boot();
    s.editor.store.replace(d.document({ part: { id: gear.id } }));
    await settled(s);
    const made = newAssemblyCommands(s.editor, 'Assembly 1', [gear.id]);
    expect(await commitSolved(s, 'New Assembly', made.commands)).toEqual({ ok: true });
    const assembly = made.assembly;
    const rows = [-3, -6].map((z) =>
      instanceRow(s.editor, { part: { id: gear.id } }, { placement: { position: [0, 0, z], rotation: [0, 0, 0, 1] } }),
    );
    const insert = rows.map((row) => ({ type: 'addAssemblyRow' as const, assembly, table: 'instances', row }));
    expect(await commitSolved(s, 'Insert', insert)).toEqual({ ok: true });
    let shown = await settled(s);
    const side = faceOf(shown, gear.id, [50, 0, 1.5], [-1, 0, 0]);
    const front = faceOf(shown, gear.id, [5, -50, 1.5], [0, 1, 0]);
    const join = async (a: JointEnd | { problem: string }, b: JointEnd | { problem: string }) => {
      if ('problem' in a) throw new Error(a.problem);
      if ('problem' in b) throw new Error(b.problem);
      const worked = await asBuiltOffset(s, assembly, { first: b, second: a });
      if (!worked.ok) throw new Error(worked.message);
      const form = { ...newJointForm(), kind: 'rigid' as const, first: b, second: a, asBuilt: true };
      const built = jointCommands(s.editor, assembly, { ...form, built: worked.built });
      if (!built.ok) throw new Error(built.message);
      expect(await commitSolved(s, 'Joint', built.commands)).toEqual({ ok: true });
      shown = await settled(s);
      return built.joint;
    };
    const component = (index: number) =>
      componentEnd(s.editor.document, shown, { key: side, instance: { assembly, index } });
    const byComponents = await join(component(0), component(1));
    const byPicks = await join(
      await jointEnd(s, { key: side, instance: { assembly, index: 0 } }, 'Gear:1'),
      await jointEnd(s, { key: front, instance: { assembly, index: 2 } }, 'Gear:3'),
    );
    const grow = async (text: string) => {
      const p = parametersOf(s.editor.document, { part: gear.id }).find((q) => q.name === 'size');
      expect(setParameterText(s.editor, { part: gear.id }, p!, text).ok).toBe(true);
      return placements(await settled(s), assembly);
    };
    return { s, assembly, gear: gear.id, byComponents, byPicks, grow, shown: () => shown };
  }

  it('keeps two components joined rigidly as built where they stood when their faces move apart (clock: module 1 → 1.2)', async () => {
    const { s, assembly, byComponents, grow, shown } = await clockTrain();
    expect(shown().pauses).toEqual([]);
    const origins = rowsOf(assemblyOf(s.editor.document, assembly), 'jointOrigins');
    const joint = rowsOf(assemblyOf(s.editor.document, assembly), 'joints').find((j) => j.id === byComponents);
    const frameOf = (end: unknown) => origins.find((o) => o.id === ((end as Json).origin as Json).id)?.frame as Json;
    // Each end is a placement in its component's own coordinates: the first its origin, the second where that stands in it.
    expect(frameOf(joint?.a)).toMatchObject({ fixed: { instance: { path: [{ instance: {} }] } } });
    expect(exprText((frameOf(joint?.b).fixed as Json).placement)).toBe(
      'placement(vector(0 mm, 0 mm, 3 mm), rotate(vector(0, 0, 1), 0 deg))',
    );
    const [, second, third] = await grow('24 mm');
    expect(shown().pauses).toEqual([]);
    // The second gear stays on the axis, 3 mm under the first.
    expect(near(second?.position ?? [], [0, 0, -3])).toBe(true);
    expect(near(second?.rotation ?? [], [0, 0, 0, 1])).toBe(true);
    // The third, joined by picks, follows them as it always has: the first's side face 2 mm out along x, its own
    // front face 2 mm out along -y, so it comes 2 mm along each, off the axis.
    expect(near(third?.position ?? [], [2, 2, -6])).toBe(true);
    s.dispose();
  });

  it('turns a rigid joint made as built on picks into one on its components through Edit Joint, which nothing moves', async () => {
    const { s, assembly, byPicks, grow } = await clockTrain();
    const [, , before] = await grow('24 mm');
    let d = await settled(s);
    // The panel opens the joint on its components, asks for a joint origin when it is another kind as built, and
    // drops them for picks when it is not as built.
    const read = readJoint(s.editor.document, d, assembly, byPicks);
    if (!read) throw new Error('not read back');
    expect(read).toMatchObject({ kind: 'rigid', asBuilt: true, second: { mode: 'face' }, first: { mode: 'face' } });
    const opened = { ...read, ...fitEnds(s.editor.document, d, assembly, read, {}) };
    expect(opened).toMatchObject({
      second: { mode: 'instance', label: 'Gear:1' },
      first: { mode: 'instance', label: 'Gear:3' },
    });
    expect(fitEnds(s.editor.document, d, assembly, opened, { kind: 'revolute' })).toEqual({ kind: 'revolute' });
    expect(jointCommands(s.editor, assembly, { ...opened, kind: 'revolute' })).toMatchObject({
      ok: false,
      message: 'Click the joint origin: a face, an edge or a vertex of either component',
    });
    expect(fitEnds(s.editor.document, d, assembly, opened, { asBuilt: false })).toEqual({
      asBuilt: false,
      first: null,
      second: null,
    });
    if (!opened.first || !opened.second) throw new Error('no components');
    const ends = { first: opened.first, second: opened.second };
    const worked = await asBuiltOffset(s, assembly, ends, { joint: byPicks, kind: 'rigid' });
    if (!worked.ok) throw new Error(worked.message);
    const edit = jointCommands(s.editor, assembly, { ...opened, built: worked.built });
    if (!edit.ok) throw new Error(edit.message);
    expect(await commitSolved(s, 'Edit Joint', edit.commands)).toEqual({ ok: true });
    d = await settled(s);
    expect(d.pauses).toEqual([]);
    const [, , after] = placements(d, assembly);
    expect(near(after?.position ?? [], before?.position ?? [])).toBe(true);
    expect(near(after?.rotation ?? [], before?.rotation ?? [])).toBe(true);
    // It reads back on its components; an unchanged edit rewrites the joint row only.
    const again = readJoint(s.editor.document, d, assembly, byPicks);
    expect(again).toMatchObject({
      kind: 'rigid',
      asBuilt: true,
      second: { mode: 'instance' },
      first: { mode: 'instance' },
    });
    const same = jointCommands(s.editor, assembly, again!);
    expect(same.ok && same.commands.map((c) => c.type)).toEqual(['editAssemblyRow']);
    // From now on its faces moving leaves it where it stands.
    const [, , kept] = await grow('20 mm');
    expect(near(kept?.position ?? [], before?.position ?? [])).toBe(true);
    s.dispose();
  });

  it("moves a joint along its frame's x and y, and slides a slider along the axis it names", async () => {
    const { s, base, arm } = await boot();
    const { assembly, armInstance, joint } = await hinged(s, base, arm);
    let d = await settled(s);
    const read = readJoint(s.editor.document, d, assembly, joint);
    if (!read) throw new Error('not read');
    expect(read).toMatchObject({ offsetX: '0', offsetY: '0', slide: 'z' });
    const start = stored(s, armInstance).position;

    // Offsets X and Y shift the first end's frame within the base's top face.
    const shifted = jointCommands(s.editor, assembly, { ...read, offsetX: '7', offsetY: '-3' });
    if (!shifted.ok) throw new Error(shifted.message);
    expect(await commitSolved(s, 'Edit Joint', shifted.commands)).toEqual({ ok: true });
    d = await settled(s);
    expect(d.pauses).toEqual([]);
    expect(near(stored(s, armInstance).position, [start[0] + 7, start[1] - 3, start[2]])).toBe(true);
    const again = readJoint(s.editor.document, d, assembly, joint);
    expect(again).toMatchObject({ offsetX: '7', offsetY: '-3', offset: '0', angle: '0' });
    expect(jointCommands(s.editor, assembly, { ...again!, offsetY: '2 deg' })).toEqual({
      ok: false,
      message: 'Offset Y: a length is needed here, not an angle',
    });

    // A face end kept at a fixed point of its plane adds the offsets to that point, and reads them back apart.
    const centred = { ...again!.second!, centre: [12.5, -4] as [number, number] };
    const frame = endFrame(s.editor, centred, {
      offsetX: { text: '3 mm', refs: {} },
      offset: { text: '1 mm', refs: {} },
    });
    const text = ((frame.attach as Json).offset as Json).def as Json;
    expect((text.expr as Json).text).toBe(
      'placement(vector(12.5 mm + 3 mm, -4 mm, 1 mm), rotate(vector(0, 0, 1), 0 deg))',
    );
    const kept = structuredClone(s.editor.document);
    const origin = rowsOf(assemblyOf(kept, assembly), 'jointOrigins').find(
      (o) => o.id === again!.editing?.second,
    ) as Json;
    origin.frame = frame;
    expect(readJoint(kept, d, assembly, joint)).toMatchObject({
      second: { centre: [12.5, -4] },
      offsetX: '3',
      offsetY: '0',
      offset: '1',
    });

    // A slider along x: its one freedom is tx, its limits and state are keyed by it.
    const slider = jointCommands(s.editor, assembly, {
      ...again!,
      kind: 'slider',
      slide: 'x',
      limits: { tx: { min: '0', max: '20' } },
    });
    if (!slider.ok) throw new Error(slider.message);
    expect(await commitSolved(s, 'Edit Joint', slider.commands)).toEqual({ ok: true });
    const row = () => rowsOf(assemblyOf(s.editor.document, assembly), 'joints').find((j) => j.id === joint) as Json;
    expect(row()).toMatchObject({ kind: 'slider', slide: 'x', state: {} });
    expect(Object.keys(row().limits as Json)).toEqual(['tx']);
    const drive = { type: 'editAssemblyRow' as const, row: joint, set: { state: { tx: 4 } } };
    expect(await commitSolved(s, 'Drive', [drive])).toEqual({ ok: true });
    d = await settled(s);
    expect(d.pauses).toEqual([]);
    expect(near(stored(s, armInstance).position, [start[0] + 11, start[1] - 3, start[2]])).toBe(true);
    expect(readJoint(s.editor.document, d, assembly, joint)).toMatchObject({
      kind: 'slider',
      slide: 'x',
      limits: { tx: { min: '0', max: '20' } },
    });

    // Back to z: the slide is left out of the row, and the state starts afresh.
    const z = jointCommands(s.editor, assembly, {
      ...readJoint(s.editor.document, d, assembly, joint)!,
      slide: 'z',
      limits: {},
    });
    if (!z.ok) throw new Error(z.message);
    expect(await commitSolved(s, 'Edit Joint', z.commands)).toEqual({ ok: true });
    expect(row().slide).toBeUndefined();
    // The solve writes where the new freedom stands: at 0, the x slide's 4 mm dropped.
    expect(row().state).toEqual({ tz: 0 });
    expect(readDocument(s.editor.document).refused).toBe(false);
    s.dispose();
  });

  it('moves the first pick relative to the second: its turn, its offsets and its flip', async () => {
    const { s, base, arm } = await boot();
    // Component 1 the arm's underside, Component 2 the base's top.
    const { assembly, armInstance, joint } = await hinged(s, base, arm);
    let d = await settled(s);
    const asm = () => assemblyOf(s.editor.document, assembly) as Json;
    const row = () => rowsOf(asm(), 'joints').find((j) => j.id === joint) as Json;
    const origin = (side: 'a' | 'b') =>
      rowsOf(asm(), 'jointOrigins').find((o) => o.id === ((row()[side] as Json).origin as Json).id) as Json;
    const flipOf = (side: 'a' | 'b') => exprText(((origin(side).frame as Json).attach as Json).flip);
    // The first pick is the joint's `b`, the end its values move, and carries the flip; the second is `a`.
    expect(flipOf('b')).toBe('true');
    expect(flipOf('a')).toBe('false');
    const read = readJoint(s.editor.document, d, assembly, joint);
    if (!read) throw new Error('not read');
    expect(read).toMatchObject({ first: { label: 'Face of Arm:1' }, second: { label: 'Face of Base:1' }, flip: true });

    // +30° turns the first pick 30° counter-clockwise about the second's normal (+z).
    const drive = [{ type: 'editAssemblyRow' as const, row: joint, set: { state: { rz: 30 } } }];
    expect(await commitSolved(s, 'Drive', drive)).toEqual({ ok: true });
    const half = (15 * Math.PI) / 180;
    expect(near(stored(s, armInstance).rotation, [0, 0, Math.sin(half), Math.cos(half)], 1e-9)).toBe(true);
    expect(await commitSolved(s, 'Drive', [{ ...drive[0]!, set: { state: { rz: 0 } } }])).toEqual({ ok: true });
    d = await settled(s);

    // Offset X moves the first pick +x along the second's frame.
    const start = stored(s, armInstance).position;
    const shifted = jointCommands(s.editor, assembly, {
      ...readJoint(s.editor.document, d, assembly, joint)!,
      offsetX: '7',
    });
    if (!shifted.ok) throw new Error(shifted.message);
    expect(await commitSolved(s, 'Edit Joint', shifted.commands)).toEqual({ ok: true });
    expect(near(stored(s, armInstance).position, [start[0] + 7, start[1], start[2]])).toBe(true);
    d = await settled(s);

    // Face to face off: the first pick is no longer turned to face the second, so the arm turns over.
    const flat = jointCommands(s.editor, assembly, {
      ...readJoint(s.editor.document, d, assembly, joint)!,
      flip: false,
    });
    if (!flat.ok) throw new Error(flat.message);
    expect(await commitSolved(s, 'Edit Joint', flat.commands)).toEqual({ ok: true });
    expect(flipOf('b')).toBe('false');
    expect(Math.abs(stored(s, armInstance).rotation[3])).toBeLessThan(1e-9);
    s.dispose();
  });

  it("slides a pin-slot's pin along the slot axis chosen, x or y of the second component, x when none is stored", async () => {
    const { s, base, arm } = await boot();
    const { assembly, armInstance, joint } = await hinged(s, base, arm);
    const row = () => rowsOf(assemblyOf(s.editor.document, assembly), 'joints').find((j) => j.id === joint) as Json;
    const start = stored(s, armInstance).position;
    const edit = async (patch: Partial<JointForm>) => {
      const d = await settled(s);
      const built = jointCommands(s.editor, assembly, {
        ...readJoint(s.editor.document, d, assembly, joint)!,
        ...patch,
      });
      if (!built.ok) throw new Error(built.message);
      expect(await commitSolved(s, 'Edit Joint', built.commands)).toEqual({ ok: true });
    };
    const drive = async (state: Record<string, number>) =>
      expect(await commitSolved(s, 'Drive', [{ type: 'editAssemblyRow', row: joint, set: { state } }])).toEqual({
        ok: true,
      });

    // A pin-slot with no slide stored, as every one written before the choice: its slot runs along x.
    await edit({ kind: 'pinSlot', slide: 'x' });
    expect(row().slide).toBeUndefined();
    expect(readJoint(s.editor.document, await settled(s), assembly, joint)).toMatchObject({ slide: 'x' });
    await drive({ tx: 5, rz: 0 });
    expect(near(stored(s, armInstance).position, [start[0] + 5, start[1], start[2]])).toBe(true);

    // Slide Y: the slot runs along the base's y, and the pin's slide is ty.
    await edit({ slide: 'y' });
    expect(row().slide).toBe('y');
    expect(readJoint(s.editor.document, await settled(s), assembly, joint)).toMatchObject({ slide: 'y' });
    await drive({ ty: 5, rz: 0 });
    expect(near(stored(s, armInstance).position, [start[0], start[1] + 5, start[2]])).toBe(true);

    // Back to X: the stored choice is taken off, the default again.
    await edit({ slide: 'x' });
    expect(row().slide).toBeUndefined();
    s.dispose();
  });

  it("edits a joint's offset, kind and second end after it is made", async () => {
    const { s, base, arm } = await boot();
    const { assembly, armInstance, joint } = await hinged(s, base, arm);
    const origins = () => rowsOf(assemblyOf(s.editor.document, assembly), 'jointOrigins').length;
    let d = await settled(s);
    const read = readJoint(s.editor.document, d, assembly, joint);
    expect(read).toMatchObject({
      kind: 'revolute',
      flip: true,
      offset: '0',
      angle: '0',
      second: { mode: 'face', index: 0 },
      first: { mode: 'face', index: 1 },
    });
    if (!read) throw new Error('not read');

    // Unchanged, the edit writes the joint only.
    const same = jointCommands(s.editor, assembly, read);
    expect(same.ok && same.commands.map((c) => c.type)).toEqual(['editAssemblyRow']);

    // A second end whose flip is a parameter reads as what it comes to, shows it, and is kept by an unchanged edit.
    const bound = structuredClone(s.editor.document);
    const asm = assemblyOf(bound, assembly) as Json;
    const flip = {
      id: newId('par'),
      name: 'facing',
      type: 'boolean',
      public: false,
      published: false,
      description: '',
      range: { unbounded: {} },
      value: { id: newId('val'), def: { expr: { grammar: 1, refs: {}, text: 'true' } } },
    };
    ((asm.parameters ??= []) as Json[]).push({ id: newId('tbl'), name: 'Parameters', parameters: [flip] });
    const originB = rowsOf(asm, 'jointOrigins').find((o) => o.id === read.editing?.first) as Json;
    (((originB.frame as Json).attach as Json).flip as Json).def = {
      expr: { grammar: 1, refs: { facing: { parameter: { id: flip.id } } }, text: 'facing' },
    };
    const boundEditor = new Editor(bound, { ids: seededIds(43) });
    const boundRead = readJoint(boundEditor.document, d, assembly, joint);
    expect(boundRead).toMatchObject({ flip: true, editing: { read: { flip: true, flipBound: 'facing' } } });
    const kept = jointCommands(boundEditor, assembly, boundRead!);
    expect(kept.ok && kept.commands.map((c) => c.type)).toEqual(['editAssemblyRow']);
    const unflipped = jointCommands(boundEditor, assembly, { ...boundRead!, flip: false });
    expect(unflipped.ok && unflipped.commands.map((c) => c.type)).toEqual(['editAssemblyRow', 'editAssemblyRow']);

    // An offset of 5 mm lifts the arm off the base: the first end's origin is rewritten, no new rows.
    const lifted = jointCommands(s.editor, assembly, { ...read, offset: '5', kind: 'slider' });
    if (!lifted.ok) throw new Error(lifted.message);
    expect(await commitSolved(s, 'Edit Joint', lifted.commands)).toEqual({ ok: true });
    d = await settled(s);
    expect(d.pauses).toEqual([]);
    expect(near(stored(s, armInstance).position, [0, 0, 15])).toBe(true);
    expect(origins()).toBe(2);
    const again = readJoint(s.editor.document, d, assembly, joint);
    expect(again).toMatchObject({ kind: 'slider', offset: '5', flip: true });

    // The offset and the angle are expressions over the document's parameters; a number with no unit takes the field's.
    expect(addParameter(s.editor, { document: true }, 'lift', 'length', '3 mm').ok).toBe(true);
    const driven = jointCommands(s.editor, assembly, { ...again!, offset: 'lift * 2 + 1', angle: '90 / 2' });
    if (!driven.ok) throw new Error(driven.message);
    expect(await commitSolved(s, 'Edit Joint', driven.commands)).toEqual({ ok: true });
    d = await settled(s);
    expect(near(stored(s, armInstance).position, [0, 0, 17])).toBe(true);
    const drivenRead = readJoint(s.editor.document, d, assembly, joint);
    expect(drivenRead).toMatchObject({ offset: 'lift * 2 + 1 mm', angle: '90 deg / 2' });
    const lift = parametersOf(s.editor.document, { document: true }).find((p) => p.name === 'lift');
    expect(setParameterText(s.editor, { document: true }, lift!, '4 mm').ok).toBe(true);
    const [, followed] = placements(await settled(s), assembly);
    expect(near(followed?.position ?? [], [0, 0, 19])).toBe(true);
    expect(jointCommands(s.editor, assembly, { ...drivenRead!, offset: '5 deg' })).toEqual({
      ok: false,
      message: 'Offset Z: a length is needed here, not an angle',
    });
    // Back to the plain 5 mm offset for what follows.
    const plain = jointCommands(s.editor, assembly, { ...drivenRead!, offset: '5', angle: '0' });
    if (!plain.ok) throw new Error(plain.message);
    expect(await commitSolved(s, 'Edit Joint', plain.commands)).toEqual({ ok: true });
    d = await settled(s);

    // A new second end, the arm's top: the arm turns over, its top face 5 mm over the base's top, facing it.
    const top = faceOf(d, arm, [5, 2, 50], [0, 0, -1]);
    const end = await jointEnd(s, { key: top, instance: { assembly, index: 1 } }, 'Arm:1');
    if ('problem' in end || !again) throw new Error('no joint end');
    const moved = jointCommands(s.editor, assembly, { ...again, first: end });
    if (!moved.ok) throw new Error(moved.message);
    expect(await commitSolved(s, 'Edit Joint', moved.commands)).toEqual({ ok: true });
    expect(stored(s, armInstance).position).toEqual([
      expect.closeTo(0, 6),
      expect.closeTo(0, 6),
      expect.closeTo(15 + 6, 6),
    ]);
    expect(readDocument(s.editor.document).refused).toBe(false);

    // Undo takes the edit back.
    s.editor.undo();
    await settled(s);
    expect(near(stored(s, armInstance).position, [0, 0, 15])).toBe(true);
  });

  it('writes an in-context pick in the frame of the part edited, away from the assembly origin', async () => {
    const { s, base, arm } = await boot();
    const { assembly, armInstance, joint } = await hinged(s, base, arm);
    // The arm stands on the base's top (z = 10), turned 30 degrees about z.
    expect(
      await commitSolved(s, 'Drive', [{ type: 'editAssemblyRow', row: joint, set: { state: { rz: 30 } } }]),
    ).toEqual({ ok: true });
    s.app.setState({ focus: { part: arm, context: { assembly, at: { path: [{ instance: { id: armInstance } }] } } } });
    const d = await settled(s);
    // The base's +x side: centroid (30, 0, 5), normal +x in the assembly, the base standing at its origin.
    const side = faceOf(d, base, [50, 0, 5], [-1, 0, 0]);
    const item = { key: side, instance: { assembly, index: 0 } };
    const picked = await inContextPick(s, item);
    const ic = picked && 'reference' in picked ? ((picked.reference as Json).inContext as Json | undefined) : undefined;
    const snapshot = ((ic?.ref as Json | undefined)?.entity as Json | undefined)?.snapshot as
      { centroid: number[]; normal: number[]; bbox: number[][] } | undefined;
    if (!snapshot) throw new Error('no in-context record');
    // In the arm's frame: p_arm = Rz(-30°) · (p - (0, 0, 10)).
    const c = Math.cos(Math.PI / 6);
    const sn = Math.sin(Math.PI / 6);
    expect(near(snapshot.centroid, [30 * c, -30 * sn, -5], 1e-6)).toBe(true);
    expect(near(snapshot.normal, [c, -sn, 0], 1e-9)).toBe(true);
    // The box is the face's own, in the arm's frame: its z runs 10 below the base's.
    expect(snapshot.bbox[0]?.[2]).toBeCloseTo(-10, 6);
    expect(snapshot.bbox[1]?.[2]).toBeCloseTo(0, 6);

    // A sketch of the arm on that face, through the context, builds where the face stands in the arm.
    expect(await sketchOn(s, item)).toEqual({ ok: true });
    const shown = await settled(s);
    expect(shown.pauses).toEqual([]);
    const sketch = sketchesOf(shown, arm).at(-1);
    expect(near(sketch?.frame.normal ?? [], [c, -sn, 0], 1e-9)).toBe(true);
    s.app.setState({ mode: { kind: 'model' } });
  });

  it("projects another part's face in context: its edges where the assembly places them, in the edited part's frame", async () => {
    const { s, base, arm } = await boot();
    const { assembly, armInstance, joint } = await hinged(s, base, arm);
    expect(
      await commitSolved(s, 'Drive', [{ type: 'editAssemblyRow', row: joint, set: { state: { rz: 30 } } }]),
    ).toEqual({ ok: true });
    s.app.setState({ focus: { part: arm, context: { assembly, at: { path: [{ instance: { id: armInstance } }] } } } });
    expect(await sketchOn(s, { standard: 'xy' })).toEqual({ ok: true });
    const d = await settled(s);
    const sketch = sketchesOf(d, arm).at(-1);
    if (!sketch) throw new Error('no sketch');
    // The base's top: 60 × 40 at z = 10, the arm standing on it turned 30 degrees about z.
    const top = faceOf(d, base, [5, 5, 50], [0, 0, -1]);
    const found = await externalPick(
      s,
      { key: top, instance: { assembly, index: 0 } },
      'project',
      sketch.frame,
      sketch.feature,
    );
    if (!found || 'refused' in found) throw new Error(found?.refused ?? 'no pick');
    expect(found.picks).toHaveLength(4);
    // In the arm's frame: p_arm = Rz(-30°) · (p - (0, 0, 10)); its corners lie at the base's turned back by 30°.
    const c = Math.cos(Math.PI / 6);
    const sn = Math.sin(Math.PI / 6);
    const corners = [
      [30, 20],
      [-30, 20],
      [-30, -20],
      [30, -20],
    ].map(([x, y]) => [x! * c + y! * sn, -x! * sn + y! * c]);
    for (const pick of found.picks) {
      expect('inContext' in pick.picked.reference).toBe(true);
      const [shape] = pick.shapes;
      if (shape?.kind !== 'line') throw new Error('not a line');
      for (const end of [shape.start, shape.end]) expect(corners.some((q) => near(end, q, 1e-6))).toBe(true);
    }
    s.app.setState({ mode: { kind: 'model' } });
  });

  it("places a hole of the part edited in context on another part's face, read in the edited part's frame", async () => {
    const { s, base, arm } = await boot();
    const { assembly, joint } = await hinged(s, base, arm);
    expect(
      await commitSolved(s, 'Drive', [{ type: 'editAssemblyRow', row: joint, set: { state: { rz: 30 } } }]),
    ).toEqual({ ok: true });
    const baseInstance = ((assemblyOf(s.editor.document, assembly) as Json).instances as Json[])[0]?.id as string;
    s.app.setState({
      focus: { part: base, context: { assembly, at: { path: [{ instance: { id: baseInstance } }] } } },
    });
    const d = await settled(s);
    // The arm's top, z = 6 in the arm, stands at z = 16 over the base.
    const item = { key: faceOf(d, arm, [5, 2, 50], [0, 0, -1]), instance: { assembly, index: 1 } };
    expect(kindOf(d, item)).toBe('face');
    const frame = await planarFrame(s, item);
    expect(near(frame?.origin ?? [], [0, 0, 16], 1e-6)).toBe(true);
    expect(near(frame?.normal ?? [], [0, 0, 1], 1e-9)).toBe(true);

    const target = newTarget(s.editor, base, 'Hole');
    const face = await pickFor(s, target, item);
    expect(face && 'inContext' in face.reference).toBe(true);
    const form = {
      ...newHoleForm(),
      face,
      positions: [{ id: s.editor.newId('hp'), x: '5', y: '0' }],
      diameter: '4',
      extent: 'throughAll' as const,
    };
    const built = buildHole(s.editor.document, target, form, new ValueSlots(() => s.editor.newId('val')));
    if (!built.ok) throw new Error(built.message);
    expect(writeFeature(s.editor, target, 'core.hole', built, 'Hole').ok).toBe(true);
    const after = await settled(s);
    expect(after.pauses).toEqual([]);
    const [bore] = bores(after, base);
    expect(bore?.x).toBeCloseTo(5, 6);
    expect(bore?.y).toBeCloseTo(0, 6);

    // A body of the other part is refused: a feature reads another part's geometry, never changes it.
    expect(await pickBody(s, target, item)).toBeNull();
  });

  it('links two gears from the Motion Link form: a new gear link turns them opposite ways, and Reverse turned off in an edit the same way', async () => {
    const d = new Docs(21);
    const base = d.part('Frame');
    const frameBox = base.box('100 mm', '40 mm', '10 mm');
    const gear = d.part('Gear');
    const gearBox = gear.box('20 mm', '4 mm', '4 mm', [10, 0, 0]);
    const a = d.assembly('Assembly 1');
    const b = a.instance({ part: { id: base.id } }, { grounded: true });
    const g1 = a.instance({ part: { id: gear.id } });
    const g2 = a.instance({ part: { id: gear.id } });
    const pin = (x: number) => a.origin(d.planeFrame(d.faceThrough(b, frameBox, '+z'), { at: [x, 0, 0] }));
    const under = (g: string) => ({ frame: d.planeFrame(d.faceThrough(g, gearBox, '-z'), { flip: true }) });
    const j1 = a.joint('revolute', pin(-20), under(g1));
    const j2 = a.joint('revolute', pin(20), under(g2));
    const { services: s } = await bootApp({
      client: client(),
      workingCopy: new MemoryWorkingCopy(),
      localId: null,
      ids: seededIds(32),
      name: () => 'gears',
    });
    s.editor.store.replace(d.document({ assembly: { id: a.id } }));
    await settled(s);

    // A new link of two turns is a gear, reversed: meshing gears turn opposite ways.
    const form = newRelationForm(s.editor.document, a.id);
    expect(form).toEqual({ first: { joint: j1, move: 'r' }, second: { joint: j2, move: 'r' }, ratio: '-1' });
    const linked = relationCommands(s.editor, a.id, { ...form, ratio: '-2' });
    if (!linked.ok) throw new Error(linked.message);
    expect(await commitSolved(s, linked.label, linked.commands)).toEqual({ ok: true });
    const drive = (deg: number) =>
      commitSolved(s, 'Drive', [{ type: 'editAssemblyRow', row: j1, set: { state: { rz: deg } } }]);
    expect(await drive(4.5)).toEqual({ ok: true });
    const turned = () => settled(s).then((shown) => shown.assemblies.find((x) => x.id === a.id)?.joints[j2]?.rz);
    expect(await turned()).toBeCloseTo(-9, 6);

    // Opened again, the link reads back reversed; Reverse turned off negates the ratio, and the gears turn the same way.
    const relation = rowsOf(assemblyOf(s.editor.document, a.id), 'relations')[0]?.id as string;
    const read = readRelation(s.editor.document, a.id, relation);
    if (!read) throw new Error('the link does not read back');
    expect(reversed(s.editor.document, a.id, read)).toBe(true);
    const ratio = negatedRatio(s.editor.document, a.id, read.ratio);
    expect(ratio).toBe('2');
    const edited = relationCommands(s.editor, a.id, { ...read, ratio: ratio ?? '' });
    if (!edited.ok) throw new Error(edited.message);
    expect(await commitSolved(s, edited.label, edited.commands)).toEqual({ ok: true });
    expect(await drive(4.5)).toEqual({ ok: true });
    expect(await turned()).toBeCloseTo(9, 6);
  });

  it('drills one hole through two parts, sized by one parameter, and keeps the second on the first through context updates', async () => {
    const { s, base, arm } = await boot();
    const { assembly } = await hinged(s, base, arm);
    const stop = followContextUpdates(s);
    try {
      const d = await settled(s);
      // The arm's top face, at z = 6 in the arm: its frame is the arm's origin projected, x along the arm's x.
      const armTop = faceOf(d, arm, [5, 2, 50], [0, 0, -1]);
      const written = await writeMultiHole(
        s,
        {
          assembly,
          face: { key: armTop, index: 1 },
          points: [{ id: s.editor.newId('hp'), x: 12, y: 0 }],
          diameter: '4',
          through: [0],
        },
        { origin: [0, 0, 6], x: [1, 0, 0], y: [0, 1, 0] },
      );
      expect(written).toEqual({ ok: true });
      expect(s.editor.store.undoLabel()).toBe('Hole through 2 parts');
      const after = await settled(s);
      expect(after.pauses).toEqual([]);
      expect(readDocument(s.editor.document).refused).toBe(false);
      const [armBore] = bores(after, arm);
      const [baseBore] = bores(after, base);
      expect(armBore?.x).toBeCloseTo(12, 6);
      expect(baseBore?.x).toBeCloseTo(12, 6);
      // 4 mm through 10 mm: area π · 4 · 10.
      expect(baseBore?.area).toBeCloseTo(Math.PI * 4 * 10, 3);

      // One diameter: changing the parameter widens both.
      const parameter = ((s.editor.document.parameters as Json[])[0]?.parameters as Json[])[0] as Json;
      expect(
        s.editor.dispatch({
          type: 'setValueDef',
          value: (parameter.value as Json).id as string,
          def: { expr: { text: '6 mm', grammar: 1, refs: {} } },
        }).ok,
      ).toBe(true);
      await settled(s);
      const wider = await settled(s);
      expect(bores(wider, base)[0]?.area).toBeCloseTo(Math.PI * 6 * 10, 3);
      expect(bores(wider, arm)[0]?.area).toBeCloseTo(Math.PI * 6 * 6, 3);

      // Moving the arm's hole changes the assembly; the base's automatic context follows in the same undo step.
      const armHole = ((s.editor.document.parts as Json[]).find((p) => p.id === arm)?.timeline as Json[]).find(
        (f) => f.type === 'core.hole',
      ) as Json;
      const position = (((armHole.inputs as Json).positions as Json[])[0]?.at as Json).at as Json;
      const before = s.editor.store.revision;
      expect(
        s.editor.dispatch({
          type: 'setValueDef',
          value: (position.v as Json).id as string,
          def: { expr: { text: 'vector(-8 mm, 0 mm, 0 mm)', grammar: 1, refs: {} } },
        }).ok,
      ).toBe(true);
      for (let i = 0; i < 4 && s.editor.store.revision === before + 1; i++) await settled(s);
      const moved = await settled(s);
      expect(moved.outOfDate).toEqual([]);
      expect(bores(moved, base)[0]?.x).toBeCloseTo(-8, 6);
      expect(bores(moved, arm)[0]?.x).toBeCloseTo(-8, 6);
      s.editor.undo();
      const back = await settled(s);
      expect(bores(back, base)[0]?.x).toBeCloseTo(12, 6);
      expect(back.outOfDate).toEqual([]);
    } finally {
      stop();
    }
  });
});
