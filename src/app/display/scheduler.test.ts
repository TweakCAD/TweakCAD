import { describe, expect, it } from 'vitest';
import { Editor, randomIds, type Doc, type Json } from '@tweakcad/editor';
import type { BeforeScope, Display, EvaluateServiceOptions, Progress } from '@tweakcad/worker/src/v2/service/types';
import { BuildStopped } from '@tweakcad/worker/src/v2/service/client';
import { setVisible } from '../attributes';
import { newDocument } from '../document';
import { pauseWarnings } from '../pauseNames';
import { NOT_COMPUTED, RebuildScheduler, rolledBefore, rolledThrough, type Evaluator } from './scheduler';
import { statusText } from './status';

function display(generation: number): Display {
  return {
    generation,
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

/** An evaluator whose calls resolve when the test says so. */
class ManualEvaluator implements Evaluator {
  readonly calls: {
    doc: unknown;
    options: EvaluateServiceOptions | undefined;
    resolve: () => void;
    reject: (e: Error) => void;
  }[] = [];
  private generation = 0;
  inFlight = 0;
  maxInFlight = 0;

  evaluate(doc: unknown, options?: EvaluateServiceOptions): Promise<Display> {
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    const generation = ++this.generation;
    return new Promise((resolve, reject) => {
      this.calls.push({
        doc,
        options,
        resolve: () => {
          this.inFlight--;
          resolve(display(generation));
        },
        reject: (e) => {
          this.inFlight--;
          reject(e);
        },
      });
    });
  }

  /** Settles the newest call and lets the scheduler react. */
  async finish(index = this.calls.length - 1): Promise<void> {
    this.calls[index]?.resolve();
    await new Promise((r) => setTimeout(r, 0));
  }
}

const docNamed = (name: string) => ({ ...newDocument({ ids: randomIds(), name }) });

describe('RebuildScheduler', () => {
  it('holds the editor changes while held, then evaluates the newest once; a hold with no change evaluates nothing', async () => {
    const evaluator = new ManualEvaluator();
    const editor = new Editor(docNamed('a'));
    const scheduler = new RebuildScheduler(evaluator);
    scheduler.attach(editor.store);
    await evaluator.finish();
    scheduler.hold(true);
    scheduler.hold(false);
    expect(evaluator.calls).toHaveLength(1);
    scheduler.hold(true);
    editor.dispatch({ type: 'renameDocument', name: 'b' });
    editor.dispatch({ type: 'renameDocument', name: 'c' });
    expect(evaluator.calls).toHaveLength(1);
    expect(scheduler.busy).toBe(false);
    expect(scheduler.store.getState().display?.generation).toBe(1);
    scheduler.hold(false);
    expect(evaluator.calls).toHaveLength(2);
    expect(evaluator.calls[1]?.doc).toBe(editor.document);
    await evaluator.finish();
    expect(scheduler.store.getState().display?.generation).toBe(2);
  });

  it('evaluates the current document when it attaches and publishes the display', async () => {
    const evaluator = new ManualEvaluator();
    const editor = new Editor(docNamed('a'));
    const scheduler = new RebuildScheduler(evaluator);
    scheduler.attach(editor.store);
    expect(evaluator.calls).toHaveLength(1);
    expect(scheduler.store.getState().evaluating).toBe(true);
    await evaluator.finish();
    const state = scheduler.store.getState();
    expect(state.display?.generation).toBe(1);
    expect(state.revision).toBe(editor.store.revision);
    expect(state.evaluating).toBe(false);
  });

  it('shows what the worker reports while it builds, and what an import holding the worker reports, until idle', async () => {
    const listeners: ((p: Progress) => void)[] = [];
    const evaluator = Object.assign(new ManualEvaluator(), {
      onProgress: (l: (p: Progress) => void) => {
        listeners.push(l);
        return () => listeners.splice(listeners.indexOf(l), 1);
      },
    });
    const post = (p: Progress) => listeners.forEach((l) => l(p));
    const scheduler = new RebuildScheduler(evaluator);
    const state = () => scheduler.store.getState();
    // Idle, nothing shows.
    post({ phase: 'reading' });
    expect(state().status).toBeNull();
    scheduler.attach(new Editor(docNamed('a')).store);
    expect(state().evaluating).toBe(true);
    expect(state().busySince).not.toBeNull();
    post({
      phase: 'building',
      done: 3,
      total: 9,
      kept: 2,
      part: 'part_1',
      feature: 'feat_1',
      name: 'Extrude 2',
      type: 'core.extrude',
    });
    expect(state().status).toEqual({ label: 'Building Extrude 2', done: 3, total: 9, stage: 'building' });
    expect(statusText(state().status)).toBe('Building Extrude 2 (4 of 9)');
    // What comes within 100 ms waits, and only the newest shows: the line does not change for every feature.
    post({
      phase: 'building',
      done: 4,
      total: 9,
      kept: 2,
      part: 'part_1',
      feature: 'feat_2',
      name: 'Extrude 3',
      type: 'core.extrude',
    });
    post({ phase: 'meshing', done: 0, total: 5 });
    expect(statusText(state().status)).toBe('Building Extrude 2 (4 of 9)');
    await new Promise((r) => setTimeout(r, 120));
    expect(statusText(state().status)).toBe('Meshing bodies (1 of 5)');
    await evaluator.finish();
    expect(state().status).toBeNull();
    expect(state().busySince).toBeNull();

    let release = () => {};
    const task = scheduler.exclusive(async () => {
      scheduler.report({ label: 'Checking sketches', done: 4, total: 40 });
      await new Promise<void>((r) => (release = r));
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(statusText(state().status, 12_400)).toBe('Checking sketches (5 of 40) · 12 s');
    release();
    await task;
    await evaluator.finish();
    expect(state().status).toBeNull();
    scheduler.dispose();
    expect(listeners).toHaveLength(0);
  });

  it('asks the worker to show a change only to what is shown from the evaluation it keeps', async () => {
    const evaluator = new ManualEvaluator();
    const editor = new Editor(docNamed('a'));
    const part = ((editor.document.parts as Json[])[0] as Json).id as string;
    const plane = { reference: { standard: { name: 'xy' } }, names: {} };
    const scheduler = new RebuildScheduler(evaluator);
    scheduler.attach(editor.store);
    const restyle = () => evaluator.calls.at(-1)?.options?.restyle;
    expect(restyle()).toBeUndefined();
    await evaluator.finish();
    setVisible(editor, part, plane, false);
    expect(restyle()).toBe(1);
    await evaluator.finish();
    // A change to what is built is evaluated.
    editor.dispatch({ type: 'renameDocument', name: 'b' });
    expect(restyle()).toBeUndefined();
    await evaluator.finish();
    setVisible(editor, part, plane, true);
    expect(restyle()).toBe(3);
    // A failed evaluate leaves the worker keeping nothing known.
    evaluator.calls.at(-1)?.reject(new Error('no'));
    await new Promise((r) => setTimeout(r, 0));
    setVisible(editor, part, plane, false);
    expect(restyle()).toBeUndefined();
    await evaluator.finish();
    // Work holding the worker evaluates documents of its own.
    await scheduler.exclusive(() => Promise.resolve());
    await evaluator.finish();
    expect(restyle()).toBeUndefined();
    setVisible(editor, part, plane, true);
    expect(restyle()).toBe(6);
  });

  it('keeps one evaluate in flight and lets the newest document win', async () => {
    const evaluator = new ManualEvaluator();
    const editor = new Editor(docNamed('a'));
    const scheduler = new RebuildScheduler(evaluator);
    scheduler.attach(editor.store);
    for (const name of ['b', 'c', 'd']) {
      expect(editor.dispatch({ type: 'renameDocument', name }).ok).toBe(true);
    }
    // Three changes while the first evaluate runs: no second call yet.
    expect(evaluator.calls).toHaveLength(1);
    await evaluator.finish(0);
    // The superseded result is not published; only the newest document is asked for.
    expect(scheduler.store.getState().display).toBeNull();
    expect(evaluator.calls).toHaveLength(2);
    expect((evaluator.calls[1]?.doc as { metadata: { name: string } }).metadata.name).toBe('d');
    await evaluator.finish(1);
    expect(scheduler.store.getState().display?.generation).toBe(2);
    expect(scheduler.store.getState().revision).toBe(editor.store.revision);
    expect(evaluator.maxInFlight).toBe(1);
  });

  it('follows undo and redo like any other change', async () => {
    const evaluator = new ManualEvaluator();
    const editor = new Editor(docNamed('a'));
    const scheduler = new RebuildScheduler(evaluator);
    scheduler.attach(editor.store);
    await evaluator.finish();
    editor.dispatch({ type: 'renameDocument', name: 'b' });
    await evaluator.finish();
    editor.undo();
    await evaluator.finish();
    const last = evaluator.calls[2]?.doc as { metadata: { name: string } };
    expect(last.metadata.name).toBe('a');
    expect(scheduler.store.getState().display?.generation).toBe(3);
  });

  it('keeps the last display and reports the error when an evaluate fails', async () => {
    const evaluator = new ManualEvaluator();
    const editor = new Editor(docNamed('a'));
    const scheduler = new RebuildScheduler(evaluator);
    scheduler.attach(editor.store);
    await evaluator.finish();
    editor.dispatch({ type: 'renameDocument', name: 'b' });
    evaluator.calls[1]?.reject(new Error('kernel gone'));
    await new Promise((r) => setTimeout(r, 0));
    const state = scheduler.store.getState();
    expect(state.display?.generation).toBe(1);
    expect(state.error).toBe('kernel gone');
    expect(state.evaluating).toBe(false);
    editor.dispatch({ type: 'renameDocument', name: 'c' });
    await evaluator.finish();
    expect(scheduler.store.getState().error).toBeNull();
  });

  it('resolves whenIdle after the newest display is published', async () => {
    const evaluator = new ManualEvaluator();
    const editor = new Editor(docNamed('a'));
    const scheduler = new RebuildScheduler(evaluator);
    scheduler.attach(editor.store);
    editor.dispatch({ type: 'renameDocument', name: 'b' });
    let idle = false;
    const done = scheduler.whenIdle().then(() => {
      idle = true;
    });
    await evaluator.finish(0);
    expect(idle).toBe(false);
    await evaluator.finish(1);
    await done;
    expect(idle).toBe(true);
    expect(scheduler.store.getState().display?.generation).toBe(2);
  });

  it('shows a preview document in place of the editor, then the newest editor document again', async () => {
    const evaluator = new ManualEvaluator();
    const editor = new Editor(docNamed('a'));
    const scheduler = new RebuildScheduler(evaluator);
    scheduler.attach(editor.store);
    await evaluator.finish();
    const name = (i: number) => (evaluator.calls[i]?.doc as { metadata: { name: string } }).metadata.name;
    scheduler.setPreview(docNamed('candidate'));
    expect(scheduler.previewing).toBe(true);
    await evaluator.finish();
    expect(name(1)).toBe('candidate');
    expect(scheduler.store.getState().preview).toBe(true);
    // The committed display stays the editor's, for the browser to list.
    expect(scheduler.store.getState().committed?.generation).toBe(1);
    // An editor change while previewing is held back, and the same preview twice asks nothing.
    editor.dispatch({ type: 'renameDocument', name: 'b' });
    const preview = docNamed('again');
    scheduler.setPreview(preview);
    scheduler.setPreview(preview);
    await evaluator.finish();
    expect(evaluator.calls).toHaveLength(3);
    expect(name(2)).toBe('again');
    // Clearing it shows the editor's newest document.
    scheduler.setPreview(null);
    await evaluator.finish();
    expect(name(3)).toBe('b');
    const state = scheduler.store.getState();
    expect(state.preview).toBe(false);
    expect(state.revision).toBe(editor.store.revision);
    expect(state.display?.generation).toBe(4);
    expect(state.committed).toBe(state.display);
  });

  it('lists the state a panel works in after each display, without evaluating, until the panel lets go', async () => {
    const evaluator = new ManualEvaluator();
    const listed: { scope: BeforeScope; generation: number }[] = [];
    let latest = 0;
    const lister: Evaluator = {
      evaluate: (doc) => evaluator.evaluate(doc).then((d) => ((latest = d.generation), d)),
      bodiesBefore: (scope) => {
        listed.push({ scope, generation: latest });
        return Promise.resolve({
          generation: latest,
          bodies: [
            { key: latest, id: 'b', feature: 'feat_a', name: 'Body 1', color: '#6699cc', opacity: 1, visible: true },
          ],
          references: [],
        });
      },
    };
    const editor = new Editor(docNamed('a'));
    const scheduler = new RebuildScheduler(lister);
    scheduler.attach(editor.store);
    await evaluator.finish();
    expect(scheduler.store.getState().before).toBeNull();
    // Named while nothing is in flight: listed from the kept evaluation at once.
    scheduler.setBefore({ part: 'part_1', feature: 'feat_cut' });
    await scheduler.whenIdle();
    expect(scheduler.store.getState().before).toMatchObject({ part: 'part_1', feature: 'feat_cut', generation: 1 });
    // A preview's display is followed by a listing from its evaluation; naming the same state again asks nothing.
    scheduler.setPreview(docNamed('candidate'));
    scheduler.setBefore({ part: 'part_1', feature: 'feat_cut' });
    await evaluator.finish();
    await scheduler.whenIdle();
    expect(scheduler.store.getState().before?.generation).toBe(2);
    expect(scheduler.store.getState().before?.bodies[0]?.key).toBe(2);
    expect(listed).toHaveLength(2);
    expect(evaluator.calls).toHaveLength(2);
    scheduler.setBefore(null);
    expect(scheduler.store.getState().before).toBeNull();
    scheduler.setPreview(null);
    await evaluator.finish();
    await scheduler.whenIdle();
    expect(listed).toHaveLength(2);
    expect(scheduler.store.getState().before).toBeNull();
  });

  it('runs a task of its own on the worker alone, then shows the newest document again', async () => {
    const evaluator = new ManualEvaluator();
    const editor = new Editor(docNamed('a'));
    const scheduler = new RebuildScheduler(evaluator);
    scheduler.attach(editor.store);
    let release = () => {};
    const steps: string[] = [];
    const task = () => {
      steps.push('started');
      return new Promise<string>((resolve) => (release = () => resolve('converted')));
    };
    // It waits for the evaluate in flight.
    const outcome = scheduler.exclusive(task);
    await new Promise((r) => setTimeout(r, 0));
    expect(steps).toEqual([]);
    await evaluator.finish();
    expect(steps).toEqual(['started']);
    // A change made meanwhile waits, and so does anyone waiting for the shown document.
    editor.dispatch({ type: 'renameDocument', name: 'b' });
    expect(evaluator.calls).toHaveLength(1);
    expect(scheduler.busy).toBe(true);
    let idle = false;
    const done = scheduler.whenIdle().then(() => (idle = true));
    release();
    expect(await outcome).toBe('converted');
    // The worker's evaluation is the task's, so the newest document is evaluated again before anyone is let go.
    expect(evaluator.calls).toHaveLength(2);
    expect((evaluator.calls[1]?.doc as { metadata: { name: string } }).metadata.name).toBe('b');
    expect(idle).toBe(false);
    await evaluator.finish();
    await done;
    expect(scheduler.store.getState().display?.generation).toBe(2);
    // With no change meanwhile, the same document is evaluated again, and a failed task does the same.
    await expect(scheduler.exclusive(() => Promise.reject(new Error('unreadable')))).rejects.toThrow('unreadable');
    expect(evaluator.calls).toHaveLength(3);
    await evaluator.finish();
    expect(scheduler.busy).toBe(false);
  });

  it('stops following the editor once detached or disposed', async () => {
    const evaluator = new ManualEvaluator();
    const editor = new Editor(docNamed('a'));
    const scheduler = new RebuildScheduler(evaluator);
    const detach = scheduler.attach(editor.store);
    await evaluator.finish();
    detach();
    editor.dispatch({ type: 'renameDocument', name: 'b' });
    expect(evaluator.calls).toHaveLength(1);
    scheduler.dispose();
    scheduler.request(editor.document, editor.store.revision);
    expect(evaluator.calls).toHaveLength(1);
  });
});

/** A document source that holds one document and never changes it. */
function fixedSource(document: Doc) {
  return { document, revision: 1, onRebuild: () => () => undefined };
}

/** A document with one part whose timeline is `a`, `b` (holding `b1`) and `c`, shown at its end. */
function threeFeatures(): Doc {
  return {
    ...docNamed('part'),
    parts: [
      {
        id: 'part_1',
        timeline: [{ id: 'feat_a' }, { id: 'feat_b', children: [{ id: 'feat_b1' }] }, { id: 'feat_c' }],
        rollback: { end: {} },
      },
    ],
  } as Doc;
}

const rollbackOf = (doc: unknown): unknown =>
  ((doc as { parts: { rollback: unknown }[] }).parts[0] as { rollback: unknown }).rollback;
const nameOf = (doc: unknown): string => (doc as { metadata: { name: string } }).metadata.name;

describe('the part a panel works in', () => {
  it('rolls a document back to just before a feature, or to just after it', () => {
    const doc = threeFeatures();
    expect(rollbackOf(rolledBefore(doc, { part: 'part_1', feature: 'feat_b' }))).toEqual({ before: { id: 'feat_b' } });
    expect(rollbackOf(rolledThrough(doc, { part: 'part_1', feature: 'feat_b' }))).toEqual({ before: { id: 'feat_c' } });
    expect(rollbackOf(rolledThrough(doc, { part: 'part_1', feature: 'feat_c' }))).toEqual({ end: {} });
    // A feature inside another rolls back by the top-level row that holds it.
    expect(rollbackOf(rolledBefore(doc, { part: 'part_1', feature: 'feat_b1' }))).toEqual({ before: { id: 'feat_b' } });
    // The document itself, untouched, when it already stands there or does not hold the feature (a new one).
    expect(rolledThrough(doc, { part: 'part_1', feature: 'feat_c' })).toBe(doc);
    expect(rolledBefore(doc, { part: 'part_1', feature: 'feat_new' })).toBe(doc);
    expect(rolledBefore(doc, { part: 'part_2', feature: 'feat_b' })).toBe(doc);
    expect(rollbackOf(doc)).toEqual({ end: {} });
  });

  it('shows the part just before an edited feature, its preview while the input builds, and the state before it again when it does not', async () => {
    const evaluator = new ManualEvaluator();
    const doc = threeFeatures();
    const scheduler = new RebuildScheduler(evaluator);
    scheduler.attach(fixedSource(doc));
    await evaluator.finish();
    const committed = scheduler.store.getState().committed;
    const scope = { part: 'part_1', feature: 'feat_b' };
    const shown = () => rollbackOf(evaluator.calls.at(-1)?.doc);

    // The panel opens on feat_b: the part before it, shown from the kept evaluation.
    scheduler.setBefore(scope);
    expect(evaluator.calls).toHaveLength(2);
    expect(shown()).toEqual({ before: { id: 'feat_b' } });
    expect(evaluator.calls.at(-1)?.options).toMatchObject({ restyle: 1 });
    // Built only up to the rollback, should the worker not show it from the evaluation it keeps.
    expect(evaluator.calls.at(-1)?.options?.preview).toBe(true);
    await evaluator.finish();
    expect(scheduler.store.getState()).toMatchObject({ preview: true, candidate: false, committed });

    // Valid input: the preview, rolled back to just after feat_b, so feat_c does not show.
    const candidate = { ...threeFeatures(), metadata: { ...(doc.metadata as object), name: 'candidate' } } as Doc;
    scheduler.setPreview(candidate);
    expect(shown()).toEqual({ before: { id: 'feat_c' } });
    expect(nameOf(evaluator.calls.at(-1)?.doc)).toBe('candidate');
    // Asked for as a preview, which the worker builds only up to the rollback.
    expect(evaluator.calls.at(-1)?.options?.preview).toBe(true);
    await evaluator.finish();
    expect(scheduler.store.getState()).toMatchObject({ preview: true, candidate: true });

    // Invalid input: the part before feat_b, not the last preview.
    scheduler.setPreview(null);
    expect(evaluator.calls).toHaveLength(4);
    expect(shown()).toEqual({ before: { id: 'feat_b' } });
    expect(nameOf(evaluator.calls.at(-1)?.doc)).toBe('part');
    await evaluator.finish();
    expect(scheduler.store.getState()).toMatchObject({ preview: true, candidate: false, committed });

    // Valid again: a preview again.
    scheduler.setPreview({ ...candidate });
    expect(shown()).toEqual({ before: { id: 'feat_c' } });
    expect(nameOf(evaluator.calls.at(-1)?.doc)).toBe('candidate');
    await evaluator.finish();

    // Closed: the editor's document as it is.
    scheduler.setPreview(null);
    scheduler.setBefore(null);
    await evaluator.finish();
    await evaluator.finish();
    expect(evaluator.calls.at(-1)?.doc).toBe(doc);
    const state = scheduler.store.getState();
    expect(state.preview).toBe(false);
    expect(state.committed).toBe(state.display);
  });

  it('shows the editor document unchanged for a new feature, which goes in at the rollback', async () => {
    const evaluator = new ManualEvaluator();
    const doc = threeFeatures();
    const scheduler = new RebuildScheduler(evaluator);
    scheduler.attach(fixedSource(doc));
    await evaluator.finish();
    scheduler.setBefore({ part: 'part_1', feature: 'feat_new' });
    await scheduler.whenIdle();
    expect(evaluator.calls).toHaveLength(1);
    expect(scheduler.store.getState().preview).toBe(false);
    scheduler.setBefore(null);
    await scheduler.whenIdle();
    expect(evaluator.calls).toHaveLength(1);
  });
});

describe('the pauses of a display', () => {
  it("name a panel's new feature as its preview document names it, not by its id", async () => {
    const editor = new Editor(docNamed('a'));
    const pausedIn = (doc: Doc) => (JSON.stringify(doc).includes('feat_revolve') ? ['feat_revolve'] : []);
    const evaluator: Evaluator = {
      evaluate: (doc) =>
        Promise.resolve({
          ...display(1),
          pauses: pausedIn(doc as Doc).map((feature) => ({
            feature,
            message: 'only an axis in the plane of the profile is built yet',
          })),
        }),
    };
    const scheduler = new RebuildScheduler(evaluator);
    scheduler.attach(editor.store);
    await scheduler.whenIdle();
    const committed = scheduler.store.getState();
    // The panel's candidate: the editor's document with the new feature, which the editor's document lacks.
    const candidate = structuredClone(editor.document) as Json;
    candidate.parts = [{ id: 'part_1', timeline: [{ id: 'feat_revolve', type: 'core.revolve', name: 'Revolve 1' }] }];
    scheduler.setPreview(candidate as Doc);
    await scheduler.whenIdle();
    const shown = scheduler.store.getState();
    expect(shown.candidate).toBe(true);
    expect(pauseWarnings(committed.display, shown.display!, shown.document!)).toEqual([
      'Revolve 1: only an axis in the plane of the profile is built yet',
    ]);
  });

  it('are told once: a display with the same pause again adds nothing', () => {
    const doc = docNamed('a');
    const paused = { ...display(2), pauses: [{ feature: 'feat_x', message: 'broken' }] };
    expect(pauseWarnings(paused, { ...paused, generation: 3 }, doc)).toEqual([]);
    expect(pauseWarnings(null, paused, doc)).toEqual(['feat_x: broken']);
  });
});

/** A manual evaluator that can be restarted: every call waiting ends, as a worker that is stopped. */
class RestartableEvaluator extends ManualEvaluator {
  restarts = 0;
  restart(): void {
    this.restarts++;
    for (const call of this.calls) call.reject(new Error('The worker was restarted'));
  }
}

/**
 * A worker that also stops a build at its next feature boundary, keeping what
 * it built: the running evaluate fails with `BuildStopped`. In `longFeature`
 * the build is inside one feature that runs on, and a stop goes unheard.
 */
class StoppableEvaluator extends RestartableEvaluator {
  stops = 0;
  longFeature = false;
  stopBuild(): void {
    this.stops++;
    if (!this.longFeature) this.calls.at(-1)?.reject(new BuildStopped());
  }
}

describe('a build stopped at a feature boundary', () => {
  const STOP_AFTER = 20;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const withNew = (doc: Doc, inputs: Json = { thickness: '2 mm' }): Doc => {
    const part = (doc.parts as Json[])[0] as Json;
    return {
      ...doc,
      parts: [{ ...part, timeline: [...(part.timeline as Json[]), { id: 'feat_new', inputs }] }],
    } as Doc;
  };
  const open = async (evaluator: StoppableEvaluator, doc: Doc) => {
    const scheduler = new RebuildScheduler(evaluator, undefined, {}, undefined, STOP_AFTER);
    scheduler.attach(fixedSource(doc));
    await evaluator.finish();
    scheduler.setBefore({ part: 'part_1', feature: 'feat_new' });
    scheduler.setPreview(withNew(doc));
    expect(scheduler.evaluatingNow).toBe(true);
    return scheduler;
  };

  it('Cancel stops the preview at the next feature boundary and keeps the worker', async () => {
    const evaluator = new StoppableEvaluator();
    const doc = threeFeatures();
    const scheduler = await open(evaluator, doc);
    scheduler.setBefore(null);
    scheduler.setPreview(null);
    await wait(STOP_AFTER * 3);
    expect([evaluator.stops, evaluator.restarts]).toEqual([1, 0]);
    expect(evaluator.calls.at(-1)?.doc).toBe(doc);
    await evaluator.finish();
    expect(scheduler.store.getState()).toMatchObject({ evaluating: false, preview: false, error: null });
  });

  it('a newer form supersedes the preview building: it stops at a boundary, and only the newest is built, on the same worker', async () => {
    const evaluator = new StoppableEvaluator();
    const doc = threeFeatures();
    const scheduler = await open(evaluator, doc);
    const building = evaluator.calls.length;
    scheduler.setPreview(withNew(doc, { thickness: '1 mm' }));
    scheduler.setPreview(withNew(doc, { thickness: '3 mm' }));
    await wait(STOP_AFTER * 3);
    expect(evaluator.restarts).toBe(0);
    expect(evaluator.stops).toBeGreaterThan(0);
    expect(evaluator.calls).toHaveLength(building + 1);
    const thickness = (d: unknown) =>
      (d as { parts: { timeline: { inputs?: { thickness?: string } }[] }[] }).parts[0]?.timeline.at(-1)?.inputs
        ?.thickness;
    expect(thickness(evaluator.calls.at(-1)?.doc)).toBe('3 mm');
    await evaluator.finish();
    expect(scheduler.store.getState()).toMatchObject({ evaluating: false, preview: true, error: null });
  });

  it("a stop unheard inside a long feature restarts the worker on the timer it is given, though the page's own timers stall", async () => {
    const evaluator = new StoppableEvaluator();
    evaluator.longFeature = true;
    // The deadline is kept by the timer given (the app's watchdog); a hidden page's own timers may not fire for a minute.
    const due: (() => void)[] = [];
    const after = (_ms: number, fn: () => void) => {
      due.push(fn);
      return () => undefined;
    };
    const doc = threeFeatures();
    const scheduler = new RebuildScheduler(evaluator, undefined, {}, undefined, STOP_AFTER, after);
    scheduler.attach(fixedSource(doc));
    await evaluator.finish();
    scheduler.setBefore({ part: 'part_1', feature: 'feat_new' });
    scheduler.setPreview(withNew(doc));
    scheduler.setBefore(null);
    scheduler.setPreview(null);
    await wait(STOP_AFTER * 3);
    expect([evaluator.stops, evaluator.restarts, due.length]).toEqual([1, 0, 1]);
    due[0]?.();
    expect(evaluator.restarts).toBe(1);
    await wait(0);
    expect(evaluator.calls.at(-1)?.doc).toBe(doc);
  });

  it('a stop unheard inside a long feature restarts the worker once the wait is over', async () => {
    const evaluator = new StoppableEvaluator();
    evaluator.longFeature = true;
    const doc = threeFeatures();
    const scheduler = await open(evaluator, doc);
    scheduler.setBefore(null);
    scheduler.setPreview(null);
    await wait(STOP_AFTER / 4);
    expect([evaluator.stops, evaluator.restarts]).toEqual([1, 0]);
    await wait(STOP_AFTER * 3);
    expect(evaluator.restarts).toBe(1);
    expect(evaluator.calls.at(-1)?.doc).toBe(doc);
    await evaluator.finish();
    expect(scheduler.store.getState()).toMatchObject({ evaluating: false, error: null });
  });
});

describe('a panel closed while its preview builds', () => {
  const STOP_AFTER = 20;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** A new feature `feat_new` at the end of `doc`, as a panel's candidate document. */
  const withNew = (doc: Doc, inputs: Json = { thickness: '2 mm' }): Doc => {
    const part = (doc.parts as Json[])[0] as Json;
    return {
      ...doc,
      parts: [{ ...part, timeline: [...(part.timeline as Json[]), { id: 'feat_new', inputs }] }],
    } as Doc;
  };
  /** Opens a panel on a new feature and leaves its preview building. */
  const open = async (evaluator: RestartableEvaluator, source: { document: Doc }) => {
    const scheduler = new RebuildScheduler(evaluator, undefined, {}, undefined, STOP_AFTER);
    scheduler.attach(fixedSource(source.document));
    await evaluator.finish();
    scheduler.setBefore({ part: 'part_1', feature: 'feat_new' });
    scheduler.setPreview(withNew(source.document));
    expect(evaluator.calls.at(-1)?.options?.preview).toBe(true);
    expect(scheduler.evaluatingNow).toBe(true);
    return scheduler;
  };

  it('Cancel stops the worker, and the document as it was is built again', async () => {
    const evaluator = new RestartableEvaluator();
    const doc = threeFeatures();
    const scheduler = await open(evaluator, { document: doc });
    // Cancel: the panel lets go and writes nothing.
    scheduler.setBefore(null);
    scheduler.setPreview(null);
    await wait(STOP_AFTER * 3);
    expect(evaluator.restarts).toBe(1);
    expect(evaluator.calls.at(-1)?.doc).toBe(doc);
    expect(evaluator.calls.at(-1)?.options?.preview).toBeUndefined();
    await evaluator.finish();
    const state = scheduler.store.getState();
    expect(state).toMatchObject({ evaluating: false, preview: false, error: null });
    expect(state.committed).toBe(state.display);
  });

  it('OK waits for the build, which the committed document takes over', async () => {
    const evaluator = new RestartableEvaluator();
    const source = { document: threeFeatures() };
    const scheduler = await open(evaluator, source);
    // OK: the editor's document now holds the feature as the preview built it.
    const committed = withNew(source.document);
    scheduler.request(committed, 2);
    scheduler.setBefore(null);
    scheduler.setPreview(null);
    await wait(STOP_AFTER * 3);
    expect(evaluator.restarts).toBe(0);
    await evaluator.finish(1);
    await evaluator.finish();
    expect(evaluator.calls.at(-1)?.doc).toBe(committed);
  });

  it('Cancel after the preview is shown builds nothing of the preview, whatever order the panel lets go in', async () => {
    const evaluator = new RestartableEvaluator();
    const doc = threeFeatures();
    const scheduler = await open(evaluator, { document: doc });
    // The preview is built and shown: nothing runs in the worker.
    await evaluator.finish();
    expect(scheduler.evaluatingNow).toBe(false);
    const before = evaluator.calls.length;
    // Cancel: the panel names no state, then drops its preview, in one go.
    scheduler.setBefore(null);
    scheduler.setPreview(null);
    await wait(STOP_AFTER * 3);
    // Only the document as it is builds; the preview, unrolled, never does.
    expect(evaluator.calls.slice(before).map((c) => c.doc)).toEqual([doc]);
    expect(evaluator.restarts).toBe(0);
  });

  it('Cancel during previews made pick after pick stops the worker, and the badge times the build after it from its start', async () => {
    const evaluator = new RestartableEvaluator();
    const doc = threeFeatures();
    const scheduler = await open(evaluator, { document: doc });
    // Picks: each preview replaces the one building, which the worker stops.
    for (const thickness of ['1 mm', '3 mm']) {
      scheduler.setPreview(withNew(doc, { thickness }));
      await wait(STOP_AFTER * 3);
    }
    const restarts = evaluator.restarts;
    const busySince = scheduler.store.getState().busySince as number;
    await wait(STOP_AFTER);
    // Cancel: the preview building stops, and the document as it was builds.
    scheduler.setBefore(null);
    scheduler.setPreview(null);
    await wait(STOP_AFTER * 3);
    expect(evaluator.restarts).toBe(restarts + 1);
    expect(evaluator.calls.at(-1)?.doc).toBe(doc);
    expect(scheduler.store.getState().busySince).toBeGreaterThan(busySince);
    await evaluator.finish();
    expect(scheduler.store.getState()).toMatchObject({ evaluating: false, busySince: null });
  });

  it('a preview that ends soon after Cancel is not stopped', async () => {
    const evaluator = new RestartableEvaluator();
    const doc = threeFeatures();
    const scheduler = await open(evaluator, { document: doc });
    scheduler.setBefore(null);
    scheduler.setPreview(null);
    await evaluator.finish(1);
    await wait(STOP_AFTER * 3);
    expect(evaluator.restarts).toBe(0);
    await evaluator.finish();
    expect(evaluator.calls.at(-1)?.doc).toBe(doc);
  });

  it('two form changes while a preview builds: the worker stops, and only the newest is built and shown', async () => {
    const evaluator = new RestartableEvaluator();
    const doc = threeFeatures();
    const scheduler = await open(evaluator, { document: doc });
    const building = evaluator.calls.length;
    scheduler.setPreview(withNew(doc, { thickness: '1 mm' }));
    scheduler.setPreview(withNew(doc, { thickness: '3 mm' }));
    await wait(STOP_AFTER * 3);
    expect(evaluator.restarts).toBe(1);
    // The middle form never builds; the newest builds as a preview on the fresh worker.
    expect(evaluator.calls).toHaveLength(building + 1);
    const newest = evaluator.calls.at(-1);
    expect(newest?.options?.preview).toBe(true);
    const thickness = (d: unknown) =>
      (d as { parts: { timeline: { inputs?: { thickness?: string } }[] }[] }).parts[0]?.timeline.at(-1)?.inputs
        ?.thickness;
    expect(thickness(newest?.doc)).toBe('3 mm');
    await evaluator.finish();
    const state = scheduler.store.getState();
    expect(state).toMatchObject({ evaluating: false, candidate: true, error: null });
    expect(thickness(state.document)).toBe('3 mm');
  });

  it('a form change that keeps the feature as it builds leaves the build alone', async () => {
    const evaluator = new RestartableEvaluator();
    const doc = threeFeatures();
    const scheduler = await open(evaluator, { document: doc });
    scheduler.setPreview(withNew(doc));
    await wait(STOP_AFTER * 3);
    expect(evaluator.restarts).toBe(0);
  });

  it('an edited feature whose preview is cancelled stops the worker too', async () => {
    const evaluator = new RestartableEvaluator();
    const base = withNew(threeFeatures(), { thickness: '1 mm' });
    const scheduler = new RebuildScheduler(evaluator, undefined, {}, undefined, STOP_AFTER);
    scheduler.attach(fixedSource(base));
    await evaluator.finish();
    scheduler.setBefore({ part: 'part_1', feature: 'feat_new' });
    await evaluator.finish();
    scheduler.setPreview(withNew(threeFeatures(), { thickness: '20 mm' }));
    expect(scheduler.evaluatingNow).toBe(true);
    scheduler.setBefore(null);
    scheduler.setPreview(null);
    await wait(STOP_AFTER * 3);
    expect(evaluator.restarts).toBe(1);
    expect(evaluator.calls.at(-1)?.doc).toBe(base);
  });
});

/** A restartable evaluator that reports progress as a worker does. */
class ReportingEvaluator extends RestartableEvaluator {
  private listeners: ((p: Progress) => void)[] = [];
  onProgress(listener: (p: Progress) => void): () => void {
    this.listeners.push(listener);
    return () => (this.listeners = this.listeners.filter((l) => l !== listener));
  }
  building(feature: string, name: string): void {
    for (const l of this.listeners)
      l({ phase: 'building', done: 1, total: 3, kept: 0, part: 'part_1', feature, name, type: 'core.shell' });
  }
  meshing(): void {
    for (const l of this.listeners) l({ phase: 'meshing', done: 0, total: 1 });
  }
}

describe('Stop at a feature boundary', () => {
  class StoppableReporting extends ReportingEvaluator {
    stops = 0;
    stopBuild(): void {
      this.stops++;
      this.calls.at(-1)?.reject(new BuildStopped());
    }
  }

  it('ends the build of the document without restarting the worker, and shows it built up to the feature that was building', async () => {
    const evaluator = new StoppableReporting();
    const source = { document: threeFeatures() };
    const scheduler = new RebuildScheduler(evaluator);
    scheduler.attach(fixedSource(source.document));
    await evaluator.finish();
    const edited = { ...threeFeatures(), metadata: { ...(source.document.metadata as object), name: 'edited' } } as Doc;
    scheduler.request(edited, 2);
    evaluator.building('feat_b', 'Shell 1');
    expect(scheduler.stop()).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect([evaluator.stops, evaluator.restarts]).toEqual([1, 0]);
    const asked = evaluator.calls.at(-1);
    expect(rollbackOf(asked?.doc)).toEqual({ before: { id: 'feat_b' } });
    await evaluator.finish();
    const state = scheduler.store.getState();
    expect(state).toMatchObject({ evaluating: false, error: null });
    expect(state.stopped).toEqual({ part: 'part_1', feature: 'feat_b', name: 'Shell 1' });
  });
});

describe('a preview abandoned inside a long feature', () => {
  /** A worker whose build is inside one long feature: a stop is heard only when `boundary` ends it there. */
  class LongFeature extends ReportingEvaluator {
    stops = 0;
    stopBuild(): void {
      this.stops++;
    }
    boundary(): void {
      this.calls.at(-1)?.reject(new BuildStopped());
    }
  }
  const STOP_AFTER = 20;
  /** Thread 1 (feat_b) took 4 s of a 5 s build, by the document's last build times. */
  const timesFor = (doc: Doc) => {
    const known = { features: { 'part_1/feat_a': 500, 'part_1/feat_b': 4000, 'part_1/feat_c': 100 }, meshing: 400 };
    return { get: (id: string) => (id === doc.id ? known : undefined), set: () => undefined };
  };
  const edited = (doc: Doc): Doc => {
    const part = (doc.parts as Json[])[0] as Json;
    const timeline = (part.timeline as Json[]).map((f) => (f.id === 'feat_b' ? { ...f, inputs: { hand: 'left' } } : f));
    return { ...doc, parts: [{ ...part, timeline }] } as Doc;
  };
  /** Shows `doc`, edits Thread 1 in its panel, and cancels while its preview is inside it. */
  const cancelInside = async (scheduler: RebuildScheduler, evaluator: LongFeature, doc: Doc) => {
    scheduler.attach(fixedSource(doc));
    await evaluator.finish();
    scheduler.setBefore({ part: 'part_1', feature: 'feat_b' });
    scheduler.setPreview(edited(doc));
    // The state before Thread 1 is shown first; then its preview builds.
    await evaluator.finish();
    expect(evaluator.calls.at(-1)?.options?.preview).toBe(true);
    evaluator.building('feat_b', 'Thread 1');
    scheduler.setBefore(null);
    scheduler.setPreview(null);
  };

  it('Cancel waits for the feature rather than restart the worker, so the committed build is resumed, not built afresh', async () => {
    const evaluator = new LongFeature();
    const doc = threeFeatures();
    const deadlines: { ms: number; fn: () => void }[] = [];
    const after = (ms: number, fn: () => void) => {
      deadlines.push({ ms, fn });
      return () => undefined;
    };
    const scheduler = new RebuildScheduler(evaluator, undefined, {}, timesFor(doc), STOP_AFTER, after);
    await cancelInside(scheduler, evaluator, doc);
    expect(evaluator.stops).toBe(1);
    // The restart is due only after twice what the build has left, Thread 1 and meshing (4.4 s), not after STOP_AFTER.
    expect(deadlines).toHaveLength(1);
    expect(deadlines[0]!.ms).toBeGreaterThan(8000);
    expect(deadlines[0]!.ms).toBeLessThanOrEqual(2 * 4400 + STOP_AFTER);
    // The feature ends, the build stops there, and the document as it was is asked of the same worker.
    evaluator.boundary();
    await new Promise((r) => setTimeout(r, 0));
    expect(evaluator.restarts).toBe(0);
    expect(evaluator.calls.at(-1)?.doc).toBe(doc);
    await evaluator.finish();
    expect(scheduler.store.getState()).toMatchObject({ evaluating: false, preview: false, error: null });
  });

  it('Cancel shows the committed display at once, while the abandoned build runs on', async () => {
    const evaluator = new LongFeature();
    const doc = threeFeatures();
    const scheduler = new RebuildScheduler(evaluator, undefined, {}, timesFor(doc), STOP_AFTER, () => () => undefined);
    scheduler.attach(fixedSource(doc));
    await evaluator.finish();
    const committed = scheduler.store.getState().display;
    scheduler.setBefore({ part: 'part_1', feature: 'feat_b' });
    await evaluator.finish();
    // The panel shows the state before Thread 1, not the committed model; then its preview builds.
    expect(scheduler.store.getState()).toMatchObject({ preview: true });
    expect(scheduler.store.getState().display).not.toBe(committed);
    scheduler.setPreview(edited(doc));
    expect(evaluator.calls.at(-1)?.options?.preview).toBe(true);
    evaluator.building('feat_b', 'Thread 1');
    scheduler.setBefore(null);
    scheduler.setPreview(null);
    expect(scheduler.store.getState()).toMatchObject({
      display: committed,
      document: doc,
      preview: false,
      evaluating: true,
      background: true,
    });
    // Once the feature ends, the committed document builds, and its display replaces the one kept.
    evaluator.boundary();
    await new Promise((r) => setTimeout(r, 0));
    await evaluator.finish();
    expect(scheduler.store.getState()).toMatchObject({
      document: doc,
      preview: false,
      evaluating: false,
      background: false,
    });
    expect(scheduler.store.getState().committed).toBe(scheduler.store.getState().display);
  });

  it('a newer form of the feature restarts the worker at once: it builds the feature again, and takes over only what is before it', async () => {
    const evaluator = new LongFeature();
    const doc = threeFeatures();
    const deadlines: { ms: number; fn: () => void }[] = [];
    const after = (ms: number, fn: () => void) => {
      deadlines.push({ ms, fn });
      return () => undefined;
    };
    const scheduler = new RebuildScheduler(evaluator, undefined, {}, timesFor(doc), STOP_AFTER, after);
    scheduler.attach(fixedSource(doc));
    await evaluator.finish();
    scheduler.setBefore({ part: 'part_1', feature: 'feat_b' });
    scheduler.setPreview(edited(doc));
    await evaluator.finish();
    evaluator.building('feat_b', 'Thread 1');
    const newer = edited(doc);
    const part = (newer.parts as Json[])[0] as Json;
    (part.timeline as Json[])[1] = { ...((part.timeline as Json[])[1] as Json), inputs: { hand: 'left', size: 2 } };
    scheduler.setPreview(newer);
    expect(evaluator.stops).toBe(1);
    // Thread 1 and meshing have 4.4 s left; a restart costs only feat_a, 0.5 s.
    expect(deadlines.map((d) => d.ms)).toEqual([0]);
    deadlines[0]!.fn();
    expect(evaluator.restarts).toBe(1);
  });

  it('while Cancel waits for the feature, opening another panel restarts the worker at once', async () => {
    const evaluator = new LongFeature();
    const doc = threeFeatures();
    const deadlines: { ms: number; fn: () => void; cleared: boolean }[] = [];
    const after = (ms: number, fn: () => void) => {
      const d = { ms, fn, cleared: false };
      deadlines.push(d);
      return () => {
        d.cleared = true;
      };
    };
    const scheduler = new RebuildScheduler(evaluator, undefined, {}, timesFor(doc), STOP_AFTER, after);
    await cancelInside(scheduler, evaluator, doc);
    expect(deadlines.map((d) => d.ms > 8000)).toEqual([true]);
    expect(scheduler.store.getState().background).toBe(true);
    // The panel of feat_a shows the part before it: nothing of the kept evaluation is taken over.
    scheduler.setBefore({ part: 'part_1', feature: 'feat_a' });
    expect(scheduler.store.getState().background).toBe(false);
    expect(evaluator.stops).toBe(1);
    expect(deadlines.map((d) => [d.ms > 8000 ? 'long' : d.ms, d.cleared])).toEqual([
      ['long', true],
      [0, false],
    ]);
    deadlines[1]!.fn();
    expect(evaluator.restarts).toBe(1);
  });

  it('a preview shows nothing early: only a document a committed display was built from does', async () => {
    const evaluator = new LongFeature();
    const doc = threeFeatures();
    const scheduler = new RebuildScheduler(evaluator, undefined, {}, timesFor(doc), STOP_AFTER, () => () => undefined);
    scheduler.attach(fixedSource(doc));
    await evaluator.finish();
    const committed = scheduler.store.getState().display;
    scheduler.setPreview(edited(doc));
    expect(scheduler.store.getState().display).toBe(committed);
    await evaluator.finish();
    const preview = scheduler.store.getState().display;
    expect(preview).not.toBe(committed);
    // Another preview keeps the one shown until it is built.
    scheduler.setPreview(edited(edited(doc)));
    expect(scheduler.store.getState().display).toBe(preview);
  });

  it('without build times, the worker is restarted after STOP_AFTER as before', async () => {
    const evaluator = new LongFeature();
    const doc = threeFeatures();
    const deadlines: number[] = [];
    const after = (ms: number) => {
      deadlines.push(ms);
      return () => undefined;
    };
    const none = { get: () => undefined, set: () => undefined };
    const scheduler = new RebuildScheduler(evaluator, undefined, {}, none, STOP_AFTER, after);
    await cancelInside(scheduler, evaluator, doc);
    expect(deadlines).toEqual([STOP_AFTER]);
  });
});

describe('Stop on a build of the document', () => {
  /** A scheduler that has shown `doc` once and is building `edited` now. */
  const building = async (evaluator: ReportingEvaluator) => {
    const source = { document: threeFeatures() };
    const scheduler = new RebuildScheduler(evaluator);
    scheduler.attach(fixedSource(source.document));
    await evaluator.finish();
    const edited = { ...threeFeatures(), metadata: { ...(source.document.metadata as object), name: 'edited' } } as Doc;
    scheduler.request(edited, 2);
    return { scheduler, edited };
  };

  it('restarts the worker, keeps the document as edited, and shows it built up to the feature that was building', async () => {
    const evaluator = new ReportingEvaluator();
    const { scheduler, edited } = await building(evaluator);
    expect(scheduler.store.getState().stoppable).toBe(false);
    evaluator.building('feat_b', 'Shell 1');
    expect(scheduler.store.getState().stoppable).toBe(true);
    expect(scheduler.stop()).toBe(true);
    expect(evaluator.restarts).toBe(1);
    await new Promise((r) => setTimeout(r, 0));
    const asked = evaluator.calls.at(-1);
    expect(nameOf(asked?.doc)).toBe('edited');
    expect(rollbackOf(asked?.doc)).toEqual({ before: { id: 'feat_b' } });
    // Built only up to the rollback, as a preview is.
    expect(asked?.options?.preview).toBe(true);
    await evaluator.finish();
    const state = scheduler.store.getState();
    expect(state).toMatchObject({ evaluating: false, stoppable: false, error: null, preview: false });
    expect(state.stopped).toEqual({ part: 'part_1', feature: 'feat_b', name: 'Shell 1' });
    expect(state.committed).toBe(state.display);
    // The feature it stopped at, the one inside it and the one after it are not computed.
    expect(state.display?.pauses).toEqual(
      ['feat_b', 'feat_b1', 'feat_c'].map((feature) => ({ feature, message: NOT_COMPUTED })),
    );

    // Recompute builds the document as edited, all of it.
    scheduler.recompute();
    expect(evaluator.calls.at(-1)?.doc).toBe(edited);
    await evaluator.finish();
    expect(scheduler.store.getState()).toMatchObject({ stopped: null });
    expect(scheduler.store.getState().display?.pauses).toEqual([]);
  });

  it('offers no Stop while meshing, and a stop then does nothing', async () => {
    const evaluator = new ReportingEvaluator();
    const { scheduler } = await building(evaluator);
    evaluator.building('feat_b', 'Shell 1');
    evaluator.meshing();
    expect(scheduler.store.getState().stoppable).toBe(false);
    expect(scheduler.stop()).toBe(false);
    expect(evaluator.restarts).toBe(0);
  });
});

describe('Stop on the preview of a panel still open', () => {
  /** `threeFeatures` with a slow `feat_new` at the end, its thickness as given. */
  const withShell = (t: string): Doc => {
    const doc = threeFeatures();
    const part = (doc.parts as Json[])[0] as Json;
    return {
      ...doc,
      parts: [{ ...part, timeline: [...(part.timeline as Json[]), { id: 'feat_new', inputs: { t } }] }],
    } as Doc;
  };
  const previewing = async (evaluator: ReportingEvaluator) => {
    const scheduler = new RebuildScheduler(evaluator);
    scheduler.attach(fixedSource(threeFeatures()));
    await evaluator.finish();
    scheduler.setBefore({ part: 'part_1', feature: 'feat_new' });
    scheduler.setPreview(withShell('2 mm'));
    evaluator.building('feat_new', 'Shell 1');
    return scheduler;
  };

  it('stops the preview there, and the panel goes on previewing it as not computed', async () => {
    const evaluator = new ReportingEvaluator();
    const scheduler = await previewing(evaluator);
    expect(scheduler.store.getState().stoppable).toBe(true);
    expect(scheduler.stop()).toBe(true);
    expect(evaluator.restarts).toBe(1);
    await new Promise((r) => setTimeout(r, 0));
    const asked = evaluator.calls.at(-1);
    // The preview as the form stands, built only up to the feature that was building.
    expect(asked?.options?.preview).toBe(true);
    expect(JSON.stringify(asked?.doc)).toContain('2 mm');
    expect(rollbackOf(asked?.doc)).toEqual({ before: { id: 'feat_new' } });
    await evaluator.finish();
    const state = scheduler.store.getState();
    expect(state).toMatchObject({ evaluating: false, stoppable: false, candidate: true, preview: true });
    expect(state.stopped).toEqual({ part: 'part_1', feature: 'feat_new', name: 'Shell 1' });
    expect(state.display?.pauses).toEqual([{ feature: 'feat_new', message: NOT_COMPUTED }]);
    // The committed display stays the editor's document.
    expect(state.committed).not.toBe(state.display);
    expect(scheduler.previewing).toBe(true);
  });

  it('builds the preview again, all of it, when the form changes or on Recompute', async () => {
    const evaluator = new ReportingEvaluator();
    const scheduler = await previewing(evaluator);
    scheduler.stop();
    await new Promise((r) => setTimeout(r, 0));
    await evaluator.finish();
    scheduler.recompute();
    expect(rollbackOf(evaluator.calls.at(-1)?.doc)).toEqual({ end: {} });
    expect(JSON.stringify(evaluator.calls.at(-1)?.doc)).toContain('2 mm');
    await evaluator.finish();
    expect(scheduler.store.getState()).toMatchObject({ stopped: null, candidate: true });
    expect(scheduler.store.getState().display?.pauses).toEqual([]);

    evaluator.building('feat_new', 'Shell 1');
    scheduler.setPreview(withShell('1 mm'));
    const asked = evaluator.calls.at(-1);
    expect(JSON.stringify(asked?.doc)).toContain('1 mm');
    expect(rollbackOf(asked?.doc)).toEqual({ end: {} });
  });

  it('Cancel after the stop builds the document as it was, and nothing of the preview', async () => {
    const evaluator = new ReportingEvaluator();
    const scheduler = await previewing(evaluator);
    scheduler.stop();
    await new Promise((r) => setTimeout(r, 0));
    await evaluator.finish();
    expect(scheduler.store.getState().stopped).not.toBeNull();
    const before = evaluator.calls.length;
    // Cancel: the panel names no state, then drops its preview, in one go.
    scheduler.setBefore(null);
    scheduler.setPreview(null);
    await new Promise((r) => setTimeout(r, 0));
    const asked = evaluator.calls.slice(before);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.options?.preview).toBeFalsy();
    expect(JSON.stringify(asked[0]?.doc)).not.toContain('feat_new');
    await evaluator.finish();
    expect(scheduler.store.getState()).toMatchObject({ evaluating: false, stoppable: false, stopped: null });
    expect(scheduler.previewing).toBe(false);
  });

  it('offers no Stop for a preview nothing wants any more', async () => {
    const evaluator = new ReportingEvaluator();
    const scheduler = await previewing(evaluator);
    // Cancel: the panel lets go without writing the feature.
    scheduler.setBefore(null);
    scheduler.setPreview(null);
    expect(scheduler.store.getState().stoppable).toBe(false);
    expect(scheduler.stop()).toBe(false);
  });
});

describe('Stop after OK on a preview that still builds', () => {
  it('stops the build as the document OK wrote, and the status waits for the next build', async () => {
    const evaluator = new ReportingEvaluator();
    const doc = threeFeatures();
    const part = (doc.parts as Json[])[0] as Json;
    const withShell = {
      ...doc,
      parts: [{ ...part, timeline: [...(part.timeline as Json[]), { id: 'feat_new', inputs: { t: '2 mm' } }] }],
    } as Doc;
    const scheduler = new RebuildScheduler(evaluator);
    scheduler.attach(fixedSource(doc));
    await evaluator.finish();
    scheduler.setBefore({ part: 'part_1', feature: 'feat_new' });
    scheduler.setPreview({ ...withShell });
    evaluator.building('feat_new', 'Shell 1');
    // While the panel is open its preview offers Stop as well.
    expect(scheduler.store.getState().stoppable).toBe(true);
    // OK: the editor's document holds the feature as the preview builds it, and the panel lets go.
    scheduler.request(withShell, 2);
    scheduler.setBefore(null);
    scheduler.setPreview(null);
    expect(scheduler.store.getState().stoppable).toBe(true);
    expect(scheduler.stop()).toBe(true);
    expect(evaluator.restarts).toBe(1);
    expect(scheduler.store.getState().status).toBeNull();
    await new Promise((r) => setTimeout(r, 0));
    const asked = evaluator.calls.at(-1);
    // Built only up to the rollback, as a preview is.
    expect(asked?.options?.preview).toBe(true);
    expect(rollbackOf(asked?.doc)).toEqual({ before: { id: 'feat_new' } });
    await evaluator.finish();
    expect(scheduler.store.getState().stopped).toMatchObject({ feature: 'feat_new' });
    expect(scheduler.store.getState().display?.pauses).toEqual([{ feature: 'feat_new', message: NOT_COMPUTED }]);
  });
});

describe('a panel opened on a feature a stop left out', () => {
  const STOP_AFTER = 20;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** `threeFeatures` with a slow `feat_hole` at the end, its extent as given. */
  const withHole = (extent: string): Doc => {
    const doc = threeFeatures();
    const part = (doc.parts as Json[])[0] as Json;
    return {
      ...doc,
      parts: [{ ...part, timeline: [...(part.timeline as Json[]), { id: 'feat_hole', inputs: { extent } }] }],
    } as Doc;
  };
  /** The document built and stopped at its hole, as Stop on the badge leaves it. */
  const stoppedAtHole = async (evaluator: ReportingEvaluator) => {
    const base = withHole('through');
    const scheduler = new RebuildScheduler(evaluator, undefined, {}, undefined, STOP_AFTER);
    scheduler.attach(fixedSource(base));
    evaluator.building('feat_hole', 'Hole 1');
    expect(scheduler.stop()).toBe(true);
    await wait(0);
    await evaluator.finish();
    expect(scheduler.store.getState().stopped).toMatchObject({ feature: 'feat_hole' });
    return { scheduler, base };
  };

  it('shows the state before the feature built only that far, so a changed form stops the stale preview', async () => {
    const evaluator = new ReportingEvaluator();
    const { scheduler } = await stoppedAtHole(evaluator);
    const scope = { part: 'part_1', feature: 'feat_hole' };
    scheduler.setBefore(scope);
    // The part before the hole: what the worker does not keep whole is built only up to the rollback.
    expect(rollbackOf(evaluator.calls.at(-1)?.doc)).toEqual({ before: { id: 'feat_hole' } });
    expect(evaluator.calls.at(-1)?.options?.preview).toBe(true);
    await evaluator.finish();
    // The panel previews the hole as it stands: a slow build of its own.
    scheduler.setPreview(withHole('through'));
    evaluator.building('feat_hole', 'Hole 1');
    expect(evaluator.calls.at(-1)?.options?.preview).toBe(true);
    // Blind: the stale preview is stopped, and the new one builds.
    const restarts = evaluator.restarts;
    scheduler.setPreview(withHole('blind 8 mm'));
    await wait(STOP_AFTER * 3);
    expect(evaluator.restarts).toBe(restarts + 1);
    const asked = evaluator.calls.at(-1);
    expect(asked?.options?.preview).toBe(true);
    expect(JSON.stringify(asked?.doc)).toContain('blind 8 mm');
  });

  it("previews the form again when Stop ends a build of the panel's own feature behind it", async () => {
    const evaluator = new ReportingEvaluator();
    const base = withHole('through');
    const scheduler = new RebuildScheduler(evaluator, undefined, {}, undefined, STOP_AFTER);
    scheduler.attach(fixedSource(base));
    // The document's build reaches the hole, and the panel opens on it meanwhile with a new form.
    evaluator.building('feat_hole', 'Hole 1');
    scheduler.setBefore({ part: 'part_1', feature: 'feat_hole' });
    scheduler.setPreview(withHole('blind 8 mm'));
    expect(scheduler.store.getState().stoppable).toBe(true);
    expect(scheduler.stop()).toBe(true);
    await wait(0);
    // Not the stopped view: the panel's form, as a preview.
    const asked = evaluator.calls.at(-1);
    expect(asked?.options?.preview).toBe(true);
    expect(JSON.stringify(asked?.doc)).toContain('blind 8 mm');
    await evaluator.finish();
    expect(scheduler.store.getState()).toMatchObject({ candidate: true, stopped: null, evaluating: false });
  });
});
