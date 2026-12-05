import { describe, expect, it } from 'vitest';
import { base32Encode } from '../base32';
import { designationOf, fillDesignation } from './designation';
import { ValueEvaluator } from './values';

type Json = Record<string, unknown>;
const id = (kind: string, n: number) => `${kind}_${base32Encode(new Uint8Array(16).fill(n))}`;
const val = (n: number, text: string): Json => ({ id: id('val', n), def: { expr: { text, grammar: 1, refs: {} } } });

/** A bolt's part: a public choice `size`, a public length, a private diameter, and its designation template. */
function bolt(template: string): Json {
  const parameters = [
    { id: id('par', 1), name: 'size', type: 'choice', options: ['M3', 'M4'], value: val(1, '"M3"'), public: true },
    { id: id('par', 2), name: 'length', type: 'number', quantity: 'length', value: val(2, '12 mm'), public: true },
    { id: id('par', 3), name: 'd', type: 'number', quantity: 'length', value: val(3, '3 mm'), public: false },
  ];
  return {
    id: id('part', 1),
    parameters: [{ id: id('tbl', 1), name: 'Parameters', parameters }],
    timeline: [],
    configurations: [],
    properties: { designation: { type: 'text', value: val(4, JSON.stringify(template)) } },
  };
}
const doc = (part: Json): Json => ({ parameters: [], parts: [part], assemblies: [] });

describe('designations', () => {
  it("fills a part's template with its public parameters' values, a length in mm without the unit", () => {
    const part = bolt('{size} × {length} hex bolt — ISO 4017');
    expect(designationOf(part, new ValueEvaluator(doc(part)))).toBe('M3 × 12 hex bolt — ISO 4017');
  });

  it('takes insertion overrides', () => {
    const part = bolt('{size} × {length} hex bolt — ISO 4017');
    const insertion = new Map([
      [id('par', 1), { kind: 'text', value: 'M4' } as const],
      [id('par', 2), { kind: 'scalar', dim: [1, 0, 0, 0, 0, 0, 0, 0], value: 25.5 } as never],
    ]);
    expect(designationOf(part, new ValueEvaluator(doc(part), insertion))).toBe('M4 × 25.5 hex bolt — ISO 4017');
  });

  it('has none without a template, or with a placeholder that names no public parameter', () => {
    const plain = { ...bolt(''), properties: {} };
    expect(designationOf(plain, new ValueEvaluator(doc(plain)))).toBeNull();
    const hidden = bolt('M{d}');
    expect(designationOf(hidden, new ValueEvaluator(doc(hidden)))).toBeNull();
    expect(fillDesignation('plain text', () => null)).toBe('plain text');
  });
});
