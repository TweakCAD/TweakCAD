import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { defaultAppSettings, mergeAppSettings } from '../../storage/appSettings';
import { SCENE_PALETTES } from '../theme/scene';
import { HOUSE_LOOK, edgeColor, sceneLook, sectionCapColor, sketchScene } from './look';
import { DEFAULT_BODY_COLORS } from './style';

describe('the scene look', () => {
  it('takes the theme palette and the display and grid settings', () => {
    const settings = mergeAppSettings(defaultAppSettings(), {
      display: { shading: 'simple', falloff: 65, bodyColor: 'blue', edges: 'follow' },
      grid: { size: 500, visible: false },
    });
    expect(sceneLook(settings, 'navy')).toEqual({
      palette: SCENE_PALETTES.navy,
      shading: 'simple',
      falloff: 0.65,
      bodyColor: DEFAULT_BODY_COLORS.blue.scene,
      edges: 'follow',
      grid: { size: 500, visible: false },
    });
  });

  it('is, for thumbnails, the light theme with every setting at its default', () => {
    expect(HOUSE_LOOK).toEqual(sceneLook(defaultAppSettings(), 'light'));
    expect(HOUSE_LOOK.shading).toBe('metal');
    expect(HOUSE_LOOK.bodyColor).toBe(DEFAULT_BODY_COLORS.blue.scene);
  });

  it('draws edges dark, or light on dark bodies when edges follow the body', () => {
    const black = new THREE.Color(0x212121);
    const white = new THREE.Color(0xfafafa);
    expect(edgeColor(HOUSE_LOOK, black)).toBe(HOUSE_LOOK.palette.edge);
    const follow = { ...HOUSE_LOOK, edges: 'follow' as const };
    expect(edgeColor(follow, black)).toBe(follow.palette.edgeOnDark);
    expect(edgeColor(follow, white)).toBe(follow.palette.edge);
  });

  it('caps a section a shade apart from the default body colour', () => {
    const steel = { ...HOUSE_LOOK, bodyColor: DEFAULT_BODY_COLORS.steel.scene };
    const steelCap = new THREE.Color(sectionCapColor(steel));
    expect(steelCap.getHex()).not.toBe(steel.bodyColor);
    expect(steelCap.r).toBeLessThan(new THREE.Color(steel.bodyColor).r);
    const blue = { ...HOUSE_LOOK, bodyColor: DEFAULT_BODY_COLORS.blue.scene };
    expect(new THREE.Color(sectionCapColor(blue)).r).toBeGreaterThan(new THREE.Color(blue.bodyColor).r);
  });

  it('hands the sketch its theme colours and the grid size', () => {
    const look = sceneLook(mergeAppSettings(defaultAppSettings(), { grid: { size: 1000 } }), 'graphite');
    expect(sketchScene(look)).toEqual({ palette: SCENE_PALETTES.graphite.sketchEditing, gridSize: 1000 });
  });
});
