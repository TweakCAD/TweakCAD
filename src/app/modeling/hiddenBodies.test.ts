import { describe, expect, it } from 'vitest';
import type { Doc, Json } from '@tweakcad/editor';
import type { PickedEntity } from '@tweakcad/worker/src/v2/service/types';
import type { Built } from './feature';
import { leaveHiddenOut } from './hiddenBodies';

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
const targetsOf = (b: Built): Json => ((b as Extract<Built, { ok: true }>).inputs.operation as Json).targets as Json;

describe('an operation on all bodies leaves the hidden ones out', () => {
  it('records the bodies hidden, with their names', () => {
    const out = leaveHiddenOut(doc, built('join', { all: {} }), [hidden(1), hidden(2)]);
    expect(targetsOf(out)).toEqual({
      all: { except: { set: [hidden(1).reference, hidden(2).reference] } },
    });
    expect((out as Extract<Built, { ok: true }>).names).toEqual({
      a: { kind: 'face' },
      h1: { kind: 'body' },
      h2: { kind: 'body' },
    });
  });

  it('records them again on an edit, and leaves the key out when none is hidden', () => {
    const edited = built('join', { all: { except: { set: [hidden(1).reference] } } });
    expect(targetsOf(leaveHiddenOut(doc, edited, [hidden(2)]))).toEqual({
      all: { except: { set: [hidden(2).reference] } },
    });
    expect(targetsOf(leaveHiddenOut(doc, edited, []))).toEqual({ all: {} });
  });

  it('records them for a cut and an intersect as for a join', () => {
    for (const op of ['cut', 'intersect']) {
      expect(targetsOf(leaveHiddenOut(doc, built(op, { all: {} }), [hidden(1)]))).toEqual({
        all: { except: { set: [hidden(1).reference] } },
      });
    }
  });

  it('leaves picked targets, and a new body, as they are', () => {
    for (const op of ['join', 'cut', 'intersect']) {
      const picked = built(op, { bodies: { set: [hidden(3).reference] } });
      expect(leaveHiddenOut(doc, picked, [hidden(1)])).toBe(picked);
    }
    const created = built('new', { all: {} });
    expect(leaveHiddenOut(doc, created, [hidden(1)])).toBe(created);
  });
});
