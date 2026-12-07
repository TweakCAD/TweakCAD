/**
 * The app over the real `ServiceClient`, its worker an in-thread stand-in
 * reached through a message channel: what a restart of the worker does to
 * displays and picks.
 */
import * as Comlink from 'comlink';
import { describe, expect, it } from 'vitest';
import { seededIds, type Json } from '@tweakcad/editor';
import { ServiceClient } from '@tweakcad/worker/src/v2/service/client';
import type { Display, PickTarget } from '@tweakcad/worker/src/v2/service/types';
import { bootApp } from './services';
import { MemoryWorkingCopy } from './storage/workingCopy';

/** One worker: displays numbered from 1, as each real worker numbers them, and evaluates that wait while `hang` is set. */
class StandInWorker {
  generation = 0;
  picks: PickTarget[] = [];
  constructor(readonly hang: () => boolean) {}
  /** Unanswered while `hang` is set, as the answer to init waits behind a build that does not end. */
  init(): Promise<{ loadTimeMs: number }> | { loadTimeMs: number } {
    if (this.hang()) return new Promise(() => undefined);
    return { loadTimeMs: 0 };
  }
  connect() {}
  evaluateChange() {
    return null;
  }
  evaluate(): Promise<Display> | Display {
    if (this.hang()) return new Promise<Display>(() => undefined);
    return {
      generation: ++this.generation,
      definitions: [],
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

function standInClient(hang: () => boolean) {
  const workers: StandInWorker[] = [];
  const client = new ServiceClient(() => {
    const { port1, port2 } = new MessageChannel();
    const worker = new StandInWorker(hang);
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
});
