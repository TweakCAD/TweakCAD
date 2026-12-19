/**
 * The Draft and Coil panels' models on the real kernel: faces and planes
 * picked as the panels pick them (through the app's pick, against the state
 * the feature starts from), written as one undo step, and the evaluation
 * shows the drafted or coiled body with nothing paused.
 */
import { existsSync, realpathSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { make_gcs_wrapper, type GcsWrapper } from '@salusoft89/planegcs';
import { OcctKernel } from 'occt-wasm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seededIds, type Json } from '@tweakcad/editor';
import { DocBuilder } from '@tweakcad/worker/src/v2/docBuilder';
import { EvaluationService } from '@tweakcad/worker/src/v2/service/service';
import { raycast } from '@tweakcad/worker/src/v2/service/testKit';
import type { Display, Key } from '@tweakcad/worker/src/v2/service/types';
import { bootApp, type AppServiceClient, type AppServices } from '../services';
import { MemoryWorkingCopy } from '../storage/workingCopy';
import { buildCoil, newCoilForm, readCoil } from './coil';
import { centreAt } from './CoilPanel';
import { buildDraft, newDraftForm, readDraft } from './draft';
import { draftFacePick, planeAt } from './DraftPanel';
import {
  editTarget,
  newTarget,
  ValueSlots,
  writeFeature,
  type Built,
  type FeatureTarget,
  type PickedRef,
} from './feature';

let k: OcctKernel;
let gcs: GcsWrapper;
let service: EvaluationService;

beforeAll(async () => {
  k = await OcctKernel.init();
  const here = dirname(fileURLToPath(import.meta.url));
  const wasm = [3, 4, 5]
    .map((up) =>
      resolvePath(here, '../'.repeat(up), 'node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm'),
    )
    .find((p) => existsSync(p));
  if (!wasm) throw new Error('planegcs.wasm not found');
  gcs = await make_gcs_wrapper(realpathSync(wasm));
  service = new EvaluationService(k, gcs);
}, 60_000);

afterAll(() => {
  service.release();
  k.releaseAll();
});

function client(s: EvaluationService): AppServiceClient {
  return {
    init: () => Promise.resolve({ loadTimeMs: 0 }),
    evaluate: (doc) => Promise.resolve(s.evaluate(doc as Json)),
    pick: (target, options) => Promise.resolve(s.pick(target, options)),
    exportFile: (format, scope, options) => Promise.resolve(s.exportFile(format, scope, options)),
    properties: (key) => Promise.resolve(s.properties(key)),
    externalCurves: (key, mode, frame) => Promise.resolve(s.externalCurves(key, mode, frame)),
    measure: (kind, targets) => Promise.resolve(s.measure(kind, targets)),
    resolve: (record, scope) => Promise.resolve(s.resolve(record, scope)),
    bodiesBefore: (scope, records, options) => Promise.resolve(s.bodiesBefore(scope, records, options)),
    tangentChainBefore: (scope, record) => Promise.resolve(s.tangentChainBefore(scope, record)),
  };
}

async function settled(s: AppServices): Promise<Display> {
  do await s.scheduler.whenIdle();
  while (s.scheduler.busy);
  const display = s.display.getState().display;
  if (!display) throw new Error('nothing shown');
  return display;
}

/** A 20 × 20 × 10 block standing on XY, centred on the origin, and a cylinder of radius 5, 20 high, beside it at x = 40. */
async function boot(): Promise<{ s: AppServices; part: string }> {
  const d = new DocBuilder();
  const block = d.sketch('xy', (x) => x.rect(-10, -10, 20, 20));
  d.extrude({ sketch: block.feature, profiles: [block.region([0, 0])], sides: [{ distance: '10 mm' }] });
  const round = d.sketch('xy', (x) => void x.circle(40, 0, 5));
  d.extrude({ sketch: round.feature, profiles: [round.region([40, 0])], sides: [{ distance: '20 mm' }] });
  const { services: s } = await bootApp({
    client: client(service),
    workingCopy: new MemoryWorkingCopy(),
    localId: null,
    ids: seededIds(31),
    name: () => 'draft-coil',
  });
  s.editor.store.replace(d.document());
  await settled(s);
  return { s, part: ((s.editor.document.root as Json).part as Json).id as string };
}

function volume(display: Display, part: string): number {
  let v = 0;
  for (const b of display.definitions[display.parts[part] as number]?.bodies ?? []) {
    const m = service.measure('volume', [b.key]);
    if ('value' in m) v += m.value;
  }
  return v;
}

function faceAt(display: Display, part: string, origin: [number, number, number], dir: [number, number, number]): Key {
  const hit = raycast(display, display.parts[part] as number, origin, dir);
  if (!hit) throw new Error('no face there');
  return hit.key;
}

function commit(s: AppServices, target: FeatureTarget, type: string, built: Built): void {
  if (!built.ok) throw new Error(built.message);
  const r = writeFeature(s.editor, target, type, built);
  if (!r.ok) throw new Error(r.error.message);
}

const slots = (s: AppServices) => new ValueSlots(() => s.editor.newId('val'));
const BLOCK = 20 * 20 * 10;
const ROUND = Math.PI * 25 * 20;
const lean = 10 * Math.tan((5 * Math.PI) / 180);
const frustum = (bottom: number, top: number) => (10 / 3) * (bottom ** 2 + top ** 2 + bottom * top);

describe('the Draft panel on the kernel', { timeout: 120_000 }, () => {
  it('drafts four sides picked about the top face, refuses a curved plane, and flips on edit', async () => {
    const { s, part } = await boot();
    let display = await settled(s);
    expect(volume(display, part)).toBeCloseTo(BLOCK + ROUND, 2);
    const target = newTarget(s.editor, part, 'Draft');
    const plane = await planeAt(s, target, { key: faceAt(display, part, [0, 0, 50], [0, 0, -1]) });
    if (!plane || 'hint' in plane) throw new Error('no plane');
    // A curved face is no plane.
    expect(await planeAt(s, target, { key: faceAt(display, part, [60, 0, 5], [-1, 0, 0]) })).toEqual({
      hint: 'This face is not flat',
    });
    const sides: PickedRef[] = [];
    for (const [o, dir] of [
      [
        [25, 0, 5],
        [-1, 0, 0],
      ],
      [
        [-50, 0, 5],
        [1, 0, 0],
      ],
      [
        [0, 50, 5],
        [0, -1, 0],
      ],
      [
        [0, -50, 5],
        [0, 1, 0],
      ],
    ] as [[number, number, number], [number, number, number]][]) {
      const picked = await draftFacePick(s, target, { key: faceAt(display, part, o, dir) }, true);
      if (!picked) throw new Error('no face');
      // Square sides meet at sharp corners: no tangent chain.
      expect(picked.chained).toEqual([]);
      sides.push(picked.face);
    }
    commit(
      s,
      target,
      'core.draft',
      buildDraft(s.editor.document, target, { ...newDraftForm(), plane, faces: sides, angle: '5' }, slots(s)),
    );
    display = await settled(s);
    expect(display.pauses).toEqual([]);
    expect(volume(display, part)).toBeCloseTo(frustum(20 + 2 * lean, 20) + ROUND, 2);

    // Edited with the pull flipped: the block narrows below its top instead.
    const edit = editTarget(s.editor.document, part, target.feature, 'core.draft');
    const form = readDraft(s.editor.document, part, edit?.base as Json);
    if (!edit || !form) throw new Error('not read back');
    expect(form.faces).toHaveLength(4);
    commit(
      s,
      edit,
      'core.draft',
      buildDraft(
        s.editor.document,
        edit,
        { ...form, flip: true },
        new ValueSlots(() => s.editor.newId('val'), edit.base, s.editor.document),
      ),
    );
    display = await settled(s);
    expect(display.pauses).toEqual([]);
    expect(volume(display, part)).toBeCloseTo(frustum(20 - 2 * lean, 20) + ROUND, 2);
  });
});

describe('the Coil panel on the kernel', { timeout: 120_000 }, () => {
  it('cuts a coil about a cylinder top edge picked as its centre, down from its top face, and reads it back', async () => {
    const { s, part } = await boot();
    let display = await settled(s);
    const target = newTarget(s.editor, part, 'Coil');
    const top = await planeAt(s, target, { key: faceAt(display, part, [42, 0, 50], [0, 0, -1]) });
    if (!top || 'hint' in top) throw new Error('no plane');
    // The top face's rim: a ray just inside the cylinder's wall, at its top, finds the side; its circular edge is the centre.
    const edges =
      display.definitions[display.parts[part] as number]?.bodies.flatMap((b) => {
        const m = b.mesh;
        const out: Key[] = [];
        for (let i = 0; i + 2 < m.edges.length; i += 3) out.push(m.edges[i + 2] as number);
        return out;
      }) ?? [];
    let centre: PickedRef | null = null;
    for (const key of edges) {
      const p = await s.client.properties(key);
      if (
        p?.measures.curve === 'circle' &&
        p.measures.center &&
        Math.abs((p.measures.center[2] as number) - 20) < 1e-6
      ) {
        const r = await centreAt(s, target, { key });
        if (r && !('hint' in r)) centre = r;
      }
    }
    if (!centre) throw new Error('no centre');
    // A straight edge of the block is no centre.
    const straight = edges.find((key) => service.properties(key)?.measures.curve === 'line');
    expect(await centreAt(s, target, { key: straight as Key })).toEqual({
      hint: 'Pick a circular edge, a point or a vertex',
    });

    const form = {
      ...newCoilForm(true),
      plane: top,
      centre,
      flip: true,
      diameter: '10',
      type: 'turnsPitch' as const,
      turns: '4',
      pitch: '3',
      section: 'triangleExternal' as const,
      size: '1.5',
      operation: 'cut' as const,
    };
    commit(s, target, 'core.coil', buildCoil(s.editor.document, target, form, slots(s)));
    display = await settled(s);
    expect(display.pauses).toEqual([]);
    const cut = BLOCK + ROUND - volume(display, part);
    // The part of the section inside the wall (a trapezoid of 0.731 mm² at a mean radius of 4.639) swept
    // over 4 turns, less the bit above the top face where the coil starts.
    expect(cut).toBeGreaterThan(83);
    expect(cut).toBeLessThan(0.7307 * 2 * Math.PI * 4.639 * 4);
    const read = readCoil(
      s.editor.document,
      part,
      editTarget(s.editor.document, part, target.feature, 'core.coil')?.base as Json,
    );
    expect(read).toMatchObject({ type: 'turnsPitch', turns: '4', pitch: '3', flip: true, operation: 'cut' });
  });
});
