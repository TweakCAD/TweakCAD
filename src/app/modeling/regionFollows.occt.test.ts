/**
 * An extrude's profile after its sketch is edited, on the real kernel: a
 * circle drawn inside the picked region makes a hole in the extrude, and a
 * line across it leaves the extrude whole, its panel listing both pieces.
 * Neither leaves a profile the panel calls missing.
 */
import { existsSync, realpathSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { make_gcs_wrapper, type GcsWrapper } from '@salusoft89/planegcs';
import { OcctKernel } from 'occt-wasm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seededIds, type Json } from '@tweakcad/editor';
import { EvaluationService } from '@tweakcad/worker/src/v2/service/service';
import type { Display } from '@tweakcad/worker/src/v2/service/types';
import { createAiContext } from '../../ai/context';
import { storeTransactions } from '../../ai/document';
import { executeTool, type ToolRun } from '../../ai/executor';
import { bootApp, type AppServiceClient, type AppServices } from '../services';
import { MemoryWorkingCopy } from '../storage/workingCopy';
import { readExtrude } from './extrude';
import { isMissingProfile, profilesLabel } from './profiles';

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

function client(): AppServiceClient {
  return {
    init: () => Promise.resolve({ loadTimeMs: 0 }),
    evaluate: (doc) => Promise.resolve(service.evaluate(doc as Json)),
    pick: (target, options) => Promise.resolve(service.pick(target, options)),
    exportFile: (format, scope, options) => Promise.resolve(service.exportFile(format, scope, options)),
    properties: (key) => Promise.resolve(service.properties(key)),
    measure: (kind, targets) => Promise.resolve(service.measure(kind, targets)),
    resolve: (record, scope) => Promise.resolve(service.resolve(record, scope)),
    externalCurves: (key, mode, frame) => Promise.resolve(service.externalCurves(key, mode, frame)),
  };
}

async function call<T = Json>(run: ToolRun, name: string, input: Json = {}): Promise<T> {
  const r = await executeTool(name, input, run);
  if (!r.ok) throw new Error(`${name}: ${r.error.code}: ${r.error.message}`);
  return r.value as T;
}

async function settled(s: AppServices): Promise<Display> {
  do await s.scheduler.whenIdle();
  while (s.scheduler.busy);
  const display = s.display.getState().display;
  if (!display) throw new Error('nothing shown');
  return display;
}

function volume(display: Display, part: string): number {
  let v = 0;
  for (const b of display.definitions[display.parts[part] as number]?.bodies ?? []) {
    const m = service.measure('volume', [b.key]);
    if ('value' in m) v += m.value;
  }
  return v;
}

/** A 60 × 30 plate extruded 5 mm from its sketch's one region. */
async function plate(seed: number) {
  const { services: s } = await bootApp({
    client: client(),
    workingCopy: new MemoryWorkingCopy(),
    localId: null,
    ids: seededIds(seed),
    name: () => 'plate',
  });
  const ctx = createAiContext({ services: s, solver: () => Promise.resolve(gcs) });
  const run: ToolRun = { ctx, transactions: storeTransactions(ctx) };
  const { sketch } = await call<{ sketch: string }>(run, 'sketch_create', { on: 'xy' });
  await call(run, 'sketch_draw_rectangle', { sketch, from: [0, 0], to: [60, 30] });
  const { feature } = await call<{ feature: string }>(run, 'feature_extrude', { sketch, distance: 5 });
  const display = await settled(s);
  const part = Object.keys(display.parts)[0] as string;
  expect(volume(display, part)).toBeCloseTo(9000, 3);
  return { s, run, sketch, feature, part };
}

describe("an extrude's profile through an edit of its sketch", { timeout: 120_000 }, () => {
  it('takes a circle drawn inside its region as a hole, and lists one profile, none missing', async () => {
    const { s, run, sketch, feature, part } = await plate(41);
    await call(run, 'sketch_draw_circle', { sketch, center: [30, 15], radius: 5 });
    const display = await settled(s);
    expect(display.pauses).toEqual([]);
    expect(volume(display, part)).toBeCloseTo(9000 - Math.PI * 25 * 5, 3);
    const read = readExtrude(s.editor.document, part, feature);
    expect(read?.profiles).toHaveLength(1);
    expect(read?.profiles.some(isMissingProfile)).toBe(false);
    s.dispose();
  });

  it('builds both pieces of a region a line divides, and lists both, none missing', async () => {
    const { s, run, sketch, feature, part } = await plate(43);
    await call(run, 'sketch_draw_line', {
      sketch,
      points: [
        [20, -5],
        [20, 35],
      ],
    });
    const display = await settled(s);
    expect(display.pauses).toEqual([]);
    expect(volume(display, part)).toBeCloseTo(9000, 3);
    const read = readExtrude(s.editor.document, part, feature);
    expect(read?.profiles).toHaveLength(2);
    expect(read?.profiles.some(isMissingProfile)).toBe(false);
    expect(profilesLabel(read?.profiles ?? [], 'Sketch 1')).toBe('2 profiles from Sketch 1');
    s.dispose();
  });
});
