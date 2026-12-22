import { describe, expect, it } from 'vitest';
import { createStore } from 'zustand/vanilla';
import type { Doc, Json } from '@tweakcad/editor';
import type { PickedEntity } from '@tweakcad/worker/src/v2/service/types';
import type { Built, FeatureTarget } from './feature';
import { HiddenBodiesTracker, leaveHiddenOut, type LeftOut } from './hiddenBodies';
import type { AppServices } from '../services';

const literal = (text: string): Json => ({ def: { expr: { text, grammar: 1, refs: {} } } });
const built = (op: string, targets: Json): Built => ({
  ok: true,
  inputs: { distance: literal('10 mm'), operation: { op: literal(`"${op}"`), targets, keepTools: literal('false') } },
  names: { a: { kind: 'face' } },
});
const hidden = (n: number): PickedEntity => ({
  reference: { entity: { id: [`h${n}`] } } as unknown as PickedEntity['reference'],
  names: { [`h${n}`]: { kind: 'body' } } as unknown as PickedEntity['names'],
});
const doc = {} as Doc;
const fresh: FeatureTarget = { part: 'part_1', feature: 'feat_new', name: 'Extrude 1' };
const now = (...bodies: PickedEntity[]): LeftOut => ({ hidden: bodies, asStored: false });
const targetsOf = (b: Built): Json => ((b as Extract<Built, { ok: true }>).inputs.operation as Json).targets as Json;

describe('an operation on all bodies leaves the hidden ones out', () => {
  it('records the bodies hidden, with their names', () => {
    const out = leaveHiddenOut(doc, fresh, built('join', { all: {} }), now(hidden(1), hidden(2)));
    expect(targetsOf(out)).toEqual({
      all: { except: { set: [hidden(1).reference, hidden(2).reference] } },
    });
    expect((out as Extract<Built, { ok: true }>).names).toEqual({
      a: { kind: 'face' },
      h1: { kind: 'body' },
      h2: { kind: 'body' },
    });
  });

  it("keeps an edited feature's stored targets until a body is shown or hidden, then records the bodies hidden", () => {
    const stored = { all: { except: { set: [hidden(1).reference] } } };
    const edited: FeatureTarget = { part: 'part_1', feature: 'feat_old', base: { operation: { targets: stored } } };
    const form = built('join', { all: {} });
    const kept = leaveHiddenOut(doc, edited, form, { hidden: [hidden(2)], asStored: true });
    expect(targetsOf(kept)).toEqual(stored);
    expect((kept as Extract<Built, { ok: true }>).names).toEqual({ a: { kind: 'face' } });
    expect(targetsOf(leaveHiddenOut(doc, edited, form, now(hidden(2))))).toEqual({
      all: { except: { set: [hidden(2).reference] } },
    });
    expect(targetsOf(leaveHiddenOut(doc, edited, form, now()))).toEqual({ all: {} });
    // Stored without bodies left out, it stays so whatever is hidden.
    const all: FeatureTarget = { ...edited, base: { operation: { targets: { all: {} } } } };
    expect(targetsOf(leaveHiddenOut(doc, all, form, { hidden: [hidden(2)], asStored: true }))).toEqual({ all: {} });
    // Stored with bodies picked and the list emptied: the bodies hidden.
    const picked: FeatureTarget = { ...edited, base: { operation: { targets: { bodies: { set: [] } } } } };
    expect(targetsOf(leaveHiddenOut(doc, picked, form, { hidden: [hidden(2)], asStored: true }))).toEqual({
      all: { except: { set: [hidden(2).reference] } },
    });
  });

  it('records them for a cut and an intersect as for a join', () => {
    for (const op of ['cut', 'intersect']) {
      expect(targetsOf(leaveHiddenOut(doc, fresh, built(op, { all: {} }), now(hidden(1))))).toEqual({
        all: { except: { set: [hidden(1).reference] } },
      });
    }
  });

  it('leaves picked targets, and a new body, as they are', () => {
    for (const op of ['join', 'cut', 'intersect']) {
      const picked = built(op, { bodies: { set: [hidden(3).reference] } });
      expect(leaveHiddenOut(doc, fresh, picked, now(hidden(1)))).toBe(picked);
    }
    const created = built('new', { all: {} });
    expect(leaveHiddenOut(doc, fresh, created, now(hidden(1)))).toBe(created);
  });
});

describe('a failed reading of the hidden bodies', () => {
  /** A client whose `bodiesBefore` answers each call from `answers` in turn, and a display store with a listing. */
  const rig = (answers: (Error | PickedEntity[])[]) => {
    let calls = 0;
    const store = createStore<{ before: unknown }>(() => ({ before: null }));
    const services = {
      client: {
        bodiesBefore: () => {
          const answer = answers[calls++] ?? [];
          if (answer instanceof Error) return Promise.reject(answer);
          return Promise.resolve({
            references: [],
            bodies: answer.map((picked, i) => ({ id: `b${i}`, name: `Body ${i + 1}`, visible: false, picked })),
          });
        },
      },
      display: store,
    } as unknown as AppServices;
    const list = (generation: number, hiddenIds: string[]) =>
      store.setState({
        before: {
          part: fresh.part,
          feature: fresh.feature,
          generation,
          bodies: hiddenIds.map((id) => ({ id, visible: false })),
        },
      });
    return { services, list, calls: () => calls };
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const join = built('join', { all: {} });

  it('refuses an operation on all bodies with the reason, and reads again on the next OK', async () => {
    const { services, calls } = rig([new Error('the worker restarted'), [hidden(1)]]);
    const tracker = new HiddenBodiesTracker(services, fresh);
    const detach = tracker.attach();
    await settle();
    const failed = tracker.state.leftOut;
    expect(failed.failed).toBe('Could not read which bodies are hidden: the worker restarted');
    expect(leaveHiddenOut(doc, fresh, join, failed)).toEqual({ ok: false, message: failed.failed });
    // Picked bodies and a new body need no hidden bodies, so they are written.
    const picked = built('join', { bodies: { set: [hidden(3).reference] } });
    expect(leaveHiddenOut(doc, fresh, picked, failed)).toBe(picked);
    // OK reads again.
    const again = await tracker.settled();
    expect(calls()).toBe(2);
    expect(again).toEqual({ hidden: [hidden(1)], asStored: false });
    expect(targetsOf(leaveHiddenOut(doc, fresh, join, again))).toEqual({
      all: { except: { set: [hidden(1).reference] } },
    });
    detach();
  });

  it('reads again on the next listing', async () => {
    const { services, list, calls } = rig([new Error('busy'), []]);
    list(1, []);
    const tracker = new HiddenBodiesTracker(services, fresh);
    const detach = tracker.attach();
    await settle();
    expect(tracker.state.leftOut.failed).toBeDefined();
    list(1, []);
    expect(calls()).toBe(1);
    list(2, []);
    await settle();
    expect(calls()).toBe(2);
    expect(tracker.state.leftOut).toEqual({ hidden: [], asStored: false });
    detach();
  });

  it("writes an edited feature's stored targets, which need no reading", async () => {
    const { services } = rig([new Error('busy')]);
    const stored = { all: { except: { set: [hidden(1).reference] } } };
    const edited: FeatureTarget = {
      part: fresh.part,
      feature: fresh.feature,
      base: { operation: { targets: stored } },
    };
    const tracker = new HiddenBodiesTracker(services, edited);
    const detach = tracker.attach();
    await settle();
    expect(tracker.state.leftOut.failed).toBeDefined();
    expect(targetsOf(leaveHiddenOut(doc, edited, join, tracker.state.leftOut))).toEqual(stored);
    detach();
  });

  it('says nothing when it fails after the panel closed', async () => {
    const { services } = rig([new Error('closed')]);
    const tracker = new HiddenBodiesTracker(services, fresh);
    let told = 0;
    tracker.subscribe(() => told++);
    tracker.attach()();
    await settle();
    expect(told).toBe(0);
    expect(tracker.state.leftOut.failed).toBeUndefined();
  });
});
