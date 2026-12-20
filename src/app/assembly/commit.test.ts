import { describe, expect, it } from 'vitest';
import { Editor, seededIds, type Doc } from '@tweakcad/editor';
import type { Display } from '@tweakcad/worker/src/v2/service/types';
import { consoleStore } from '../console';
import { newDocument } from '../document';
import { shownRoot } from '../features';
import { RebuildScheduler, type Evaluator } from '../display/scheduler';
import type { AppServices } from '../services';
import { newAssemblyCommands } from './assembly';
import { CANCELLED, candidateOf, commitSolved, writeSolved } from './commit';

const empty = (generation: number): Display => ({
  generation,
  definitions: [],
  parts: {},
  assemblies: [],
  entities: [],
  pauses: [],
  stale: [],
  outOfDate: [],
  timing: { evaluate: 0, display: 0, resumed: 0 },
});

/**
 * An evaluator whose calls resolve when the test says so; with `solvedAt`, the
 * first instance of every assembly is solved to that position.
 */
class ManualEvaluator implements Evaluator {
  readonly calls: { doc: unknown; resolve: () => void }[] = [];
  solvedAt: [number, number, number] | null = null;
  evaluate(doc: unknown): Promise<Display> {
    return new Promise((resolve) =>
      this.calls.push({ doc, resolve: () => resolve(this.displayOf(doc as Doc, this.calls.length)) }),
    );
  }
  private displayOf(doc: Doc, generation: number): Display {
    const at = this.solvedAt;
    if (!at) return empty(generation);
    const assemblies = (doc.assemblies as { id: string; instances: { id: string }[] }[]).map((a) => ({
      id: a.id,
      instances: a.instances.slice(0, 1).map((i) => ({
        path: { path: [{ instance: { id: i.id } }] },
        definition: 0,
        placement: { position: at, rotation: [0, 0, 0, 1] as [number, number, number, number] },
        override: {},
        visible: true,
      })),
      joints: {},
      jointFrames: {},
      activePosition: null,
      exploded: {},
    }));
    return { ...empty(generation), assemblies };
  }
  async finishAll(): Promise<void> {
    for (let i = 0; i < 20; i++) {
      for (const c of this.calls.splice(0)) c.resolve();
      await new Promise((r) => setTimeout(r, 0));
    }
  }
}

/** A document whose root is an assembly holding its part, with the services `commitSolved` uses. */
function setup() {
  const editor = new Editor(newDocument({ ids: seededIds(3), name: 'Doc' }), { ids: seededIds(4) });
  const part = (shownRoot(editor.document) as { part: string }).part;
  const made = newAssemblyCommands(editor, 'Assembly 1', [part]);
  for (const c of made.commands) expect(editor.dispatch(c).ok).toBe(true);
  const evaluator = new ManualEvaluator();
  const scheduler = new RebuildScheduler(evaluator);
  scheduler.attach(editor.store);
  const services = { editor, scheduler, display: scheduler.store } as unknown as AppServices;
  return { editor, evaluator, scheduler, services, assembly: made.assembly };
}

const rename = (assembly: string, name: string) => [{ type: 'renameAssembly' as const, assembly, name }];

const nameOf = (editor: Editor) => ((editor.document as Doc).assemblies as { name: string }[])[0]?.name;
const placedAt = (editor: Editor) =>
  (((editor.document as Doc).assemblies as { instances: { placement: { position: number[] } }[] }[])[0]?.instances[0]
    ?.placement.position ?? null) as number[] | null;
const drive = (assembly: string) => ({ drive: { assembly, joint: 'jnt_none', from: {} } });

describe('writing an assembly edit', () => {
  it('writes the edit at once, so a panel opened while the model builds cannot drop it', async () => {
    const { editor, evaluator, scheduler, services, assembly } = setup();
    await evaluator.finishAll();
    const written = writeSolved(services, 'Rename', rename(assembly, 'A'));
    expect(written.ok).toBe(true);
    expect(nameOf(editor)).toBe('A');
    // Another panel previews its own edit before the first one's build is shown.
    const other = candidateOf(editor.document, rename(assembly, 'B'));
    if (!other.ok) throw new Error(other.message);
    scheduler.setPreview(other.doc);
    await evaluator.finishAll();
    expect(nameOf(editor)).toBe('A');
    expect(scheduler.previewDocument).toBe(other.doc);
  });

  it("writes the pose its build solves into the edit's own undo step", async () => {
    const { editor, evaluator, services, assembly } = setup();
    await evaluator.finishAll();
    evaluator.solvedAt = [5, 0, 0];
    const written = writeSolved(services, 'Rename', rename(assembly, 'A'));
    if (!written.ok) throw new Error(written.message);
    await evaluator.finishAll();
    await written.solved;
    expect(placedAt(editor)).toEqual([5, 0, 0]);
    expect(editor.undo()).toBe(true);
    expect(nameOf(editor)).not.toBe('A');
    expect(placedAt(editor)).not.toEqual([5, 0, 0]);
  });

  it("leaves the pose to the next edit when one comes before the edit's build is shown", async () => {
    const { editor, evaluator, services, assembly } = setup();
    await evaluator.finishAll();
    evaluator.solvedAt = [5, 0, 0];
    const written = writeSolved(services, 'Rename', rename(assembly, 'A'));
    if (!written.ok) throw new Error(written.message);
    expect(editor.dispatch(rename(assembly, 'C')[0]!).ok).toBe(true);
    await evaluator.finishAll();
    await written.solved;
    // The rename to C is its own undo step, and the first edit's step is left as it was written.
    expect(editor.undo()).toBe(true);
    expect(nameOf(editor)).toBe('A');
    expect(placedAt(editor)).not.toEqual([5, 0, 0]);
  });

  it('says in the console when the document refuses the pose its build solves, and keeps the edit', async () => {
    const { editor, evaluator, services, assembly } = setup();
    await evaluator.finishAll();
    evaluator.solvedAt = [Number.NaN, 0, 0];
    const logged = consoleStore.getState().entries.length;
    const written = writeSolved(services, 'Rename', rename(assembly, 'A'));
    if (!written.ok) throw new Error(written.message);
    await evaluator.finishAll();
    await written.solved;
    expect(nameOf(editor)).toBe('A');
    expect(placedAt(editor)).not.toEqual([Number.NaN, 0, 0]);
    const added = consoleStore.getState().entries.slice(logged);
    expect(added.map((e) => [e.level, e.source])).toEqual([['warn', 'assembly']]);
    expect(added[0]?.message).toMatch(/^Rename: the solved pose could not be written: /);
  });

  it('refuses at once what the document refuses, and writes nothing', async () => {
    const { editor, evaluator, services } = setup();
    await evaluator.finishAll();
    const before = editor.save();
    expect(writeSolved(services, 'Rename', rename('asm_missing', 'A')).ok).toBe(false);
    expect(editor.save()).toBe(before);
  });

  it('commitSolved resolves once the pose is written', async () => {
    const { editor, evaluator, services, assembly } = setup();
    await evaluator.finishAll();
    evaluator.solvedAt = [7, 0, 0];
    const pending = commitSolved(services, 'Rename', rename(assembly, 'A'));
    await evaluator.finishAll();
    expect(await pending).toEqual({ ok: true });
    expect(nameOf(editor)).toBe('A');
    expect(placedAt(editor)).toEqual([7, 0, 0]);
  });
});

describe('driving a joint', () => {
  it('refuses when another preview replaced its own while it waited, and leaves that preview alone', async () => {
    const { editor, evaluator, scheduler, services, assembly } = setup();
    await evaluator.finishAll();
    const before = editor.save();
    const pending = commitSolved(services, 'Drive', rename(assembly, 'A'), () => true, drive(assembly));
    const other = candidateOf(editor.document, rename(assembly, 'B'));
    if (!other.ok) throw new Error(other.message);
    scheduler.setPreview(other.doc);
    await evaluator.finishAll();
    expect(await pending).toEqual({ ok: false, message: 'The model changed before it was solved; try again' });
    expect(editor.save()).toBe(before);
    expect(scheduler.previewDocument).toBe(other.doc);
  });

  it('writes nothing when called off while it waited', async () => {
    const { editor, evaluator, scheduler, services, assembly } = setup();
    await evaluator.finishAll();
    const before = editor.save();
    let live = true;
    const pending = commitSolved(services, 'Drive', rename(assembly, 'A'), () => live, drive(assembly));
    live = false;
    scheduler.setPreview(null);
    await evaluator.finishAll();
    expect(await pending).toEqual({ ok: false, message: CANCELLED });
    expect(editor.save()).toBe(before);
  });

  it('writes the drive once its own preview is shown, and clears it', async () => {
    const { editor, evaluator, scheduler, services, assembly } = setup();
    await evaluator.finishAll();
    const pending = commitSolved(services, 'Drive', rename(assembly, 'A'), () => true, drive(assembly));
    await evaluator.finishAll();
    expect(await pending).toEqual({ ok: true });
    expect(nameOf(editor)).toBe('A');
    expect(scheduler.previewDocument).toBeNull();
  });
});
