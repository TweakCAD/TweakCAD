import { describe, expect, it } from 'vitest';
import { defaultAppSettings, mergeAppSettings } from './appSettings';

describe('app settings', () => {
  it('default to the system theme, metal shading at falloff 10, steel, dark edges and a 200 mm grid', () => {
    const s = defaultAppSettings();
    expect(s.display).toEqual({
      theme: 'system',
      systemDark: 'graphite',
      shading: 'metal',
      falloff: 10,
      bodyColor: 'steel',
      edges: 'dark',
    });
    expect(s.grid).toEqual({ size: 200, visible: true });
    expect(s.navigation).toEqual({ mouse: 'tweakcad', invertZoom: false, zoomToPointer: true, orbitAround: 'center' });
  });

  it('take what a patch sets and keep the rest', () => {
    const s = mergeAppSettings(defaultAppSettings(), { display: { falloff: 70 }, grid: { visible: false } });
    expect(s.display.falloff).toBe(70);
    expect(s.display.shading).toBe('metal');
    expect(s.grid).toEqual({ size: 200, visible: false });
    expect(s.ai.bridgePort).toBe(7788);
  });

  it('refuse values out of range or of the wrong kind, keeping the value before', () => {
    const base = mergeAppSettings(defaultAppSettings(), { display: { theme: 'navy' } });
    const s = mergeAppSettings(base, {
      display: { theme: 'sepia', falloff: 140, edges: 7, shading: 'metal' },
      grid: { size: 5, visible: 'yes' },
      navigation: { mouse: 'blender', orbitAround: 'pointer' },
      ai: { bridgePort: 70000 },
    });
    expect(s.display.theme).toBe('navy');
    expect(s.display.falloff).toBe(10);
    expect(s.display.edges).toBe('dark');
    expect(s.grid).toEqual({ size: 200, visible: true });
    expect(s.navigation.mouse).toBe('tweakcad');
    expect(s.navigation.orbitAround).toBe('pointer');
    expect(s.ai.bridgePort).toBe(7788);
  });

  it('read stored settings missing sections or fields as the defaults', () => {
    const s = mergeAppSettings(defaultAppSettings(), { ai: { bridgeEnabled: true }, unknown: { x: 1 } });
    expect(s.ai.bridgeEnabled).toBe(true);
    expect(s.display).toEqual(defaultAppSettings().display);
    expect(mergeAppSettings(defaultAppSettings(), null)).toEqual(defaultAppSettings());
    expect(mergeAppSettings(defaultAppSettings(), 'corrupt')).toEqual(defaultAppSettings());
  });

  it('never share objects with the settings merged from', () => {
    const base = defaultAppSettings();
    const s = mergeAppSettings(base, {});
    s.grid.size = 500;
    expect(base.grid.size).toBe(200);
  });
});
