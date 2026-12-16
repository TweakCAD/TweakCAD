import { describe, expect, it } from 'vitest';
import { overridesFrom, type PublicParameter } from './library';

const parameter = (id: string, text: string): PublicParameter => ({
  id,
  name: id,
  text,
  unit: 'mm',
  description: '',
  kind: 'number',
  options: [],
});

const texts = (overrides: ReturnType<typeof overridesFrom>) =>
  overrides.map((o) => (o.value as { def: { expr: { text: string } } }).def.expr.text);

describe('insertion overrides', () => {
  it("keeps a value that names the host's parameters, whatever the component's own text", () => {
    // The component's own `len` is its own `a`; typed in the host, `a` is the host's `a`.
    const len = parameter('len', 'a');
    expect(texts(overridesFrom([len], { len: 'a' }))).toEqual(['a']);
    expect(texts(overridesFrom([len], { len: 'a - 30' }))).toEqual(['a - 30']);
    // A value that names nothing means the same in both: equal to the component's own, it sets nothing.
    const width = parameter('width', '20 mm');
    expect(overridesFrom([width], { width: '20 mm' })).toEqual([]);
    expect(overridesFrom([width], { width: '20' })).toEqual([]);
    expect(texts(overridesFrom([width], { width: '30' }))).toEqual(['30 mm']);
    expect(overridesFrom([len], { len: '' })).toEqual([]);
  });
});
