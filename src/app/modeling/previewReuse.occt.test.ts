/**
 * A feature panel's OK commits the feature its preview built: the worker
 * takes it over from the preview's evaluation instead of building it again.
 */
import { existsSync, realpathSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { make_gcs_wrapper } from '@salusoft89/planegcs';
import { OcctKernel } from 'occt-wasm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seededIds, type Json } from '@tweakcad/editor';
import { DocBuilder } from '@tweakcad/worker/src/v2/docBuilder';
import { EvaluationService } from '@tweakcad/worker/src/v2/service/service';
import { raycast } from '@tweakcad/worker/src/v2/service/testKit';
import type { Display } from '@tweakcad/worker/src/v2/service/types';
import { bootApp, type AppServiceClient, type AppServices } from '../services';
import { MemoryWorkingCopy } from '../storage/workingCopy';
import { pickBody } from './BodyPanels';
import { buildShell, newShellForm } from './bodyFeatures';
import { buildExtrude, candidateDocument, writeExtrude, type ExtrudeForm } from './extrude';
import { candidateFeature, editTarget, newTarget, ValueSlots, writeFeature, type FeatureTarget } from './feature';
import { pickFor } from './picks';
import { profileOf, sketchesOf } from './profiles';

let k: OcctKernel;
let service: EvaluationService;
/** The displays the worker made, in order, with whether each was asked for as a preview. */
const evaluated: { preview: boolean; display: Display }[] = [];

beforeAll(async () => {
  k = await OcctKernel.init();
  const here = dirname(fileURLToPath(import.meta.url));
  const wasm = [3, 4, 5]
    .map((up) =>
      resolvePath(here, '../'.repeat(up), 'node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm'),
    )
    .find((p) => existsSync(p));
  if (!wasm) throw new Error('planegcs.wasm not found');
  service = new EvaluationService(k, await make_gcs_wrapper(realpathSync(wasm)));
}, 60_000);

afterAll(() => {
  service.release();
  k.releaseAll();
});

async function boot(): Promise<{ s: AppServices; part: string }> {
  // As the worker's client does, the scheduler's options reach the service.
  const client = {
    init: () => Promise.resolve({ loadTimeMs: 0 }),
    evaluate: (doc, options) => {
      const display = service.evaluate(doc as Json, options ?? {});
      evaluated.push({ preview: options?.preview === true, display });
      return Promise.resolve(display);
    },
    pick: (target, options) => Promise.resolve(service.pick(target, options)),
    resolve: (record, scope) => Promise.resolve(service.resolve(record, scope)),
    bodiesBefore: (scope, records, options) => Promise.resolve(service.bodiesBefore(scope, records, options)),
  } as AppServiceClient;
  const { services: s } = await bootApp({
    client,
    workingCopy: new MemoryWorkingCopy(),
    localId: null,
    ids: seededIds(7),
    name: () => 'reuse',
  });
  // A 40 × 30 × 10 plate, and a 10 × 10 square on XY for a second extrude.
  const d = new DocBuilder();
  const plate = d.sketch('xy', (x) => x.rect(0, 0, 40, 30));
  d.extrude({ sketch: plate.feature, profiles: [plate.region([1, 1])], sides: [{ distance: '10 mm' }] });
  d.sketch('xy', (x) => x.rect(50, 0, 10, 10));
  s.editor.store.replace(d.document());
  await settled(s);
  return { s, part: ((s.editor.document.root as Json).part as Json).id as string };
}

async function settled(s: AppServices): Promise<Display> {
  do await s.scheduler.whenIdle();
  while (s.scheduler.busy);
  const display = s.display.getState().display;
  if (!display) throw new Error('nothing shown');
  return display;
}

/** What a panel does from opening on `target` to OK: the preview of `write`'s candidate, then the write itself, then closing. */
async function previewThenOk(
  s: AppServices,
  target: FeatureTarget,
  candidate: () => Json,
  write: () => void,
): Promise<{ preview: Display; after: { preview: boolean; display: Display }[] }> {
  const { scheduler } = s;
  scheduler.setBefore({ part: target.part, feature: target.feature });
  scheduler.setPreview(candidate());
  const preview = await settled(s);
  expect(preview.pauses).toEqual([]);
  const mark = evaluated.length;
  write();
  // The panel closes: its effects are let go in the order the panel declared them.
  scheduler.setBefore(null);
  scheduler.setPreview(null);
  await settled(s);
  return { preview, after: evaluated.slice(mark) };
}

describe('OK after a preview', { timeout: 120_000 }, () => {
  it('takes the shell over from its preview', async () => {
    const { s, part } = await boot();
    const display = await settled(s);
    const target = newTarget(s.editor, part, 'Shell');
    const top = raycast(display, display.parts[part] as number, [10, 10, 50], [0, 0, -1]);
    if (!top) throw new Error('no plate');
    const face = await pickFor(s, target, { key: top.key });
    const body = await pickBody(s, target, { key: top.key });
    if (!face || !body) throw new Error('the picks were refused');
    const values = new ValueSlots(() => s.editor.newId('val'));
    const form = { ...newShellForm(), faces: [face], bodies: [body], thickness: '1' };
    const built = () => {
      const b = buildShell(s.editor.document, target, form, values);
      if (!b.ok) throw new Error(b.message);
      return b;
    };
    const { after } = await previewThenOk(
      s,
      target,
      () => {
        const c = candidateFeature(s.editor.document, target, 'core.shell', built(), (kind) => s.editor.newId(kind));
        if (!c.ok) throw new Error(c.message);
        return c.doc;
      },
      () => {
        const r = writeFeature(s.editor, target, 'core.shell', built(), 'Shell');
        if (!r.ok) throw new Error(r.error.message);
      },
    );
    const committed = after.filter((e) => !e.preview);
    expect(committed.length).toBeGreaterThan(0);
    for (const { display: d } of committed) expect(d.timing.misses).toEqual([]);
    expect(committed.at(-1)?.display.pauses).toEqual([]);

    // Edited: a thicker wall, previewed, then OK.
    const edit = editTarget(s.editor.document, part, target.feature, 'core.shell');
    if (!edit) throw new Error('no shell to edit');
    const editValues = new ValueSlots(() => s.editor.newId('val'), edit.base, s.editor.document);
    const thicker = () => {
      const b = buildShell(s.editor.document, edit, { ...form, thickness: '2' }, editValues);
      if (!b.ok) throw new Error(b.message);
      return b;
    };
    const edited = await previewThenOk(
      s,
      edit,
      () => {
        const c = candidateFeature(s.editor.document, edit, 'core.shell', thicker(), (kind) => s.editor.newId(kind));
        if (!c.ok) throw new Error(c.message);
        return c.doc;
      },
      () => {
        const r = writeFeature(s.editor, edit, 'core.shell', thicker(), 'Shell');
        if (!r.ok) throw new Error(r.error.message);
      },
    );
    const recommitted = edited.after.filter((e) => !e.preview);
    expect(recommitted.length).toBeGreaterThan(0);
    for (const { display: d } of recommitted) expect(d.timing.misses).toEqual([]);
  });

  it('takes an extrude over from its preview', async () => {
    const { s, part } = await boot();
    const target = newTarget(s.editor, part, 'Extrude');
    const display = await settled(s);
    const sketch = sketchesOf(display, part).at(-1);
    const profile = await profileOf(s, part, (sketch?.regions[0] as { key: number }).key);
    if (!profile) throw new Error('no profile');
    const profiles = [profile];
    const values = new ValueSlots(() => s.editor.newId('val'));
    const form: ExtrudeForm = { extent: 'distance', distance: '5', reversed: false, operation: 'new', face: null };
    const built = () => {
      const b = buildExtrude(s.editor.document, target, form, profiles, values);
      if (!b.ok) throw new Error(b.message);
      return b;
    };
    const { after } = await previewThenOk(
      s,
      target,
      () => {
        const c = candidateDocument(s.editor.document, target, built(), profiles, (kind) => s.editor.newId(kind));
        if (!c.ok) throw new Error(c.message);
        return c.doc;
      },
      () => {
        const r = writeExtrude(s.editor, target, built(), profiles);
        if (!r.ok) throw new Error(r.error.message);
      },
    );
    const committed = after.filter((e) => !e.preview);
    for (const { display: d } of committed) expect(d.timing.misses).toEqual([]);
  });
});
