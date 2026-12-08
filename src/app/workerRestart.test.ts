/**
 * The app over the real `ServiceClient`, its worker an in-thread stand-in
 * reached through a message channel: what a restart of the worker does to
 * displays and picks.
 */
import * as Comlink from 'comlink';
import { describe, expect, it } from 'vitest';
import { seededIds, type Json } from '@tweakcad/editor';
import { ServiceClient } from '@tweakcad/worker/src/v2/service/client';
import type { BodyDisplay, Display, EvaluateServiceOptions, PickTarget } from '@tweakcad/worker/src/v2/service/types';
import { bootApp } from './services';
import { MemoryWorkingCopy } from './storage/workingCopy';

/**
 * One worker: displays numbered from 1, as each real worker numbers them, and
 * evaluates that wait while `hang` is set. With `body`, each display shows
 * one body, its geometry numbered 1 as a worker numbers its first, and kept
 * when the client says it holds it.
 */
class StandInWorker {
  generation = 0;
  picks: PickTarget[] = [];
  constructor(
    readonly hang: () => boolean,
    readonly body = false,
  ) {}
  /** Unanswered while `hang` is set, as the answer to init waits behind a build that does not end. */
  init(): Promise<{ loadTimeMs: number }> | { loadTimeMs: number } {
    if (this.hang()) return new Promise(() => undefined);
    return { loadTimeMs: 0 };
  }
  connect() {}
  evaluateChange() {
    return null;
  }
  evaluate(_doc: unknown, options?: EvaluateServiceOptions): Promise<Display> | Display {
    if (this.hang()) return new Promise<Display>(() => undefined);
    const kept = options?.held?.includes(1) ?? false;
    const bodies = this.body ? [standInBody(kept)] : [];
    return {
      generation: ++this.generation,
      definitions: this.body
        ? [{ index: 0, part: 'p', variant: '', rollback: null, bodies, sketches: [], construction: [], threads: [] }]
        : [],
      parts: {},
      assemblies: [],
      entities: [],
      pauses: [],
      stale: [],
      outOfDate: [],
      timing: { evaluate: 0, display: 0, resumed: 0 },
    };
  }
  bodiesBefore() {
    return { generation: this.generation, bodies: [], references: [] };
  }
  pick(target: PickTarget) {
    this.picks.push(target);
    return { reference: { entity: {} }, names: {} };
  }
}

function standInBody(kept: boolean): BodyDisplay {
  const empty = kept ? 0 : 9;
  return {
    key: 1,
    id: 'b1',
    feature: 'f',
    name: 'Body 1',
    color: '#6699cc',
    opacity: 1,
    visible: true,
    faceStyles: [],
    mesh: {
      positions: new Float32Array(empty),
      normals: new Float32Array(empty),
      indices: new Uint32Array(0),
      faces: new Uint32Array(0),
      segments: new Float32Array(empty),
      edges: new Uint32Array(0),
      points: new Float32Array(0),
      vertices: new Uint32Array(0),
    },
    geometry: 1,
    ...(kept ? { kept: true as const } : {}),
  };
}

function standInClient(hang: () => boolean, body = false) {
  const workers: StandInWorker[] = [];
  const client = new ServiceClient(() => {
    const { port1, port2 } = new MessageChannel();
    const worker = new StandInWorker(hang, body);
    workers.push(worker);
    Comlink.expose(worker, port2);
    return Object.assign(port1, {
      terminate: () => {
        port1.close();
        port2.close();
      },
    }) as unknown as Worker;
  });
  return { client, workers };
}

describe('a restart of the worker', () => {
  it("numbers the new worker's displays past the old ones, so a pick that spans the restart is refused", async () => {
    let hang = false;
    const { client, workers } = standInClient(() => hang);
    const { services } = await bootApp({
      client,
      workingCopy: new MemoryWorkingCopy(),
      localId: null,
      ids: seededIds(9),
      name: () => 'restart',
    });
    await services.whenShown();
    const first = services.display.getState().display?.generation as number;

    // A preview starts and builds on and on; a click on the model shown is picked once the build ends.
    hang = true;
    const { editor, scheduler } = services;
    const part = ((editor.document.root as Json).part as Json).id as string;
    const parts = editor.document.parts as Json[];
    scheduler.setBefore({ part, feature: 'feat_slow' });
    scheduler.setPreview({
      ...editor.document,
      parts: parts.map((p) =>
        p.id === part ? { ...p, timeline: [...(p.timeline as Json[]), { id: 'feat_slow' }] } : p,
      ),
    });
    await new Promise((r) => setTimeout(r, 10));
    const pick = services.pick({ key: 7 });

    // Cancel: the build is stopped by a restart, and the document is shown from the new worker.
    hang = false;
    scheduler.setBefore(null);
    scheduler.setPreview(null);
    await services.whenShown();
    expect(workers).toHaveLength(2);
    const shown = services.display.getState().display?.generation as number;
    expect(workers[1]?.generation).toBe(1);
    expect(shown).toBeGreaterThan(first);
    // The key came from a display of the old worker: the pick is refused, not asked of the new one.
    expect(await pick).toBeNull();
    expect(workers[1]?.picks).toEqual([]);
  });

  it("numbers the new worker's geometries past the old ones, so a body of the new document never draws an old body's buffers", async () => {
    const { client, workers } = standInClient(() => false, true);
    const geometryOf = (d: Display) => d.definitions[0]?.bodies[0]?.geometry;
    const before = await client.evaluate({});
    client.restart();
    const after = await client.evaluate({});
    expect(workers).toHaveLength(2);
    // Both workers call their first geometry 1; the client tells them apart.
    expect(geometryOf(before)).toBe(1);
    expect(geometryOf(after)).not.toBe(geometryOf(before));
    // The new worker's geometry, held by the client, is kept by its own number and shown under the same one.
    const again = await client.evaluate({ again: true });
    const body = again.definitions[0]?.bodies[0];
    expect([body?.kept, body?.mesh.segments.length, geometryOf(again)]).toEqual([undefined, 9, geometryOf(after)]);
    client.restart();
  });

  it('reports the kernel loaded once a fresh worker answers, when the build a new document stops held the first answer back', async () => {
    let hang = true;
    const { client, workers } = standInClient(() => hang);
    const { services } = await bootApp({
      client,
      workingCopy: new MemoryWorkingCopy(),
      localId: null,
      ids: seededIds(11),
      name: () => 'hung',
    });
    let failed: unknown = null;
    services.ready.catch((e: unknown) => (failed = e));
    await new Promise((r) => setTimeout(r, 10));
    expect(services.scheduler.evaluatingNow).toBe(true);
    // New: the stuck worker is restarted, and the new document builds on a fresh one.
    hang = false;
    services.session.newDocument();
    await services.whenShown();
    expect(workers).toHaveLength(2);
    await expect(services.ready).resolves.toEqual({ loadTimeMs: 0 });
    expect(failed).toBeNull();
    expect(services.display.getState().error).toBeNull();
  });

  it('reports the kernel loaded once a fresh worker answers, when a file opened during the first build stops it', async () => {
    let hang = true;
    const { client, workers } = standInClient(() => hang);
    const { services } = await bootApp({
      client,
      workingCopy: new MemoryWorkingCopy(),
      localId: null,
      ids: seededIds(13),
      name: () => 'restored',
    });
    let failed: unknown = null;
    services.ready.catch((e: unknown) => (failed = e));
    const text = services.editor.save();
    await new Promise((r) => setTimeout(r, 10));
    expect(services.scheduler.evaluatingNow).toBe(true);
    // A file opened while the first build runs: the worker is restarted, and the file builds on a fresh one.
    hang = false;
    expect(services.session.openText(text, { filename: 'other.cadjson', handle: null }).ok).toBe(true);
    await services.whenShown();
    expect(workers).toHaveLength(2);
    await expect(services.ready).resolves.toEqual({ loadTimeMs: 0 });
    expect(failed).toBeNull();
    expect(services.display.getState().error).toBeNull();
  });
});
