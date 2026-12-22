/**
 * Drive Joint in the app, headless, on the real kernel: the solve holds the
 * driven joint, so a closed loop (a Scotch yoke) turns to each angle typed
 * and the rest follows; a value the loop cannot reach is refused in words
 * and nothing is written; a screw driven past the limit its motion link
 * carries over from the jaw stops there, and the panel says where; a
 * cylindrical joint a screw link ties drives by its turn or its slide, and
 * a drive against the link is refused, naming it; a four-bar's crank is
 * driven, and animated, to every angle whose pose closes, wherever it stood
 * and whatever its dead zone lies between; a loop's pin-slot is driven by
 * one value, the rest following, and a crank stops where a loop joint's
 * limit stops it; a scissor stool folds to where its pin reaches the
 * slot's end and stops there, or, its arms 4.2 µm apart, follows the legs
 * swinging up through the fold.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OcctKernel } from 'occt-wasm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seededIds, type EditorCommand, type Json } from '@tweakcad/editor';
import { EvaluationService } from '@tweakcad/worker/src/v2/service/service';
import type { Display, Drive } from '@tweakcad/worker/src/v2/service/types';
import { bootApp, type AppServiceClient, type AppServices } from '../services';
import { MemoryWorkingCopy } from '../storage/workingCopy';
import { assemblyOf, driveOutcome, endInstance, heldFast, instanceLabel, positionRow, rowsOf } from './assembly';
import {
  activatePosition,
  capturePosition,
  placeInstance,
  renamePosition,
  setInstanceFlag,
  setJointLocked,
} from './commands';
import { animateJoint, animationFrames, animationStep, driveFrom, othersOf, shownPose } from './jointActions';
import { assemblyDisplay } from './focus';
import { drivenState, followLink, ownLink } from './relations';
import { candidateOf, commitSolved, shownDisplay } from './commit';
import { parametersOf, setParameterText } from '../parameters';
import { Docs } from '@tweakcad/worker/src/v2/assemblyDocs';

const FIXTURES = resolvePath(dirname(fileURLToPath(import.meta.url)), '../../../lib/testing/fixtures');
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
    evaluate: (doc, options) => Promise.resolve(service.evaluate(doc as Json, options)),
    pick: (target, options) => Promise.resolve(service.pick(target, options)),
    billOfMaterials: (assembly) => Promise.resolve(service.billOfMaterials(assembly)),
    exportFile: (format, scope, options) => Promise.resolve(service.exportFile(format, scope, options)),
    properties: (key) => Promise.resolve(service.properties(key)),
    measure: (kind, targets) => Promise.resolve(service.measure(kind, targets)),
    resolve: (record, scope) => Promise.resolve(service.resolve(record, scope)),
    externalCurves: (key, mode, frame) => Promise.resolve(service.externalCurves(key, mode, frame)),
    neighbours: (key) => Promise.resolve(service.neighbours(key)),
    threadAt: (key) => Promise.resolve(service.threadAt(key)),
    updateContexts: (doc, requests, options) => Promise.resolve(service.updateContexts(doc as Json, requests, options)),
  };
}

/** The app with a fixture document open, and its assembly's joints by kind and number ("slider 1"). */
async function opened(file: string) {
  return openedWith(JSON.parse(readFileSync(resolvePath(FIXTURES, file), 'utf8')) as Json);
}

/** The app with `doc` open, and its assembly's joints by kind and number. */
async function openedWith(doc: Json) {
  const { services: s } = await bootApp({
    client: client(),
    workingCopy: new MemoryWorkingCopy(),
    localId: null,
    ids: seededIds(5),
    name: () => 'drive',
  });
  s.editor.store.replace(doc);
  await shownDisplay(s);
  const assembly = ((s.editor.document.assemblies as Json[])[0] as Json).id as string;
  const joints = rowsOf(assemblyOf(s.editor.document, assembly), 'joints');
  const joint = (kind: string, n = 1) => joints.filter((j) => j.kind === kind)[n - 1]?.id as string;
  return { s, assembly, joint };
}

const stateOf = (s: AppServices, assembly: string, joint: string) =>
  rowsOf(assemblyOf(s.editor.document, assembly), 'joints').find((j) => j.id === joint)?.state as Record<
    string,
    number
  >;

/** A drive of `joint` as the Drive panel asks for it: from where the joint stands. */
const driveOf = (s: AppServices, assembly: string, joint: string): Drive => ({
  assembly,
  joint,
  from: stateOf(s, assembly, joint),
});

const driveCommands = (joint: string, state: Record<string, number>): EditorCommand[] => [
  { type: 'editAssemblyRow', row: joint, set: { state } },
];

/** The preview a Drive panel shows for `state`, and what it says. */
async function previewed(s: AppServices, drive: Drive, state: Record<string, number>) {
  const candidate = candidateOf(s.editor.document, driveCommands(drive.joint, state));
  if (!candidate.ok) throw new Error(candidate.message);
  s.scheduler.setPreview(candidate.doc, { drive });
  const display = (await shownDisplay(s)) as Display;
  const outcome = driveOutcome(candidate.doc, display, drive);
  s.scheduler.setPreview(null);
  await shownDisplay(s);
  return outcome;
}

describe('Drive Joint', { timeout: 180_000 }, () => {
  it('turns the crank of a closed loop to each angle typed, the yoke following, and refuses one it cannot reach', async () => {
    const { s, assembly, joint } = await opened('scotch-yoke.cadjson');
    const crank = joint('revolute');
    const slider = joint('slider');
    for (const theta of [0, 90, 180, 0]) {
      const drive = driveOf(s, assembly, crank);
      expect(await commitSolved(s, 'Drive', driveCommands(crank, { rz: theta }), () => true, { drive })).toEqual({
        ok: true,
      });
      expect(stateOf(s, assembly, crank).rz).toBe(theta);
      expect(stateOf(s, assembly, slider).tz).toBeCloseTo(20 * Math.sin((theta * Math.PI) / 180) - 10, 6);
    }
    // The slider drives the crank: from 0°, the yoke at 0 mm puts it at 30°.
    const bySlider = driveOf(s, assembly, slider);
    const slid = await commitSolved(s, 'Drive', driveCommands(slider, { tz: 0 }), () => true, { drive: bySlider });
    expect(slid).toEqual({ ok: true });
    expect(stateOf(s, assembly, slider).tz).toBe(0);
    expect(stateOf(s, assembly, crank).rz).toBeCloseTo(30, 6);
    // The pin reaches 20 mm either side of the crank's centre: the yoke cannot slide to 20 mm, and nothing moves.
    const before = structuredClone(s.editor.document);
    const refusal = 'Slider 1 cannot reach 20 mm: the joints it moves cannot all hold there';
    expect(await previewed(s, bySlider, { tz: 20 })).toEqual({ refusal, note: null });
    expect(await commitSolved(s, 'Drive', driveCommands(slider, { tz: 20 }), () => true, { drive: bySlider })).toEqual({
      ok: false,
      message: refusal,
    });
    expect(s.editor.document).toEqual(before);
  });

  it('drives a crank-slider through a whole turn, the piston staying on its side of the crank', async () => {
    const { s, assembly, joint } = await opened('crank-slider.cadjson');
    const crank = joint('revolute');
    const slider = joint('slider');
    const start = stateOf(s, assembly, slider).tz;
    // 20 mm crank, 60 mm rod: the piston's travel from where it stands at 0°.
    const travel = (theta: number) => {
      const t = (theta * Math.PI) / 180;
      return 20 * Math.cos(t) + Math.sqrt(3600 - 400 * Math.sin(t) ** 2) - 80;
    };
    for (const theta of [90, 180, 270, 0]) {
      const drive = driveOf(s, assembly, crank);
      expect(await commitSolved(s, 'Drive', driveCommands(crank, { rz: theta }), () => true, { drive })).toEqual({
        ok: true,
      });
      expect(stateOf(s, assembly, crank).rz).toBe(theta);
      expect(Math.abs(stateOf(s, assembly, slider).tz - start)).toBeCloseTo(Math.abs(travel(theta)), 6);
    }
  });

  it("drives a crank-slider's piston out of the dead centre it opens at, and refuses one past its travel", async () => {
    const { s, assembly, joint } = await opened('crank-slider.cadjson');
    const crank = joint('revolute');
    const slider = joint('slider');
    // It opens at the dead centre: crank 0°, the piston at the end of its travel (−20 mm).
    expect(stateOf(s, assembly, crank).rz).toBeCloseTo(0, 9);
    const drive = driveOf(s, assembly, slider);
    const written = await commitSolved(s, 'Drive', driveCommands(slider, { tz: -50 }), () => true, { drive });
    expect(written).toEqual({ ok: true });
    expect(stateOf(s, assembly, slider).tz).toBe(-50);
    // 30 mm in from the end: 20 cos θ + √(60² − 20² sin² θ) = 50, the crank turned the positive way.
    const theta = (stateOf(s, assembly, crank).rz * Math.PI) / 180;
    expect(theta).toBeGreaterThan(0);
    expect(20 * Math.cos(theta) + Math.sqrt(3600 - 400 * Math.sin(theta) ** 2)).toBeCloseTo(50, 6);
    // Past the end of its travel, from the dead centre or from anywhere: out of reach.
    const refusal = 'Slider 1 cannot reach 0 mm: the joints it moves cannot all hold there';
    expect(await previewed(s, driveOf(s, assembly, slider), { tz: 0 })).toEqual({ refusal, note: null });
  });

  it('keeps a driven crank at its angle when a parameter changes the linkage, and says so when the loop cannot close there', async () => {
    const { s, assembly, joint } = await opened('crank-slider.cadjson');
    const crank = joint('revolute');
    const slider = joint('slider');
    const drive = driveOf(s, assembly, crank);
    expect(await commitSolved(s, 'Drive', driveCommands(crank, { rz: 60 }), () => true, { drive })).toEqual({
      ok: true,
    });
    const row = (id: string) => rowsOf(assemblyOf(s.editor.document, assembly), 'joints').find((j) => j.id === id);
    expect(row(crank)?.driven).toBe(true);
    const setParameter = async (name: string, text: string) => {
      const p = parametersOf(s.editor.document, { document: true }).find((q) => q.name === name);
      if (!p) throw new Error(`no parameter ${name}`);
      expect(setParameterText(s.editor, { document: true }, p, text).ok).toBe(true);
      return (await shownDisplay(s)) as Display;
    };
    const crankAt = (d: Display) => d.assemblies.find((a) => a.id === assembly)?.joints[crank]?.rz;
    const pausesOf = (d: Display) => d.pauses.filter((p) => p.feature === crank);

    // A longer crank and rod: the loop closes around the crank, which stays at 60°.
    await setParameter('r', '25 mm');
    let d = await setParameter('rod', '70 mm');
    expect(crankAt(d)).toBeCloseTo(60, 6);
    expect(d.pauses).toEqual([]);

    // A rod too short for the crank at 60° (25 sin 60° > 15): the loop closes with the crank moved, and says so.
    d = await setParameter('rod', '15 mm');
    expect(Math.abs((crankAt(d) as number) - 60)).toBeGreaterThan(1);
    expect(pausesOf(d)).toEqual([
      { feature: crank, message: 'the loop cannot close with the joint where it was driven: it is moved to close it' },
    ]);
    expect(row(crank)?.state).toEqual({ rz: 60 });

    // Long enough again: back at 60°.
    d = await setParameter('rod', '70 mm');
    expect(crankAt(d)).toBeCloseTo(60, 6);
    expect(d.pauses).toEqual([]);

    // Driving the piston makes it the joint the loop closes around; the crank is no longer driven.
    const bySlider = driveOf(s, assembly, slider);
    const tz = (stateOf(s, assembly, slider).tz as number) + 5;
    expect(await commitSolved(s, 'Drive', driveCommands(slider, { tz }), () => true, { drive: bySlider })).toEqual({
      ok: true,
    });
    expect(row(slider)?.driven).toBe(true);
    expect(row(crank)?.driven).toBeUndefined();
  });

  it('animates a cam whose loop closes through a pin-slot once round, each frame where the animation puts it', async () => {
    const { s, assembly, joint } = await opened('cam-pin-slot.cadjson');
    const cam = joint('revolute');
    const pin = joint('pinSlot');
    // Each frame solved as Drive Joint solves it: the cam held at the frame's angle, the pin r cos θ along its slot.
    let r: number | null = null;
    for (const frame of animationFrames(['rz'], { rz: 0 }, { rz: null })) {
      const step = animationStep(s.editor.document, assembly, cam, frame);
      if (!step) throw new Error('no frame');
      s.scheduler.setPreview(step.doc, { drive: step.drive });
      const shown = (await shownDisplay(s)) as Display;
      const at = shown.assemblies.find((a) => a.id === assembly)?.joints;
      expect(shown.pauses).toEqual([]);
      expect(at?.[cam]?.rz).toBeCloseTo(frame.rz as number, 6);
      r ??= at?.[pin]?.tx as number;
      expect(r).toBeGreaterThan(1);
      expect(at?.[pin]?.tx).toBeCloseTo(r * Math.cos(((frame.rz as number) * Math.PI) / 180), 6);
    }
    s.scheduler.setPreview(null);
    await shownDisplay(s);
  });

  it('shows a captured position when chosen, driven joints too, and a drive from it becomes the current pose', async () => {
    const { s, assembly, joint } = await opened('crank-slider.cadjson');
    const crank = joint('revolute');
    const slider = joint('slider');
    const driveTo = async (id: string, state: Record<string, number>) =>
      expect(
        await commitSolved(s, 'Drive', driveCommands(id, state), () => true, { drive: driveOf(s, assembly, id) }),
      ).toEqual({ ok: true });
    const capture = async (name: string) => {
      const row = positionRow(s.editor, name, assemblyDisplay(s.display.getState().display, assembly));
      const add = [{ type: 'addAssemblyRow' as const, assembly, table: 'positions', row }];
      expect(await commitSolved(s, `Capture ${name}`, add)).toEqual({ ok: true });
      return { id: String(row.id), state: row.state as Record<string, Record<string, number>> };
    };
    const shownOf = (id: string) => assemblyDisplay(s.display.getState().display, assembly)?.joints[id] ?? {};
    const active = () => assemblyOf(s.editor.document, assembly)?.activePosition;

    // Two positions captured after driving the crank, then the piston driven: both joints are left driven.
    await driveTo(crank, { rz: 90 });
    const first = await capture('Position 1');
    await driveTo(crank, { rz: 200 });
    await capture('Position 2');
    await driveTo(slider, { tz: (stateOf(s, assembly, slider).tz as number) + 3 });

    // Choosing Position 1 shows it, and stores it: every joint, the driven ones too.
    expect((await activatePosition(s, assembly, first.id)).ok).toBe(true);
    await shownDisplay(s);
    expect(active()).toEqual({ position: { id: first.id } });
    expect(shownOf(crank).rz).toBeCloseTo(90, 6);
    expect(shownOf(slider).tz).toBeCloseTo(first.state[slider]!.tz as number, 6);
    expect(stateOf(s, assembly, crank).rz).toBeCloseTo(90, 6);
    expect(stateOf(s, assembly, slider).tz).toBeCloseTo(first.state[slider]!.tz as number, 6);

    // A drive from Position 1 starts there, and leaves the pose the current one, so the position does not undo it.
    await driveTo(crank, { rz: 100 });
    expect(active()).toEqual({ current: {} });
    await shownDisplay(s);
    expect(shownOf(crank).rz).toBeCloseTo(100, 6);
  });

  it('refuses a drive of a joint whose two sides are held fast, naming what holds them', async () => {
    const { s, assembly, joint } = await opened('crank-slider.cadjson');
    const crank = joint('revolute');
    const rod = joint('revolute', 2);
    const asm = () => assemblyOf(s.editor.document, assembly)!;
    const ids = rowsOf(asm(), 'instances').map((r) => r.id as string);
    const row = (id: string) => rowsOf(asm(), 'joints').find((j) => j.id === id)!;
    const ends = (id: string) => [
      endInstance(s.editor.document, assembly, row(id).a, ids),
      endInstance(s.editor.document, assembly, row(id).b, ids),
    ];
    const name = (id: string | null) => instanceLabel(s.editor.document, asm(), id!);
    const [frame, wheel] = ends(crank);
    const other = ends(rod).find((e) => e !== wheel) ?? null;
    const at = (stateOf(s, assembly, crank).rz as number) + 10;
    const reached = `Revolute 1 cannot reach ${Math.round(at * 100) / 100}°`;

    // The crank's wheel grounded beside the grounded frame: the grounding is the reason.
    expect((await setInstanceFlag(s, assembly, wheel!, 'grounded', true)).ok).toBe(true);
    expect((await previewed(s, driveOf(s, assembly, crank), { rz: at })).refusal).toBe(
      `${reached}: ${name(wheel)} and ${name(frame)} are both grounded`,
    );

    // The wheel held by a locked joint to a grounded rod: that joint is named.
    expect((await setInstanceFlag(s, assembly, wheel!, 'grounded', false)).ok).toBe(true);
    expect((await setInstanceFlag(s, assembly, other!, 'grounded', true)).ok).toBe(true);
    expect((await setJointLocked(s, assembly, rod, true)).ok).toBe(true);
    expect((await previewed(s, driveOf(s, assembly, crank), { rz: at })).refusal).toBe(
      `${reached}: ${name(wheel)} is held fast by Revolute 2 and ${name(frame)} is grounded`,
    );

    // Neither grounded, two instances a locked joint holds together; and none held once it is unlocked.
    expect((await setInstanceFlag(s, assembly, other!, 'grounded', false)).ok).toBe(true);
    expect(heldFast(s.editor.document, assembly, [wheel!, other])).toBe(
      `${name(wheel)} and ${name(other)} are held together by Revolute 2`,
    );
    expect(heldFast(s.editor.document, assembly, [wheel!, frame!], crank)).toBeNull();
    expect((await setJointLocked(s, assembly, rod, false)).ok).toBe(true);
    expect(heldFast(s.editor.document, assembly, [wheel!, other])).toBeNull();
  });

  it('renames a captured position as one undo step, a name left empty keeping the one it has', async () => {
    const { s, assembly } = await opened('crank-slider.cadjson');
    const names = () => rowsOf(assemblyOf(s.editor.document, assembly), 'positions').map((p) => p.name);
    expect(await capturePosition(s)).toEqual({ ok: true });
    const id = String(rowsOf(assemblyOf(s.editor.document, assembly), 'positions')[0]!.id);
    expect(names()).toEqual(['Position 1']);
    expect(await renamePosition(s, assembly, id, '  Cocked ')).toEqual({ ok: true });
    expect(names()).toEqual(['Cocked']);
    expect(await renamePosition(s, assembly, id, ' ')).toEqual({ ok: true });
    expect(names()).toEqual(['Cocked']);
    s.editor.undo();
    expect(names()).toEqual(['Position 1']);
  });

  it('places a free instance at a typed position and turn about the scene axes, as one undo step', async () => {
    const d = new Docs(7);
    const plate = d.part('Plate');
    const box = plate.box('10 mm', '10 mm', '2 mm', [0, 0, 1]);
    const a = d.assembly('Gauge');
    const of = { part: { id: plate.id } };
    const base = a.instance(of, { grounded: true });
    const joined = a.instance(of, { at: [0, 0, 2] });
    const loose = a.instance(of, { at: [30, 0, 0] });
    a.joint(
      'revolute',
      a.origin(d.planeFrame(d.faceThrough(base, box, '+z'))),
      a.origin(d.planeFrame(d.faceThrough(joined, box, '-z'), { flip: true })),
    );
    const { s, assembly } = await openedWith(d.document({ assembly: { id: a.id } }) as Json);
    const placement = (id: string) =>
      rowsOf(assemblyOf(s.editor.document, assembly), 'instances').find((r) => r.id === id)?.placement as {
        position: number[];
        rotation: number[];
      };
    expect(
      await placeInstance(s, assembly, loose, { position: ['-44', '0', '5'], rotation: ['0', '180', '0'] }),
    ).toEqual({ ok: true });
    expect(placement(loose).position).toEqual([-44, 0, 5]);
    placement(loose).rotation.forEach((v, i) => expect(v).toBeCloseTo([0, 1, 0, 0][i] as number, 9));
    expect(s.editor.store.undoLabel()).toBe('Move Plate:3');
    // The same placement again (a field left without a change) writes no undo step.
    s.editor.undo();
    const before = s.editor.store.undoLabel();
    expect(await placeInstance(s, assembly, loose, { position: ['30', '0', '0'], rotation: ['0', '0', '0'] })).toEqual({
      ok: true,
    });
    expect(s.editor.store.undoLabel()).toBe(before);
    expect(placement(loose).position).toEqual([30, 0, 0]);

    // An instance its joints place, and text that is not a number, are refused in words, changing nothing.
    const refused = async (id: string, rotation: [string, string, string]) => {
      const written = await placeInstance(s, assembly, id, { position: ['0', '0', '0'], rotation });
      return written.ok ? null : written.message;
    };
    expect(await refused(joined, ['0', '90', '0'])).toBe('Plate:2 is placed by its joints');
    expect(await refused(loose, ['0', 'up', '0'])).toBe('The rotation is three angles in degrees');
    expect(placement(loose).position).toEqual([30, 0, 0]);
  });

  it('drives a screw-linked cylindrical joint by its turn or its slide, and refuses a drive against the link', async () => {
    const d = new Docs(7);
    const frame = d.part('Frame');
    const plate = frame.box('40 mm', '40 mm', '10 mm');
    const bolt = d.part('Bolt');
    const shank = bolt.box('6 mm', '6 mm', '40 mm');
    const a = d.assembly('Screw');
    const base = a.instance({ part: { id: frame.id } }, { grounded: true });
    const screw = a.instance({ part: { id: bolt.id } }, { at: [50, 0, 0] });
    const top = a.origin(d.planeFrame(d.faceThrough(base, plate, '+z')));
    const foot = a.origin(d.planeFrame(d.faceThrough(screw, shank, '-z'), { flip: true }));
    const cylindrical = a.joint('cylindrical', top, foot);
    a.relation('screw', [cylindrical], '1.5 [mm/deg] / 360');
    const { s, assembly } = await openedWith(d.document({ assembly: { id: a.id } }));
    const drive = () => driveOf(s, assembly, cylindrical);
    // A turn typed: the slide follows the link.
    expect(
      await commitSolved(s, 'Drive', driveCommands(cylindrical, { tz: 0, rz: 360 }), () => true, { drive: drive() }),
    ).toEqual({ ok: true });
    expect(stateOf(s, assembly, cylindrical).rz).toBeCloseTo(360, 6);
    expect(stateOf(s, assembly, cylindrical).tz).toBeCloseTo(1.5, 6);
    // A slide typed: the turn follows.
    expect(
      await commitSolved(s, 'Drive', driveCommands(cylindrical, { tz: -20, rz: 360 }), () => true, { drive: drive() }),
    ).toEqual({ ok: true });
    expect(stateOf(s, assembly, cylindrical).tz).toBeCloseTo(-20, 6);
    expect(stateOf(s, assembly, cylindrical).rz).toBeCloseTo(-4800, 6);
    // Both typed against the link: refused, naming it, and nothing is written.
    expect(
      await commitSolved(s, 'Drive', driveCommands(cylindrical, { tz: 0, rz: 90 }), () => true, { drive: drive() }),
    ).toEqual({
      ok: false,
      message: 'Cylindrical 1 cannot reach 0 mm, 90°: Screw 1 ties its slide to its turn another way',
    });
    expect(stateOf(s, assembly, cylindrical).tz).toBeCloseTo(-20, 6);
  });

  it('drives a screw by any turn the panel takes, its linked slide written exactly where the field rounds it', async () => {
    const d = new Docs(7);
    const frame = d.part('Frame');
    const plate = frame.box('40 mm', '40 mm', '10 mm');
    const bolt = d.part('Bolt');
    const shank = bolt.box('6 mm', '6 mm', '40 mm');
    const a = d.assembly('Screw');
    const base = a.instance({ part: { id: frame.id } }, { grounded: true });
    const screw = a.instance({ part: { id: bolt.id } }, { at: [50, 0, 0] });
    const top = a.origin(d.planeFrame(d.faceThrough(base, plate, '+z')));
    const foot = a.origin(d.planeFrame(d.faceThrough(screw, shank, '-z'), { flip: true }));
    const cylindrical = a.joint('cylindrical', top, foot);
    // An M8 nut's lead: most turns give a slide with more decimals than the field shows.
    a.relation('screw', [cylindrical], '1.25 [mm/deg] / 360');
    const { s, assembly } = await openedWith(d.document({ assembly: { id: a.id } }));
    const link = ownLink(s.editor.document, assembly, cylindrical);
    if (!link) throw new Error('no screw link');
    // As the Drive panel takes them: a value typed, the linked one following in its field, then the state written.
    const typed = async (dof: string, text: string) => {
      const { values, derived } = followLink({ rz: '0', tz: '0' }, link, dof, text);
      const written = drivenState(values, link, derived);
      if (!('state' in written)) throw new Error(`no number: ${written.wrong}`);
      return {
        shown: values,
        out: await commitSolved(s, 'Drive', driveCommands(cylindrical, written.state), () => true, {
          drive: driveOf(s, assembly, cylindrical),
        }),
      };
    };
    for (const rz of [1470, 100, 1440]) {
      const { shown, out } = await typed('rz', String(rz));
      expect(out).toEqual({ ok: true });
      expect(shown.tz).toBe(String(Math.round(((1.25 * rz) / 360) * 1e6) / 1e6));
      expect(stateOf(s, assembly, cylindrical).rz).toBe(rz);
      expect(stateOf(s, assembly, cylindrical).tz).toBe((1.25 / 360) * rz);
    }
    // A slide typed: the turn follows it exactly.
    const { out } = await typed('tz', '0.7');
    expect(out).toEqual({ ok: true });
    expect(stateOf(s, assembly, cylindrical).rz).toBeCloseTo((0.7 * 360) / 1.25, 9);
  });

  it("drives and animates a four-bar's crank to every angle whose pose closes, across its dead zone", async () => {
    const { s, assembly, joint } = await opened('four-bar.cadjson');
    const crank = joint('revolute', 1);
    const rocker = joint('revolute', 3);
    const p = parametersOf(s.editor.document, { document: true }).find((q) => q.name === 'b');
    if (!p) throw new Error('no parameter b');
    // A longer coupler: no pose closes with the crank within 34.62° of the ground line, where it was stored (0°).
    expect(setParameterText(s.editor, { document: true }, p, '95 mm').ok).toBe(true);
    let shown = (await shownDisplay(s)) as Display;
    const jointsOf = (d: Display) => d.assemblies.find((a) => a.id === assembly)?.joints ?? {};
    expect(Math.abs(jointsOf(shown)[crank]?.rz as number)).toBeGreaterThan(34.6);
    const drive = async (rz: number) => {
      const from = driveFrom(shown, s.editor.document, assembly, crank);
      const out = await commitSolved(s, 'Drive', driveCommands(crank, { rz }), () => true, {
        drive: { assembly, joint: crank, from },
      });
      shown = (await shownDisplay(s)) as Display;
      return out;
    };
    // From where it is shown, out of the dead zone, to angles each side of it.
    for (const rz of [90, 180, -40]) {
      expect(await drive(rz)).toEqual({ ok: true });
      expect(stateOf(s, assembly, crank).rz).toBeCloseTo(rz, 6);
    }
    // -60° and 300° are one pose: the same rocker angle, whichever way round the path from 180° goes.
    expect(await drive(180)).toEqual({ ok: true });
    expect(await drive(300)).toEqual({ ok: true });
    const round = stateOf(s, assembly, rocker).rz as number;
    expect(await drive(180)).toEqual({ ok: true });
    expect(await drive(-60)).toEqual({ ok: true });
    expect(stateOf(s, assembly, crank).rz).toBeCloseTo(-60, 6);
    expect(((((stateOf(s, assembly, rocker).rz as number) - round) % 360) + 360) % 360).toBeCloseTo(0, 4);
    // Inside the dead zone: refused.
    expect((await drive(20)).ok).toBe(false);

    // Animate from 300°: the frames inside the dead zone do not close; every frame past it does again.
    expect(await drive(300)).toEqual({ ok: true });
    let from = driveFrom(shown, s.editor.document, assembly, crank);
    const missed: number[] = [];
    for (const frame of animationFrames(['rz'], { rz: 300 }, { rz: null })) {
      const step = animationStep(s.editor.document, assembly, crank, frame, from);
      if (!step) throw new Error('no frame');
      s.scheduler.setPreview(step.doc, { drive: step.drive });
      const d = (await shownDisplay(s)) as Display;
      const angle = ((((frame.rz as number) % 360) + 540) % 360) - 180;
      // A frame the document already stands at shows no drive: it is reached.
      if (d.assemblies.find((a) => a.id === assembly)?.drive?.closed !== false) from = frame;
      else missed.push(angle);
    }
    s.scheduler.setPreview(null);
    await shownDisplay(s);
    expect(missed.length).toBeGreaterThan(0);
    expect(missed.every((a) => Math.abs(a) < 34.7)).toBe(true);
  });

  it("animates a four-bar's crank through its limits on the branch it stands on, forward and back", async () => {
    const { s, assembly, joint } = await opened('four-bar.cadjson');
    const crank = joint('revolute', 1);
    const rocker = joint('revolute', 3);
    const p = parametersOf(s.editor.document, { document: true }).find((q) => q.name === 'b');
    if (!p) throw new Error('no parameter b');
    expect(setParameterText(s.editor, { document: true }, p, '95 mm').ok).toBe(true);
    let shown = (await shownDisplay(s)) as Display;
    const from = driveFrom(shown, s.editor.document, assembly, crank);
    expect(
      await commitSolved(s, 'Drive', driveCommands(crank, { rz: 90 }), () => true, {
        drive: { assembly, joint: crank, from },
      }),
    ).toEqual({ ok: true });
    // Limits 40°…320°, clear of the dead zone (within 34.62° of the ground line): every frame closes.
    const ids = seededIds(41);
    const value = (text: string) => ({ id: ids('val'), def: { expr: { grammar: 1, refs: {}, text } } });
    const limits = { rz: { between: { min: value('40 deg'), max: value('320 deg') } } };
    expect(
      await commitSolved(s, 'Limits', [{ type: 'editAssemblyRow', row: crank, set: { limits } }], () => true),
    ).toEqual({ ok: true });
    shown = (await shownDisplay(s)) as Display;
    const jointsOf = (d: Display | null) => assemblyDisplay(d, assembly)?.joints ?? {};
    const start = jointsOf(shown)[rocker]?.rz as number;
    // Each frame as the view shows it: the crank's angle and the rocker's.
    const frames: { crank: number; rocker: number }[] = [];
    const idle = s.scheduler.whenIdle.bind(s.scheduler);
    s.scheduler.whenIdle = async () => {
      await idle();
      const d = s.display.getState().display;
      const at = jointsOf(d);
      if (assemblyDisplay(d, assembly)?.drive)
        frames.push({ crank: at[crank]?.rz as number, rocker: at[rocker]?.rz as number });
    };
    await animateJoint(s, assembly, crank);
    s.scheduler.whenIdle = idle;
    expect(frames.length).toBeGreaterThan(20);
    // One branch: from frame to frame (the crank steps 35° at most) the rocker moves at most about 40°, near the dead
    // zone, never across to the mirrored pose about 180° away; it is back where it started at the end.
    const turn = (a: number) => (((a % 360) + 540) % 360) - 180;
    let last = start;
    for (const f of frames) {
      expect(Math.abs(turn(f.rocker - last))).toBeLessThan(60);
      last = f.rocker;
    }
    expect(turn(last - start)).toBeCloseTo(0, 4);
    // Going out and coming back, crank angles a few degrees apart put the rocker a few degrees apart.
    let pairs = 0;
    for (const [i, f] of frames.entries())
      for (const g of frames.slice(i + 1))
        if (Math.abs(f.crank - g.crank) < 5) {
          pairs++;
          expect(Math.abs(turn(f.rocker - g.rocker))).toBeLessThan(10);
        }
    expect(pairs).toBeGreaterThan(2);
  });

  it("previews a four-bar's crank from the last pose that closed, and one it cannot reach leaves that pose shown", async () => {
    const { s, assembly, joint } = await opened('four-bar.cadjson');
    const crank = joint('revolute', 1);
    const p = parametersOf(s.editor.document, { document: true }).find((q) => q.name === 'b');
    if (!p) throw new Error('no parameter b');
    expect(setParameterText(s.editor, { document: true }, p, '95 mm').ok).toBe(true);
    let shown = (await shownDisplay(s)) as Display;
    const first = driveFrom(shown, s.editor.document, assembly, crank);
    expect(
      await commitSolved(s, 'Drive', driveCommands(crank, { rz: 90 }), () => true, {
        drive: { assembly, joint: crank, from: first },
      }),
    ).toEqual({ ok: true });
    shown = (await shownDisplay(s)) as Display;
    // The previews a Drive panel makes, each from the pose the one before it closed at.
    let from = driveFrom(shown, s.editor.document, assembly, crank);
    let pose = othersOf(shownPose(shown, assembly) ?? {}, crank);
    const preview = async (rz: number) => {
      const candidate = candidateOf(s.editor.document, driveCommands(crank, { rz }));
      if (!candidate.ok) throw new Error(candidate.message);
      const drive: Drive = { assembly, joint: crank, ...(from ? { from } : {}), pose };
      s.scheduler.setPreview(candidate.doc, { drive });
      const d = (await shownDisplay(s)) as Display;
      return { d, outcome: driveOutcome(candidate.doc, d, drive) };
    };
    const good = await preview(150);
    expect(good.outcome).toEqual({ refusal: null, note: null });
    const goodPose = shownPose(good.d, assembly) ?? {};
    expect(goodPose[crank]?.rz).toBeCloseTo(150, 9);
    from = goodPose[crank];
    pose = othersOf(goodPose, crank);
    // 20° is inside the dead zone: refused, and the linkage stays at 150°, every joint closed, the crank on its pin;
    // no joint is marked as failing, as each holds as shown.
    const refused = await preview(20);
    expect(refused.outcome.refusal).toBe('Revolute 1 cannot reach 20°: the joints it moves cannot all hold there');
    expect(refused.d.pauses).toEqual([]);
    const after = shownPose(refused.d, assembly) ?? {};
    for (const [id, values] of Object.entries(goodPose))
      for (const [dof, v] of Object.entries(values)) expect(after[id]?.[dof]).toBeCloseTo(v, 9);
    for (const { a, b } of Object.values(assemblyDisplay(refused.d, assembly)?.jointFrames ?? {}))
      expect(Math.hypot(...a.position.map((v, i) => v - (b.position[i] as number)))).toBeLessThan(1e-6);
    s.scheduler.setPreview(null);
    await shownDisplay(s);
  });

  it("drives one value of a loop's pin-slot, the rest following, and stops the crank where a loop joint's limit stops it", async () => {
    // The yoke's slider may rise to 8 mm only: 20 sin θ − 10 ≤ 8.
    const doc = JSON.parse(readFileSync(resolvePath(FIXTURES, 'scotch-yoke.cadjson'), 'utf8')) as Json;
    const rows = ((doc.assemblies as Json[])[0] as Json).joints as Json[];
    const value = (id: string, text: string) => ({ id, def: { expr: { grammar: 1, refs: {}, text } } });
    (rows.find((j) => j.kind === 'slider') as Json).limits = {
      tz: {
        between: {
          min: value('val_lolimitlolimitlolimitlolim', '-40 mm'),
          max: value('val_hilimithilimithilimithilim', '8 mm'),
        },
      },
    };
    const { s, assembly, joint } = await openedWith(doc);
    const crank = joint('revolute');
    const slider = joint('slider');
    const pinSlot = joint('pinSlot');
    const shown = { ...stateOf(s, assembly, pinSlot) };
    const rounded = Object.fromEntries(Object.entries(shown).map(([dof, v]) => [dof, Math.round(v * 1e6) / 1e6]));
    // Opened on the pose shown, its values rounded as the fields show them, nothing held: nothing to refuse.
    const opened = { ...driveOf(s, assembly, pinSlot), dofs: [] };
    expect(await previewed(s, opened, rounded)).toEqual({ refusal: null, note: null });
    // The slot's slide typed, the pin's turn and the crank follow: the pin 10 mm along the slot puts the crank at 60°.
    const bySlide = { ...driveOf(s, assembly, pinSlot), dofs: ['tx'] };
    const slid = await commitSolved(s, 'Drive', driveCommands(pinSlot, { ...rounded, tx: 10 }), () => true, {
      drive: bySlide,
    });
    expect(slid).toEqual({ ok: true });
    expect(stateOf(s, assembly, pinSlot).tx).toBe(10);
    expect(stateOf(s, assembly, crank).rz).toBeCloseTo(60, 6);
    expect(stateOf(s, assembly, slider).tz).toBeCloseTo(20 * Math.sin(Math.PI / 3) - 10, 6);
    // The crank driven on to 90° stops where the slider reaches 8 mm: sin θ = 0.9.
    const stop = (Math.asin(0.9) * 180) / Math.PI;
    const byCrank = driveOf(s, assembly, crank);
    expect(await previewed(s, byCrank, { rz: 90 })).toEqual({
      refusal: null,
      note: `Revolute 1 stops at ${Math.round(stop * 100) / 100}°, where Slider 1 reaches its limit`,
    });
    expect(await commitSolved(s, 'Drive', driveCommands(crank, { rz: 90 }), () => true, { drive: byCrank })).toEqual({
      ok: true,
    });
    expect(stateOf(s, assembly, crank).rz).toBeCloseTo(stop, 6);
    expect(stateOf(s, assembly, slider).tz).toBeCloseTo(8, 6);
  });

  it("stops the vise's screw where the jaw reaches its limit, and says so", async () => {
    const { s, assembly, joint } = await opened('bench-vise.cadjson');
    const screw = joint('revolute');
    const jaw = joint('slider');
    const drive = driveOf(s, assembly, screw);
    const lead = 1.75 / 360;
    expect(await previewed(s, drive, { rz: 7200 })).toEqual({
      refusal: null,
      note: `Revolute 1 stops at ${Math.round((30 / lead) * 100) / 100}°, where Slider 1 reaches its limit`,
    });
    expect(await commitSolved(s, 'Drive', driveCommands(screw, { rz: 7200 }), () => true, { drive })).toEqual({
      ok: true,
    });
    expect(stateOf(s, assembly, screw).rz).toBeCloseTo(30 / lead, 6);
    expect(stateOf(s, assembly, jaw).tz).toBeCloseTo(30, 6);
    // Within reach, the screw turns as typed and the jaw follows by the lead.
    expect(await commitSolved(s, 'Drive', driveCommands(screw, { rz: 720 }), () => true, { drive })).toEqual({
      ok: true,
    });
    expect(stateOf(s, assembly, screw).rz).toBe(720);
    expect(stateOf(s, assembly, jaw).tz).toBeCloseTo(3.5, 6);
  });

  /**
   * A scissor stool: two frames crossed on a centre pin (Revolute 2), the
   * outer one hinged under the seat (Revolute 1), the inner one's top pin in
   * a slot under the seat (Pin-slot 1, Slide X 0 to 182 mm). At 0 the legs
   * stand 40° apart, each arm 70° from the slot; at −40° they fold together.
   * The stool as saved holds the outer arm's end where it was built, 4.2 µm
   * short of the inner arm's 185 mm and turned 7.5e-4° from it.
   */
  const stool = () => readFileSync(resolvePath(FIXTURES, 'scissor-stool.cadjson'), 'utf8');
  const builtArm = 'vector(0.002429599 mm, 184.995779666 mm, 10 mm)';
  async function stoolDriver(text: string) {
    const { s, assembly, joint } = await openedWith(JSON.parse(text) as Json);
    const [hinge, centre, pinSlot] = [joint('revolute'), joint('revolute', 2), joint('pinSlot')];
    // Each drive as the Drive panel makes it: from where the joint is shown.
    return async (rz: number) => {
      const from = driveFrom((await shownDisplay(s)) as Display, s.editor.document, assembly, centre);
      const drive: Drive = { assembly, joint: centre, ...(from ? { from } : {}) };
      const outcome = await previewed(s, drive, { rz });
      expect(await commitSolved(s, 'Drive', driveCommands(centre, { rz }), () => true, { drive })).toEqual({
        ok: true,
      });
      const at = (id: string, dof: string) => stateOf(s, assembly, id)[dof] as number;
      return { outcome, centre: at(centre, 'rz'), hinge: at(hinge, 'rz'), slide: at(pinSlot, 'tx') };
    };
  }

  it("stops a scissor stool's fold where the pin reaches the slot's end, on both sides, the legs upright at the fold", async () => {
    expect(stool()).toContain(builtArm);
    const drive = await stoolDriver(stool().replace(builtArm, 'vector(0 mm, 185 mm, 10 mm)'));
    const stop = (deg: number) => `Revolute 2 stops at ${deg}°, where Pin-slot 1 reaches its limit`;
    // Opening, the pin reaches the slot's far end at 182 mm: 2·asin(182 / 370) − 40.
    const open = await drive(25);
    expect(open.outcome).toEqual({ refusal: null, note: stop(18.93) });
    expect(open.centre).toBeCloseTo((2 * Math.asin(182 / 370) * 180) / Math.PI - 40, 6);
    expect(open.slide).toBeCloseTo(182, 6);
    // Folding past −40, from 0 or from the fold itself: it stops at −40, the pin at the slot's start and the legs
    // upright, the hinge turned 20°, not swung on round onto the branch where the legs rise through the seat.
    for (const [from, rz] of [
      [0, -41],
      [0, -45],
      [-40, -41],
      [-40, -45],
    ] as const) {
      await drive(from);
      const folded = await drive(rz);
      expect(folded.outcome).toEqual({ refusal: null, note: stop(-40) });
      expect(folded.centre).toBeCloseTo(-40, 6);
      expect(folded.hinge).toBeCloseTo(-20, 3);
      expect(folded.slide).toBeCloseTo(0, 6);
    }
    // Driven to −40 itself, from 0 and from the stop just short of it, it arrives there and says nothing.
    for (const from of [0, -45]) {
      await drive(from);
      const flat = await drive(-40);
      expect(flat.outcome).toEqual({ refusal: null, note: null });
      expect(flat.centre).toBeCloseTo(-40, 6);
      expect(flat.hinge).toBeCloseTo(-20, 3);
      expect(flat.slide).toBeCloseTo(0, 6);
    }
  });

  it('follows a scissor stool whose arms differ by 4.2 µm through its fold, the legs swinging up past it', async () => {
    // The pose by hand: the arms a (outer, turned `tilt` from the inner) and b meet at γ = θ + 40 − tilt, the pin
    // d along the slot; the outer arm stands α from the slot, below it before the fold and above it after.
    const [a, b] = [Math.hypot(0.002429599, 184.995779666), 185];
    const tilt = (Math.atan2(0.002429599, 184.995779666) * 180) / Math.PI;
    const byHand = (centre: number) => {
      const gamma = ((centre + 40 - tilt) * Math.PI) / 180;
      const d = Math.sqrt(a * a + b * b - 2 * a * b * Math.cos(gamma));
      const alpha = (Math.acos((a * a + d * d - b * b) / (2 * a * d)) * 180) / Math.PI;
      return { hinge: (gamma > 0 ? 70 - alpha : alpha - 290) + tilt, slide: d };
    };
    const matches = (pose: { hinge: number; slide: number }, centre: number) => {
      expect(pose.hinge).toBeCloseTo(byHand(centre).hinge, 2);
      expect(pose.slide).toBeCloseTo(byHand(centre).slide, 5);
    };
    // Driven by small steps through the fold, each pose is the one by hand: the hinge swings 180° within 0.02° of
    // the fold, always the same way, and never winds on round.
    const drive = await stoolDriver(stool());
    let hinge = (await drive(0)).hinge;
    for (const rz of [-20, -39, -39.9, -39.99, -39.999, -40, -40.001, -40.01, -40.1, -41, -45, -60]) {
      const pose = await drive(rz);
      expect(pose.outcome).toEqual({ refusal: null, note: null });
      expect(pose.centre).toBe(rz);
      matches(pose, rz);
      expect(pose.hinge).toBeLessThan(hinge);
      expect(pose.hinge).toBeGreaterThan(-360);
      hinge = pose.hinge;
    }
    // And back up, the legs folding down through the seat's plane again to where they stood.
    matches(await drive(-40.001), -40.001);
    matches(await drive(0), 0);
    // In one drive, the walk follows the swing as it goes: the same poses as by small steps.
    for (const rz of [-40, -41, -45]) {
      await drive(0);
      const pose = await drive(rz);
      expect(pose.outcome).toEqual({ refusal: null, note: null });
      matches(pose, rz);
    }
  });
});
