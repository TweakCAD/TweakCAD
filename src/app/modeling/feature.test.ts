import { describe, expect, it } from 'vitest';
import { standardDocument } from '../../../lib/editor/src/testDocs';
import { namesBound, sameReference } from './feature';
import { added, toggled } from './BodyPanels';

describe('namesBound', () => {
  it('binds the names and writes the unit after a bare number beside a length', () => {
    const { doc, ids } = standardDocument();
    expect(namesBound(doc, { part: ids.part, feature: ids.sketch }, 'width - 2')).toEqual({
      expr: { text: 'width - 2 mm', grammar: 1, refs: { width: { parameter: { id: ids.width } } } },
    });
    // A name the scope does not have stays unbound, the text as written.
    expect(namesBound(doc, { part: ids.part, feature: ids.sketch }, 'nothing - 2')).toEqual({
      expr: { text: 'nothing - 2', grammar: 1, refs: {} },
    });
  });
});

describe('sameReference', () => {
  const ref = (id: string[], side: { of: string; sign: number }[], branch: unknown[] = []) => ({
    entity: { id, branch, side, nb: { set: [] }, n: 1, snapshot: {} },
  });

  it('tells apart two pieces of one split body, which share their names and differ by side', () => {
    const below = ref(['a', 'b'], [{ of: 'p', sign: -1 }]);
    const above = ref(['a', 'b'], [{ of: 'p', sign: 1 }]);
    expect(sameReference(below, above)).toBe(false);
    expect(sameReference(below, ref(['a', 'b'], [{ of: 'p', sign: -1 }]))).toBe(true);
  });

  it('tells apart two pieces that lie on different sides of a split feature', () => {
    const piece = (sign: number) => ({
      entity: {
        ...ref(['a', 'b'], []).entity,
        branch: [
          {
            split: { id: 'split' },
            side: [
              { of: 'p', sign: -1 },
              { of: 'q', sign },
            ],
          },
        ],
      },
    });
    expect(sameReference(piece(-1), piece(1))).toBe(false);
    expect(sameReference(piece(1), piece(1))).toBe(true);
    // A split only one of them records does not tell them apart.
    expect(sameReference(piece(1), ref(['a', 'b'], []))).toBe(true);
  });

  it('tells apart pieces that tie on every side by their numbers, where both have one', () => {
    const piece = (n?: number) => ({
      entity: {
        ...ref(['a', 'b'], []).entity,
        branch: [{ split: { id: 'cut' }, side: [{ of: 'p', sign: 1 }], ...(n === undefined ? {} : { piece: n }) }],
      },
    });
    expect(sameReference(piece(1), piece(2))).toBe(false);
    expect(sameReference(piece(2), piece(2))).toBe(true);
    expect(sameReference(piece(2), piece())).toBe(true);
  });

  it('matches one entity picked twice, whatever its coarser names and snapshot', () => {
    const one = { entity: { ...ref(['x', 'b'], []).entity, snapshot: { area: 1 } } };
    expect(sameReference(one, ref(['y', 'b'], []))).toBe(true);
    expect(sameReference(ref(['a', 'b'], []), ref(['a', 'c'], []))).toBe(false);
  });

  it('lets a target list hold both pieces of a split, and drop just the one clicked again', () => {
    const below = { reference: ref(['a', 'b'], [{ of: 'p', sign: -1 }]), label: 'Body 4' };
    const above = { reference: ref(['a', 'b'], [{ of: 'p', sign: 1 }]), label: 'Body 5' };
    const both = toggled([below], above);
    expect(both.map((t) => t.label)).toEqual(['Body 4', 'Body 5']);
    expect(added(both, above)).toEqual(both);
    expect(toggled(both, below).map((t) => t.label)).toEqual(['Body 5']);
  });
});
