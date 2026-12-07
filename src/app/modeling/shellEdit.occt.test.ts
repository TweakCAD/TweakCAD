/**
 * Editing a shell as its panel does, on the real kernel: with its only
 * removed face taken out of the list, the view rolls back to the state
 * before the shell, and a click on a face there is taken with its body.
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
import type { Key } from '@tweakcad/worker/src/v2/service/types';
import { bootApp, type AppServiceClient, type AppServices } from '../services';
import { MemoryWorkingCopy } from '../storage/workingCopy';
import { buildShell, newShellForm, readShell, withShellFaces } from './bodyFeatures';
import { pickBody, shellOwnersBefore } from './BodyPanels';
import { candidateFeature, editTarget, newTarget, ValueSlots, writeFeature } from './feature';
import { pickFor } from './picks';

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
    evaluate: (doc, options) => Promise.resolve(s.evaluate(doc as Json, options)),
    pick: (target, options) => Promise.resolve(s.pick(target, options)),
    exportFile: (format, scope, options) => Promise.resolve(s.exportFile(format, scope, options)),
    properties: (key) => Promise.resolve(s.properties(key)),
    externalCurves: (key, mode, frame) => Promise.resolve(s.externalCurves(key, mode, frame)),
    measure: (kind, targets) => Promise.resolve(s.measure(kind, targets)),
    resolve: (record, scope) => Promise.resolve(s.resolve(record, scope)),
    bodiesBefore: (scope, records, options) => Promise.resolve(s.bodiesBefore(scope, records, options)),
  };
}

async function settled(s: AppServices): Promise<void> {
  do await s.scheduler.whenIdle();
  while (s.scheduler.busy);
}

async function boot(evaluator: EvaluationService): Promise<AppServices> {
  const { services } = await bootApp({
    client: client(evaluator),
    workingCopy: new MemoryWorkingCopy(),
    localId: null,
    ids: seededIds(21),
    name: () => 'shell',
  });
  return services;
}

/** True when the display gives `face` the body it shows. */
function shownBodyOf(s: AppServices, face: Key): boolean {
  const display = s.display.getState().display;
  const body = display?.entities[face]?.body;
  return body !== null && body !== undefined && display?.entities[body]?.shown === true;
}

/** The shown face whose outward normal is `normal`. */
async function faceFacing(s: AppServices, normal: [number, number, number]): Promise<Key> {
  const display = s.display.getState().display;
  for (const e of display?.entities ?? []) {
    if (e.kind !== 'face' || !e.shown) continue;
    const n = (await s.client.properties(e.key))?.measures.normal;
    if (n && n.every((c, i) => Math.abs(c - normal[i]!) < 1e-9)) return e.key;
  }
  throw new Error(`no face facing ${normal.join(',')}`);
}

describe('editing a shell', { timeout: 60_000 }, () => {
  it('takes a face clicked in the state before the shell once the face it removed is taken out', async () => {
    const d = new DocBuilder();
    const box = d.sketch('xz', (x) => x.rect(0, 0, 32, 16));
    d.extrude({ sketch: box.feature, profiles: [box.region([1, 1])], sides: [{ distance: '10 mm' }] });
    const s = await boot(service);
    s.editor.store.replace(d.document());
    await settled(s);
    const part = d.partId;

    // A shell opening the box's +x side, as the panel writes it.
    const added = newTarget(s.editor, part, 'Shell');
    const side = await faceFacing(s, [1, 0, 0]);
    const sideFace = await pickFor(s, added, { key: side });
    const sideBody = await pickBody(s, added, { key: side });
    if (!sideFace || !sideBody) throw new Error('the side face is not picked');
    const opened = withShellFaces(newShellForm(), [sideFace], sideBody);
    const first = buildShell(
      s.editor.document,
      added,
      { ...newShellForm(), ...opened },
      new ValueSlots(() => s.editor.newId('val')),
    );
    if (!first.ok) throw new Error(first.message);
    expect(writeFeature(s.editor, added, 'core.shell', first, 'Shell').ok).toBe(true);
    await settled(s);
    expect(s.display.getState().display?.pauses).toEqual([]);
    // The bottom, which the shell keeps as it was, lies on the shelled body.
    const keptOnShelled = shownBodyOf(s, await faceFacing(s, [0, -1, 0]));

    // Opened again, as from a file: the shelled body is the first state shown.
    const own = new EvaluationService(k, gcs);
    const e = await boot(own);
    e.editor.store.replace(s.editor.document);
    await settled(e);

    // Edited: the side face is taken out of the list; with nothing to build, the view shows the box before the shell.
    const target = editTarget(e.editor.document, part, added.feature, 'core.shell');
    if (!target) throw new Error('the shell is not edited');
    e.scheduler.setBefore({ part, feature: target.feature });
    const read = readShell(e.editor.document, part, target.base as Json);
    // The panel finds which body each stored face lies on.
    const form = { ...read, owners: await shellOwnersBefore(e, target, read.faces) };
    expect(form.owners).toHaveLength(1);
    const emptied = { ...form, ...withShellFaces(form, []) };
    const values = new ValueSlots(() => e.editor.newId('val'), target.base, e.editor.document);
    const built = buildShell(e.editor.document, target, emptied, values);
    if (built.ok) {
      const candidate = candidateFeature(e.editor.document, target, 'core.shell', built, (kind) =>
        e.editor.newId(kind),
      );
      e.scheduler.setPreview(candidate.ok ? candidate.doc : null);
    } else e.scheduler.setPreview(null);
    await settled(e);

    // The bottom, which the shell kept as it was, is clicked.
    const bottom = await faceFacing(e, [0, -1, 0]);
    expect(shownBodyOf(e, bottom)).toBe(true);
    expect(await pickFor(e, target, { key: bottom })).not.toBeNull();
    expect(await pickBody(e, target, { key: bottom })).not.toBeNull();
    expect(keptOnShelled).toBe(true);
    own.release();
  });
});
