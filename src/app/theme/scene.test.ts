import { describe, expect, it } from 'vitest';
import { SCENE_PALETTES, type ScenePalette } from './scene';

/** Every leaf of a palette, by its path. */
function leaves(o: object, at = ''): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [k, v] of Object.entries(o)) {
    const path = at ? `${at}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const [p, x] of leaves(v, path)) out.set(p, x);
    else out.set(path, v);
  }
  return out;
}

const palettes = Object.entries(SCENE_PALETTES) as [string, ScenePalette][];

describe('scene palettes', () => {
  it('cover light, graphite and navy', () => {
    expect(Object.keys(SCENE_PALETTES)).toEqual(['light', 'graphite', 'navy']);
  });

  it('give the light theme the flat grey background of before', () => {
    expect(SCENE_PALETTES.light.backdrop).toEqual({ kind: 'flat', color: 0xf0f0f0 });
  });

  it('set every role in every theme, with colours as 24-bit numbers and opacities from 0 to 1', () => {
    const roles = [...leaves(SCENE_PALETTES.light).keys()].filter((k) => !k.startsWith('backdrop.')).sort();
    for (const [, p] of palettes) {
      const own = leaves(p);
      expect([...own.keys()].filter((k) => !k.startsWith('backdrop.')).sort()).toEqual(roles);
      for (const [path, v] of own) {
        if (path.startsWith('backdrop.') || (path.startsWith('viewCube.') && typeof v === 'string')) continue;
        if (/opacity/i.test(path)) expect(v as number).toBeGreaterThanOrEqual(0);
        if (/opacity/i.test(path)) expect(v as number).toBeLessThanOrEqual(1);
        else expect(Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 0xffffff).toBe(true);
      }
    }
  });

  it('give each gradient backdrop at least two stops, in order from 0 to 1', () => {
    for (const [, p] of palettes) {
      if (p.backdrop.kind === 'flat') continue;
      const at = p.backdrop.stops.map((s) => s.at);
      expect(at.length).toBeGreaterThanOrEqual(2);
      expect(at[0]).toBe(0);
      expect(at[at.length - 1]).toBe(1);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
    }
  });

  it('draw the view cube in CSS colours its canvas understands', () => {
    for (const [, p] of palettes)
      for (const c of [p.viewCube.face, p.viewCube.faceBorder, p.viewCube.label]) expect(c).toMatch(/^#[0-9a-f]{6}$/);
  });
});
