import { describe, expect, it } from 'vitest';
import type { Doc, Json } from '@tweakcad/editor';
import type { PickedEntity } from '@tweakcad/worker/src/v2/service/types';
import type { Built, FeatureTarget } from './feature';
import { leaveHiddenOut, type LeftOut } from './hiddenBodies';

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
