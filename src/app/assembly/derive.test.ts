import { describe, expect, it } from 'vitest';
import type { Json } from '@tweakcad/editor';
import type { FeatureTarget, ValueSlots } from '../modeling/feature';
import { buildDerive, deriveSources, loopingSource, newDeriveForm } from './derive';

const derive = (id: string): Json => ({ type: 'core.derive', inputs: { from: { part: { id } } } });
const part = (id: string, name: string, timeline: Json[] = []): Json => ({ id, name, timeline });
const assembly = (id: string, name: string, of: Json[]): Json => ({
  id,
  name,
  instances: of.map((o) => ({ of: o })),
});

/**
 * Block, and what is built from it: Bracket derives from it and Shim from
 * Bracket; Assembly 1 holds it, Assembly 2 holds Assembly 1, Assembly 3
 * holds Bracket. Bolt and Assembly 4, which holds only Bolt, are not.
 */
const doc: Json = {
  parts: [
    part('part_block', 'Block'),
    part('part_bolt', 'Bolt'),
    part('part_bracket', 'Bracket', [derive('part_block')]),
    part('part_shim', 'Shim', [derive('part_bracket')]),
  ],
  assemblies: [
    assembly('asm_one', 'Assembly 1', [{ part: { id: 'part_block' } }, { part: { id: 'part_bolt' } }]),
    assembly('asm_two', 'Assembly 2', [{ assembly: { id: 'asm_one' } }]),
    assembly('asm_three', 'Assembly 3', [{ part: { id: 'part_bracket' } }]),
    assembly('asm_four', 'Assembly 4', [{ part: { id: 'part_bolt' } }]),
  ],
};

describe('derive sources', () => {
  it('leaves out every source that would loop back to the part, at any depth', () => {
    expect(deriveSources(doc, 'part_block')).toEqual([
      { key: 'part:part_bolt', label: 'Bolt' },
      { key: 'assembly:asm_four', label: 'Assembly 4 (assembly)' },
    ]);
    // A new derive starts on the first source it can take.
    expect(newDeriveForm(doc, 'part_block', 'inst_a').source).toEqual({ part: 'part_bolt' });
    // Bolt is held by Assembly 1 and 4 but builds from nothing, so it can take Block, Bracket and the assemblies not holding it.
    expect(deriveSources(doc, 'part_bolt').map((s) => s.key)).toEqual([
      'part:part_block',
      'part:part_bracket',
      'part:part_shim',
      'assembly:asm_three',
    ]);
  });

  it('says in words why a source loops back', () => {
    const why = (source: Parameters<typeof loopingSource>[2]) => loopingSource(doc, 'part_block', source);
    expect(why({ part: 'part_block' })).toBe('Block cannot derive from itself');
    expect(why({ part: 'part_shim' })).toBe('Block cannot derive from Shim: it derives from Block');
    expect(why({ assembly: 'asm_one' })).toBe('Block cannot derive from Assembly 1: Assembly 1 holds Block');
    expect(why({ assembly: 'asm_two' })).toBe('Block cannot derive from Assembly 2: Assembly 2 holds Block');
    expect(why({ assembly: 'asm_three' })).toBe(
      'Block cannot derive from Assembly 3: a part Assembly 3 holds derives from Block',
    );
    expect(why({ assembly: 'asm_four' })).toBeNull();
    expect(why({ component: 'lib_any' })).toBeNull();
  });

  it('refuses a looping source on the From field, so the panel says it there and OK says why it is blocked', () => {
    const form = { ...newDeriveForm(doc, 'part_block', 'inst_a'), source: { assembly: 'asm_one' } };
    const target = { part: 'part_block', feature: 'feat_a' } as FeatureTarget;
    expect(buildDerive(doc, target, form, {} as ValueSlots)).toEqual({
      ok: false,
      message: 'Block cannot derive from Assembly 1: Assembly 1 holds Block',
      field: 'source',
    });
  });
});
