/**
 * The development handle's export: the bytes the Export menu writes, through
 * the same path, without the browser's Save dialog.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OcctKernel } from 'occt-wasm';
import { seededIds, type Json } from '@tweakcad/editor';
import { DocBuilder } from '@tweakcad/worker/src/v2/docBuilder';
import { box } from '@tweakcad/worker/src/v2/primitivesDocs';
import { EvaluationService } from '@tweakcad/worker/src/v2/service/service';
import { bootApp, type AppServiceClient, type AppServices } from './services';
import { MemoryWorkingCopy } from './storage/workingCopy';
import { installDevHandle } from './devHandle';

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
    exportFile: (format, scope, options) => Promise.resolve(service.exportFile(format, scope, options)),
    billOfMaterials: (assembly) => Promise.resolve(service.billOfMaterials(assembly)),
    properties: (key) => Promise.resolve(service.properties(key)),
    externalCurves: (key, mode, frame) => Promise.resolve(service.externalCurves(key, mode, frame)),
    measure: (kind, targets) => Promise.resolve(service.measure(kind, targets)),
    resolve: (record, scope) => Promise.resolve(service.resolve(record, scope)),
  } as AppServiceClient;
}

async function settled(s: AppServices): Promise<void> {
  do await s.scheduler.whenIdle();
  while (s.scheduler.busy);
}

/** Triangles in a binary STL. */
const triangles = (stl: Uint8Array) => new DataView(stl.buffer, stl.byteOffset, stl.byteLength).getUint32(80, true);

describe('the development handle', { timeout: 60_000 }, () => {
  it('exports the shown model, or chosen bodies, as the Export menu writes it', async () => {
    const { services: s } = await bootApp({
      client: client(),
      workingCopy: new MemoryWorkingCopy(),
      localId: null,
      ids: seededIds(31),
      name: () => 'handle',
    });
    const d = new DocBuilder();
    box(d, 10, 10, 10);
    box(d, 4, 4, 4, { at: [30, 0, 0] });
    s.editor.store.replace(d.document());
    await settled(s);
    const window = {} as Window;
    (globalThis as { window?: Window }).window = window;
    const uninstall = installDevHandle(s, () => null);
    const handle = window.__TWEAKCAD__;
    if (!handle) throw new Error('not installed');

    const all = await handle.export('stl');
    // The same bytes as the Export menu's path.
    expect(all).toEqual(await s.exportShown('stl'));
    expect(triangles(all as Uint8Array)).toBe(24);
    // One body, by its name as the browser shows it.
    const one = (await handle.export('stl', { bodies: ['Body 2'] })) as Uint8Array;
    expect(triangles(one)).toBe(12);
    // As base64, for page scripts that pass text.
    const text = (await handle.export('stl', { base64: true })) as string;
    expect(Uint8Array.from(atob(text), (c) => c.charCodeAt(0))).toEqual(all);
    const step = new TextDecoder().decode((await handle.export('step')) as Uint8Array);
    expect(step.startsWith('ISO-10303-21')).toBe(true);
    await expect(handle.export('stl', { bodies: ['Body 9'] })).rejects.toThrow('Body 9');

    uninstall();
    expect(window.__TWEAKCAD__).toBeUndefined();
    s.dispose();
  });
});
