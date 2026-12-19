import { describe, expect, it } from 'vitest';
import { base32Encode } from '../base32';
import { readDocument, type ReadResult } from './document';
import type { Json } from './reader';

const id = (kind: string, n: number) => `${kind}_${base32Encode(new Uint8Array(16).fill(n))}`;
let nextValue = 1;
const val = (text: string): Json => ({ id: id('val', nextValue++), def: { expr: { text, grammar: 1, refs: {} } } });

const PART = id('part', 1);

function read(type: string, inputs: Json): ReadResult {
  const feature = {
    id: id('feat', 1),
    type,
    typeVersion: 1,
    name: 'Hole',
    suppressed: val('false'),
    frozen: { live: {} },
    command: { alone: {} },
    inputs,
  };
  const part = {
    id: PART,
    name: 'Part',
    parameters: [],
    timeline: [feature],
    rollback: { end: {} },
    groups: [],
    sets: [],
    contexts: [],
    attributes: [],
    configurations: [],
    notes: [],
    properties: {},
  };
  return readDocument(
    JSON.parse(
      JSON.stringify({
        format: 'tweakcad.document',
        schemaVersion: 2,
        namingRules: 1,
        id: id('doc', 1),
        metadata: {
          name: 'Hole',
          description: '',
          createdAt: '2026-11-05T00:00:00Z',
          updatedAt: '2026-11-05T00:00:00Z',
          writer: { app: 'test', version: '0' },
          origin: { original: {} },
        },
        properties: {},
        settings: {},
        parameters: [],
        parts: [part],
        assemblies: [],
        root: { part: { id: PART } },
        folders: [],
        views: [],
        library: [],
        assets: {},
        names: {},
      }),
    ),
  );
}

const refused = (result: ReadResult) =>
  result.diagnostics
    .filter((d) => d.severity === 'refuse')
    .map((d) => `${d.code} ${d.path.replace('/parts/0/timeline/0/inputs', '')}`);

const face = { object: { feature: { id: id('feat', 2) } } };
const hole = (more: Json = {}, placement: Json = { face }): Json => ({
  placement,
  positions: [{ id: id('hp', 1), at: { at: { v: val('vector(1 mm, 2 mm, 0 mm)') } } }],
  kind: val('"simple"'),
  diameter: val('5 mm'),
  depth: { distance: { d: val('10 mm') } },
  tip: { flat: {} },
  thread: { none: {} },
  ...more,
});
const origin = () => ({ at: { v: val('vector(40 mm, 0 mm, -2 mm)') } });
const xAxis = () => ({ vector: { v: val('vector(0.05 mm, 0 mm, 1 mm)'), reversed: val('false') } });

describe('core.hole', () => {
  it("reads a face placement's optional face frame: an origin, an x direction, or both", () => {
    expect(refused(read('core.hole', hole()))).toEqual([]);
    for (const faceFrame of [{ origin: origin() }, { xAxis: xAxis() }, { origin: origin(), xAxis: xAxis() }])
      expect(refused(read('core.hole', hole({ faceFrame })))).toEqual([]);
  });

  it('refuses a face frame that gives neither, is malformed, or goes with an attached frame', () => {
    expect(refused(read('core.hole', hole({ faceFrame: {} })))).toEqual(['bad-value /faceFrame']);
    expect(refused(read('core.hole', hole({ faceFrame: { origin: { at: {} } } })))).toEqual([
      'missing-field /faceFrame/origin/at/v',
      'wrong-type /faceFrame/origin/at/v',
    ]);
    expect(
      refused(read('core.hole', hole({ faceFrame: { xAxis: { vector: { v: val('vector(0 mm, 0 mm, 1 mm)') } } } }))),
    ).toEqual(['missing-field /faceFrame/xAxis/vector/reversed', 'wrong-type /faceFrame/xAxis/vector/reversed']);
    expect(refused(read('core.hole', hole({ faceFrame: { xAxis: val('1 mm') } }))).length).toBeGreaterThan(0);
    const frame = {
      frame: {
        attach: {
          support: [face],
          mode: val('"plane"'),
          offset: val('placement(vector(0 mm, 0 mm, 0 mm), rotate(vector(0, 0, 1), 0 deg))'),
          flip: val('false'),
        },
      },
    };
    expect(refused(read('core.hole', hole({ faceFrame: { origin: origin() } }, frame)))).toEqual([
      'bad-value /faceFrame',
    ]);
  });
});
