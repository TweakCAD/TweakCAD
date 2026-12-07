import { describe, expect, it } from 'vitest';
import { Editor, seededIds } from '@tweakcad/editor';
import { standardDocument } from '../../../lib/editor/src/testDocs';
import type { AppServices } from '../services';
import type { Display } from '@tweakcad/worker/src/v2/service/types';
import { labelOf, shownConstruction } from './picks';

describe('pick labels (panel lists and Select Other)', () => {
  const { doc, ids } = standardDocument();
  const editor = new Editor(doc, { ids: seededIds(3) });
  const display = {
    entities: [
      { key: 0, kind: 'body', body: 0, feature: 'f' },
      { key: 1, kind: 'vertex', body: 0, feature: 'f' },
      { key: 2, kind: 'region', body: null, feature: ids.sketch },
    ],
    definitions: [{ bodies: [{ key: 0, name: 'Body 2' }] }],
  };
  const services = { editor, display: { getState: () => ({ display }) } } as unknown as AppServices;

  it('names a vertex by its body and a profile by its sketch', () => {
    expect(labelOf(services, { key: 1 })).toBe('Vertex of Body 2');
    expect(labelOf(services, { key: 2 })).toMatch(/^Profile of \S/);
    expect(labelOf(services, { standard: 'xy' })).toBe('XY plane');
  });
});

describe('a browser row taken as a pick', () => {
  const display = {
    definitions: [
      { construction: [] },
      { construction: [{ key: 7, feature: 'plane1', kind: 'plane', visible: false }] },
    ],
  } as unknown as Display;

  it('is the construction a construction row shows, and any other item itself', () => {
    expect(shownConstruction(display, { feature: 'plane1' })).toEqual({ key: 7 });
    expect(shownConstruction(display, { feature: 'extrude1' })).toEqual({ feature: 'extrude1' });
    expect(shownConstruction(display, { standard: 'xz' })).toEqual({ standard: 'xz' });
    expect(shownConstruction(null, { feature: 'plane1' })).toEqual({ feature: 'plane1' });
  });
});
