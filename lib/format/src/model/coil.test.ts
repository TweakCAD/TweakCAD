import { describe, expect, it } from 'vitest';
import { base32Encode } from '../base32';
import { readDocument, type ReadResult } from './document';
import type { Json } from './reader';

const id = (kind: string, n: number) => `${kind}_${base32Encode(new Uint8Array(16).fill(n))}`;
let nextValue = 1;
const val = (text: string): Json => ({ id: id('val', nextValue++), def: { expr: { text, grammar: 1, refs: {} } } });

const PART = id('part', 1);

/** A coil about the z axis through the origin: five turns over 20 mm of a round section, `more` replacing fields. */
function coil(more: Json = {}, drop: string[] = []): Json {
  const inputs: Json = {
    axis: {
      through: {
        point: { of: { ref: { standard: { name: 'origin' } } } },
        direction: { normal: { ref: { standard: { name: 'xy' } }, reversed: val('false') } },
      },
    },
    diameter: val('20 mm'),
    advance: { turns: { t: val('5') } },
    height: val('20 mm'),
    handedness: val('"left"'),
    section: { shape: { kind: val('"round"'), size: val('2 mm') } },
    operation: { op: val('"new"'), targets: { all: {} }, keepTools: val('false') },
    ...more,
  };
  return Object.fromEntries(Object.entries(inputs).filter(([key]) => !drop.includes(key)));
}

function read(inputs: Json): ReadResult {
  const feature = {
    id: id('feat', 1),
    type: 'core.coil',
    typeVersion: 1,
    name: 'Coil',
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
          name: 'Coil',
          description: '',
          createdAt: '2026-11-07T00:00:00Z',
          updatedAt: '2026-11-07T00:00:00Z',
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

const found = (result: ReadResult, severity: string) =>
  result.diagnostics
    .filter((d) => d.severity === severity)
    .map((d) => `${d.code} ${d.path.replace('/parts/0/timeline/0/inputs', '')}`);

describe('core.coil advance', () => {
  it('reads turns and height, pitch and height, and turns and pitch with no height', () => {
    expect(read(coil()).diagnostics).toEqual([]);
    expect(read(coil({ advance: { pitch: { p: val('4 mm') } } })).diagnostics).toEqual([]);
    expect(
      read(coil({ advance: { turnsAndPitch: { t: val('5.5'), p: val('4 mm') } } }, ['height'])).diagnostics,
    ).toEqual([]);
  });

  it('refuses a height beside turns and pitch, and a missing one beside either alone', () => {
    expect(found(read(coil({ advance: { turnsAndPitch: { t: val('5'), p: val('4 mm') } } })), 'refuse')).toEqual([
      'bad-value /height',
    ]);
    expect(found(read(coil({}, ['height'])), 'refuse')).toEqual(['missing-field /height']);
    expect(found(read(coil({ advance: { pitch: { p: val('4 mm') } } }, ['height'])), 'refuse')).toEqual([
      'missing-field /height',
    ]);
  });

  it('refuses turns that are a length and a turns-and-pitch missing its pitch', () => {
    expect(found(read(coil({ advance: { turns: { t: val('5 mm') } } })), 'refuse')).toEqual([
      'bad-expression /advance/turns/t/def/expr',
    ]);
    expect(found(read(coil({ advance: { turnsAndPitch: { t: val('5') } } }, ['height'])), 'refuse')).toEqual([
      'missing-field /advance/turnsAndPitch/p',
    ]);
  });
});

describe('core.coil section', () => {
  it('reads each section shape, and sketch profiles', () => {
    for (const kind of ['round', 'square', 'triangleExternal', 'triangleInternal'])
      expect(read(coil({ section: { shape: { kind: val(`"${kind}"`), size: val('2 mm') } } })).diagnostics).toEqual([]);
    const region = { object: { feature: { id: id('feat', 2) } } };
    expect(found(read(coil({ section: { profiles: { set: [region] } } }, ['diameter'])), 'pause')).toEqual([]);
  });

  it('refuses a section shape with no diameter', () => {
    expect(found(read(coil({}, ['diameter'])), 'refuse')).toEqual(['missing-field /diameter']);
  });
});
