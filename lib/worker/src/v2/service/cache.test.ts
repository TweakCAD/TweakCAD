import { describe, expect, it } from 'vitest';
import { NameTable } from '@tweakcad/format';
import { RecordingNames } from './cache';

const level = (role: string) => ({ kind: 'face', chain: [], feature: { id: 'feat_a' }, role, src: [] });

describe('the names a cached build records', () => {
  it('gives each window every name interned or adopted while it is open, though another window or the document had it first', () => {
    const table = new NameTable();
    const inDocument = table.intern(level('top'));
    const names = RecordingNames.from(table);
    const outer = names.window();
    const a = names.intern(level('side'));
    const inner = names.window();
    const b = names.intern(level('bottom'));
    names.intern(level('side'));
    names.intern(level('top'));
    const fromInner = inner();
    // A sibling after the inner one closed: it records a name the outer and the inner windows saw first.
    const sibling = names.window();
    names.adopt([[b, level('bottom')]]);
    const fromSibling = sibling();
    const fromOuter = outer();
    expect(fromInner.map(([h]) => h)).toEqual([b, a, inDocument]);
    expect(fromSibling).toEqual([[b, level('bottom')]]);
    expect(fromOuter.map(([h]) => h)).toEqual([a, b, inDocument]);
  });

  it("leaves out of a window the names it is told records taken over with its own hold, a part's earlier features", () => {
    const names = RecordingNames.from(new NameTable());
    const earlier = names.window();
    const a = names.intern(level('side'));
    const held = new Set(earlier().map(([h]) => h));
    const next = names.window(held);
    names.intern(level('side'));
    const b = names.intern(level('bottom'));
    expect(next().map(([h]) => h)).toEqual([b]);
    expect(held.has(a)).toBe(true);
  });
});
