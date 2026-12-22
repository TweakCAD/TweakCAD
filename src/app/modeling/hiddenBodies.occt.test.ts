/**
 * An operation on all bodies on the real kernel: written with a body
 * hidden, a join, cut or intersect leaves that body out; the same document
 * written before acts on every body, hidden or not, as it always did; a
 * panel's list follows bodies shown and hidden while it is open; and an
 * edit keeps what the feature stores until then.
 */
import { realpathSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Json } from '@tweakcad/editor';
import type { PickedEntity } from '@tweakcad/worker/src/v2/service/types';
import { loadKernel, session, type Kernel } from '../../fixtures/harness';
import { setVisible } from '../attributes';
import { partOf } from '../features';
import { editTarget, newTarget, ValueSlots, writeFeature } from './feature';
import { HiddenBodiesTracker, leaveHiddenOut } from './hiddenBodies';
import { buildPrimitive, readPrimitive } from './primitive';

const HERE = dirname(fileURLToPath(import.meta.url));
const SOLVER = resolvePath(HERE, '../../../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm');

let kernel: Kernel;
beforeAll(async () => {
  kernel = await loadKernel(realpathSync(SOLVER));
}, 60_000);
afterAll(() => {
  kernel.service.release();
  kernel.k.releaseAll();
});

const box = (x: number, width: number, operation?: string, depth = 10, y = 0): Json => ({
  shape: 'box',
  width: `${width} mm`,
  depth: `${depth} mm`,
  height: '10 mm',
  position: [`${x} mm`, `${y} mm`, '5 mm'],
  ...(operation ? { operation } : {}),
});

describe('a join of all bodies', () => {
  it('leaves out the bodies hidden when it is written, and an edit keeps them', async () => {
    const { s, call, display, part } = await session(kernel, 'Hidden join', 11);
    await call('feature_primitive', box(0, 10, 'new'));
    await call('feature_primitive', box(20, 10, 'new'));
    const [left, right] = (await display()).definitions[0]!.bodies;
    const hide = async (key: string, visible: boolean) => {
      const picked = (await s.pick({ key })) as unknown as PickedEntity;
      const r = setVisible(
        s.editor,
        part,
        { reference: picked.reference as unknown as Json, names: picked.names },
        visible,
      );
      expect(r.ok).toBe(true);
    };
    await hide(right!.key, false);

    // A bar across both, joined as the tools join when the part has a body.
    await call('feature_primitive', box(10, 30));
    const timeline = partOf(s.editor.document, part)!.timeline as Json[];
    const bar = timeline[timeline.length - 1]!;
    const targets = () => ((findInputs(s.editor.document, bar.id as string).operation as Json).targets as Json) ?? null;
    expect(Object.keys((targets().all as Json).except as Json)).toEqual(['set']);
    let bodies = (await display()).definitions[0]!.bodies;
    expect(bodies).toHaveLength(2);
    expect(bodies.find((b) => b.id === right!.id)?.visible).toBe(false);
    expect(bodies.find((b) => b.id === left!.id)?.visible).toBe(true);

    // The same document as it was written before: every body joins, the hidden one too.
    const old = structuredClone(s.editor.document) as Json;
    (findInputs(old, bar.id as string).operation as Json).targets = { all: {} };

    // Shown again, then the bar edited with nothing changed: it stays as written.
    const stored = structuredClone(targets());
    await hide(bodies.find((b) => b.id === right!.id)!.key, true);
    await edit(bar.id as string);
    expect(targets()).toEqual(stored);
    bodies = (await display()).definitions[0]!.bodies;
    expect(bodies).toHaveLength(2);

    // Evaluated last: the service then holds that evaluation, not the session's.
    expect(kernel.service.evaluate(old).definitions[0]!.bodies).toHaveLength(1);

    async function edit(feature: string): Promise<void> {
      const doc = s.editor.document;
      const target = editTarget(doc, part, feature, 'core.primitive')!;
      const form = readPrimitive(doc, part, target.base as Json)!;
      const built = buildPrimitive(doc, target, form, new ValueSlots(() => s.editor.newId('val'), target.base, doc));
      const tracker = new HiddenBodiesTracker(s, target);
      const done = tracker.attach();
      const written = leaveHiddenOut(doc, target, built, await tracker.settled());
      done();
      if (!written.ok) throw new Error(written.message);
      expect(writeFeature(s.editor, target, 'core.primitive', written).ok).toBe(true);
    }
  });
});

describe("a panel's bodies left out", () => {
  it('follow the bodies shown and hidden while it is open, from the stored ones on an edit', async () => {
    const { s, call, display, part } = await session(kernel, 'Hidden follow', 14);
    await call('feature_primitive', box(0, 10, 'new'));
    await call('feature_primitive', box(20, 10, 'new'));
    const [left, right] = (await display()).definitions[0]!.bodies;
    const show = async (id: string, visible: boolean) => {
      const key = (await display()).definitions[0]!.bodies.find((b) => b.id === id)!.key;
      const picked = (await s.pick({ key })) as unknown as PickedEntity;
      const r = setVisible(
        s.editor,
        part,
        { reference: picked.reference as unknown as Json, names: picked.names },
        visible,
      );
      expect(r.ok).toBe(true);
      await s.scheduler.whenIdle();
    };
    await show(left!.id, false);
    await show(right!.id, false);
    // A bar across both, written with both hidden: it leaves both out and joins neither.
    await call('feature_primitive', box(10, 30));
    const timeline = partOf(s.editor.document, part)!.timeline as Json[];
    const bar = timeline[timeline.length - 1]!.id as string;
    const stored = structuredClone((findInputs(s.editor.document, bar).operation as Json).targets as Json);
    expect(((stored.all as Json).except as Json).set).toHaveLength(2);
    expect((await display()).definitions[0]!.bodies).toHaveLength(3);

    // A new bar's panel opened with both hidden, both shown again before OK: it leaves none out.
    const fresh = newTarget(s.editor, part, 'Box');
    const form = readPrimitive(s.editor.document, part, findInputs(s.editor.document, bar))!;
    s.scheduler.setBefore(fresh);
    const opened = new HiddenBodiesTracker(s, fresh);
    const closeOpened = opened.attach();
    expect((await opened.settled()).hidden).toHaveLength(2);
    expect([...opened.state.names].sort()).toEqual(['Body 1', 'Body 2']);
    await show(left!.id, true);
    await show(right!.id, true);
    const none = await opened.settled();
    expect(none).toEqual({ hidden: [], asStored: false });
    expect(opened.state.names).toEqual([]);
    const doc = s.editor.document;
    const built = buildPrimitive(doc, fresh, form, new ValueSlots(() => s.editor.newId('val')));
    const written = leaveHiddenOut(doc, fresh, built, none);
    expect(written.ok && (written.inputs.operation as Json).targets).toEqual({ all: {} });
    closeOpened();
    s.scheduler.setBefore(null);

    // The first bar edited with both shown: it reads and writes what it stores, so OK changes nothing.
    const target = editTarget(s.editor.document, part, bar, 'core.primitive')!;
    s.scheduler.setBefore(target);
    const editing = new HiddenBodiesTracker(s, target);
    const closeEditing = editing.attach();
    const asStored = await editing.settled();
    expect(asStored.asStored).toBe(true);
    expect([...editing.state.names].sort()).toEqual(['Body 1', 'Body 2']);
    const write = (leftOut: typeof asStored) => {
      const at = s.editor.document;
      const read = readPrimitive(at, part, target.base as Json)!;
      const out = leaveHiddenOut(
        at,
        target,
        buildPrimitive(at, target, read, new ValueSlots(() => s.editor.newId('val'), target.base, at)),
        leftOut,
      );
      if (!out.ok) throw new Error(out.message);
      return (out.inputs.operation as Json).targets;
    };
    expect(write(asStored)).toEqual(stored);
    // The right box hidden with the panel open: the list is the bodies hidden then.
    await show(right!.id, false);
    const following = await editing.settled();
    expect(following.asStored).toBe(false);
    expect(following.hidden).toHaveLength(1);
    expect(editing.state.names).toEqual(['Body 2']);
    expect(Object.keys(((write(following) as Json).all as Json).except as Json)).toEqual(['set']);
    expect((((write(following) as Json).all as Json).except as Json).set).toHaveLength(1);
    closeEditing();
    s.scheduler.setBefore(null);
  });
});

describe('a cut or intersect of all bodies', () => {
  it('leaves the hidden body as it was, where a document written before acts on it', async () => {
    for (const [op, seed, acted] of [
      ['cut', 12, 700],
      ['intersect', 13, 300],
    ] as const) {
      const { s, call, display, part } = await session(kernel, `Hidden ${op}`, seed);
      await call('feature_primitive', box(0, 10, 'new'));
      await call('feature_primitive', box(20, 10, 'new'));
      const [left, right] = (await display()).definitions[0]!.bodies;
      const picked = (await s.pick({ key: right!.key })) as unknown as PickedEntity;
      expect(
        setVisible(s.editor, part, { reference: picked.reference as unknown as Json, names: picked.names }, false).ok,
      ).toBe(true);
      // A bar along both boxes, 3 mm into their sides.
      await call('feature_primitive', box(10, 30, op, 4, 4));
      const bodies = (await display()).definitions[0]!.bodies;
      const volume = async (id: string) => {
        const key = bodies.find((b) => b.id === id)!.key;
        const p = (await s.pick({ key })) as unknown as { reference: { entity: { snapshot: { volume: number } } } };
        return Math.round(p.reference.entity.snapshot.volume);
      };
      expect(await volume(left!.id)).toBe(acted);
      expect(await volume(right!.id)).toBe(1000);
      expect(bodies.find((b) => b.id === right!.id)?.visible).toBe(false);
      const timeline = partOf(s.editor.document, part)!.timeline as Json[];
      const bar = timeline[timeline.length - 1]!.id as string;
      const targets = (findInputs(s.editor.document, bar).operation as Json).targets as Json;
      expect(Object.keys((targets.all as Json).except as Json)).toEqual(['set']);

      // The same document as it was written before: the bar acts on the hidden box too.
      const old = structuredClone(s.editor.document) as Json;
      (findInputs(old, bar).operation as Json).targets = { all: {} };
      const oldBodies = kernel.service.evaluate(old).definitions[0]!.bodies;
      const oldVolumes = oldBodies.map((b) => {
        const p = kernel.service.pick({ key: b.key }) as unknown as {
          reference: { entity: { snapshot: { volume: number } } };
        };
        return Math.round(p.reference.entity.snapshot.volume);
      });
      expect(oldVolumes).toEqual([acted, acted]);
    }
  });
});

function findInputs(doc: Json, feature: string): Json {
  for (const p of doc.parts as Json[])
    for (const f of (p.timeline as Json[] | undefined) ?? []) if (f.id === feature) return f.inputs as Json;
  throw new Error(`no feature ${feature}`);
}
