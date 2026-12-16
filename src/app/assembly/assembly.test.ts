import { describe, expect, it } from 'vitest';
import type { Json } from '@tweakcad/editor';
import { subInstances } from './assembly';

const component = (id: string) => ({
  component: { value: { def: { expr: { text: 'component', grammar: 1, refs: { component: { library: { id } } } } } } },
});

/** A host whose assembly places a library component that is an assembly of two pegs, and a local assembly that places it again. */
function host(): Json {
  const pegs: Json = {
    root: { assembly: { id: 'asm_inner' } },
    parts: [{ id: 'part_peg', name: 'Peg' }],
    assemblies: [
      {
        id: 'asm_inner',
        name: 'Pegs',
        instances: [
          { id: 'inst_a', of: { part: { id: 'part_peg' } } },
          { id: 'inst_b', of: { part: { id: 'part_peg' } } },
        ],
      },
    ],
  };
  return {
    parts: [{ id: 'part_base', name: 'Base' }],
    library: [{ id: 'lib_pegs', name: 'Pegs', content: { inline: { definition: pegs } } }],
    assemblies: [
      { id: 'asm_top', name: 'Top', instances: [{ id: 'inst_c', of: component('lib_pegs') }] },
      {
        id: 'asm_local',
        name: 'Local',
        instances: [
          { id: 'inst_d', of: { part: { id: 'part_base' } } },
          { id: 'inst_e', of: { assembly: { id: 'asm_top' } } },
        ],
      },
    ],
  };
}

describe('what an instance places', () => {
  it("lists a placed assembly's own instances, as that assembly names them, nested as deep as they go", () => {
    const doc = host();
    expect(subInstances(doc, { part: { id: 'part_base' } })).toEqual([]);
    expect(subInstances(doc, component('lib_pegs'))).toEqual([
      { id: 'inst_a', label: 'Peg:1', children: [] },
      { id: 'inst_b', label: 'Peg:2', children: [] },
    ]);
    expect(subInstances(doc, { assembly: { id: 'asm_local' } })).toEqual([
      { id: 'inst_d', label: 'Base:1', children: [] },
      {
        id: 'inst_e',
        label: 'Top:1',
        children: [
          {
            id: 'inst_c',
            label: 'Pegs:1',
            children: [
              { id: 'inst_a', label: 'Peg:1', children: [] },
              { id: 'inst_b', label: 'Peg:2', children: [] },
            ],
          },
        ],
      },
    ]);
  });

  it('stops at an assembly that places itself', () => {
    const doc = host();
    ((doc.assemblies as Json[])[0] as Json).instances = [{ id: 'inst_self', of: { assembly: { id: 'asm_top' } } }];
    expect(JSON.stringify(subInstances(doc, { assembly: { id: 'asm_top' } })).length).toBeLessThan(2000);
  });
});
