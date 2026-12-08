import { describe, expect, it } from 'vitest';
import type { Display, SketchDisplay } from '@tweakcad/worker/src/v2/service/types';
import type { AppServices } from '../services';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MISSING_COLOR } from './panelKit';
import { ProfileRow } from './ProfileRow';
import {
  clickedProfile,
  isMissingProfile,
  profileKey,
  profileOf,
  profilesLabel,
  regionKeysAt,
  toggleProfile,
  type ExtrudeProfile,
} from './profiles';

/** A square loop in the part frame on the plane z = 5, from sketch-frame corners. */
const square = (x0: number, y0: number, x1: number, y1: number) =>
  new Float32Array([x0, y0, 5, x1, y0, 5, x1, y1, 5, x0, y1, 5, x0, y0, 5]);

function displayWith(sketch: Partial<SketchDisplay>): Display {
  const s = {
    feature: 'feat_s',
    frame: { origin: [0, 0, 5], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
    visible: true,
    curves: [],
    externals: [],
    points: [],
    regions: [],
    ...sketch,
  };
  return {
    parts: { part_1: 0 },
    definitions: [
      { index: 0, part: 'part_1', variant: '', rollback: null, bodies: [], sketches: [s], construction: [] },
    ],
  } as unknown as Display;
}

describe('regionKeysAt', () => {
  const display = displayWith({
    regions: [
      { key: 7, row: null, loops: [square(0, 0, 100, 100), square(40, 40, 60, 60)] },
      { key: 8, row: null, loops: [square(40, 40, 60, 60)] },
      { key: 9, row: null, loops: [square(200, 0, 220, 20)] },
    ],
  });

  it('finds the smallest region holding each point, outside its holes', () => {
    expect(regionKeysAt(display, 'part_1', 'feat_s', [[10, 10]])).toEqual([7]);
    expect(regionKeysAt(display, 'part_1', 'feat_s', [[50, 50]])).toEqual([8]);
    expect(
      regionKeysAt(display, 'part_1', 'feat_s', [
        [50, 50],
        [210, 10],
        [10, 10],
        [11, 11],
      ]),
    ).toEqual([8, 9, 7]);
  });

  it('finds nothing outside every region, or for another sketch', () => {
    expect(regionKeysAt(display, 'part_1', 'feat_s', [[150, 150]])).toEqual([]);
    expect(regionKeysAt(display, 'part_1', 'feat_other', [[10, 10]])).toEqual([]);
  });
});

const row = (r: string): ExtrudeProfile => ({ sketch: 'feat_s', row: r });
const lost = (): ExtrudeProfile => ({
  kept: { entity: { id: [], branch: [], side: [], nb: { set: [] }, n: 1, snapshot: {} } },
});

describe('profilesLabel', () => {
  it('names the sketch, then counts the profiles', () => {
    expect(profilesLabel([], 'Sketch 2')).toBeNull();
    expect(profilesLabel([row('a')], 'Sketch 2')).toBe('Sketch 2');
    expect(profilesLabel([row('a'), row('b')], 'Sketch 2')).toBe('2 profiles from Sketch 2');
  });

  it('says how many are missing, never counting them as found', () => {
    expect(profilesLabel([lost()], 'Sketch')).toBe('1 profile missing');
    expect(profilesLabel([lost(), lost()], 'Sketch')).toBe('2 profiles missing');
    expect(profilesLabel([lost(), row('a')], 'Sketch 2')).toBe('1 profile from Sketch 2, 1 missing');
    expect(profilesLabel([row('a'), lost(), row('b'), lost()], 'Sketch 2')).toBe('2 profiles from Sketch 2, 2 missing');
  });
});

describe('clickedProfile', () => {
  it('puts a clicked region in place of the first missing profile', () => {
    const first = lost();
    const second = lost();
    const once = clickedProfile([row('a'), first, second], row('b'));
    expect(once).toEqual([row('a'), row('b'), second]);
    expect(clickedProfile(once, row('c'))).toEqual([row('a'), row('b'), row('c')]);
    expect(once.filter(isMissingProfile)).toHaveLength(1);
  });

  it('adds a region when none is missing, and drops one clicked again', () => {
    expect(clickedProfile([row('a')], row('b'))).toEqual([row('a'), row('b')]);
    const missing = lost();
    expect(clickedProfile([row('a'), missing], row('a'))).toEqual([missing]);
  });
});

describe('ProfileRow', () => {
  const html = (profiles: ExtrudeProfile[]) =>
    renderToStaticMarkup(createElement(ProfileRow, { profiles, sketchName: 'Sketch 2', onRemove: () => undefined }));

  it('lists each missing profile in red with a remove button', () => {
    const out = html([lost(), row('a')]);
    expect(out).toContain('1 profile from Sketch 2, 1 missing');
    expect(out.match(/Missing profile/g)).toHaveLength(1);
    expect(out).toMatch(new RegExp(`color:${MISSING_COLOR.replace(/[()]/g, '\\$&')}[^>]*>Missing profile`));
    expect(out).toMatch(/title="Remove"/);
  });

  it('shows no missing rows when every profile is found, and the hint when there is none', () => {
    expect(html([row('a')])).not.toContain('Missing profile');
    expect(html([])).toContain('Click a closed region');
  });
});

describe('profileOf', () => {
  const boundary = (curve: string) => ({ loop: [{ curve, reversed: false }], holes: { set: [] } }) as never;
  /** An editor document whose sketch `feat_s` holds the region rows `rows`. */
  const editorWith = (rows: string[]) => ({
    document: {
      parts: [
        {
          id: 'part_1',
          timeline: [{ id: 'feat_s', type: 'core.sketch', inputs: { regions: rows.map((id) => ({ id })) } }],
        },
      ],
    },
    newId: () => 'reg_new',
  });

  it("takes a region row the editor's document holds as that row", async () => {
    const display = displayWith({
      regions: [{ key: 7, row: 'reg_held', loops: [square(0, 0, 10, 10)], boundary: boundary('a') }],
    });
    const services = {
      display: { getState: () => ({ display }) },
      editor: editorWith(['reg_held']),
    } as unknown as AppServices;
    expect(await profileOf(services, 'part_1', 7)).toEqual({ sketch: 'feat_s', row: 'reg_held' });
  });

  it('takes a region whose row only a preview wrote by its boundary, under that row', async () => {
    // The preview shown wrote reg_preview for a glyph picked, dropped and picked again: the editor's document has no such row.
    const display = displayWith({
      regions: [{ key: 7, row: 'reg_preview', loops: [square(0, 0, 10, 10)], boundary: boundary('a') }],
    });
    const services = { display: { getState: () => ({ display }) }, editor: editorWith([]) } as unknown as AppServices;
    expect(await profileOf(services, 'part_1', 7)).toEqual({
      sketch: 'feat_s',
      row: 'reg_preview',
      detected: { loop: [{ curve: 'a', reversed: false }], holes: { set: [] } },
    });
  });
});

describe('profileKey', () => {
  const boundary = (curve: string) => ({ loop: [{ curve, reversed: false }], holes: { set: [] } }) as never;
  it('shows a profile picked since the display was built under the region with its boundary', () => {
    const display = displayWith({
      regions: [
        { key: 7, row: null, loops: [square(0, 0, 10, 10)], boundary: boundary('a') },
        { key: 9, row: 'reg_old', loops: [square(20, 0, 30, 10)], boundary: boundary('b') },
      ],
    });
    // Its row is the one the next build writes; the display shown has none yet.
    const picked = { sketch: 'feat_s', row: 'reg_next', detected: boundary('a') } as ExtrudeProfile;
    expect(profileKey(display, 'part_1', picked)).toBe(7);
    expect(profileKey(display, 'part_1', { sketch: 'feat_s', row: 'reg_old' } as ExtrudeProfile)).toBe(9);
    expect(profileKey(display, 'part_1', { sketch: 'feat_s', row: 'reg_gone' } as ExtrudeProfile)).toBeNull();
  });
});

describe('toggleProfile', () => {
  it('drops a region clicked again before the preview of its first click is shown', async () => {
    const boundary = { loop: [{ curve: 'a', reversed: false }], holes: { set: [] } } as never;
    const display = displayWith({ regions: [{ key: 7, row: null, loops: [square(0, 0, 10, 10)], boundary }] });
    const services = {
      display: { getState: () => ({ display }) },
      editor: { newId: () => 'reg_1', document: { parts: [] } },
    } as unknown as AppServices;
    let profiles: ExtrudeProfile[] = [];
    for (let i = 0; i < 2; i++) {
      const r = await toggleProfile(services, 'part_1', profiles, 7);
      if (r && 'toggle' in r) profiles = r.toggle(profiles);
    }
    expect(profiles).toEqual([]);
  });

  it("takes a detected region's boundary from the display, so a click never waits for a build", async () => {
    const detected = (curve: string) => ({ loop: [{ curve, reversed: false }], holes: { set: [] } }) as never;
    const display = displayWith({
      regions: [
        { key: 7, row: null, loops: [square(0, 0, 10, 10)], boundary: detected('a') },
        { key: 9, row: null, loops: [square(20, 0, 30, 10)], boundary: detected('b') },
      ],
    });
    let n = 0;
    // The worker is busy with a build that does not end: nothing asked of it is answered.
    const services = {
      display: { getState: () => ({ display }) },
      editor: { newId: () => `reg_${++n}`, document: { parts: [] } },
      pick: () => new Promise(() => undefined),
    } as unknown as AppServices;
    let profiles: ExtrudeProfile[] = [];
    for (const key of [7, 9]) {
      const r = await toggleProfile(services, 'part_1', profiles, key);
      if (r && 'toggle' in r) profiles = r.toggle(profiles);
    }
    expect(profiles.map((p) => ('detected' in p ? [p.row, p.detected?.loop] : null))).toEqual([
      ['reg_1', [{ curve: 'a', reversed: false }]],
      ['reg_2', [{ curve: 'b', reversed: false }]],
    ]);
  });
});
