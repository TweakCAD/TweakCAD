import { describe, expect, it } from 'vitest';
import { standardDocument } from '../../../lib/editor/src/testDocs';
import { namesBound } from './feature';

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
