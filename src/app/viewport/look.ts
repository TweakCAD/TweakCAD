/**
 * How the viewport draws, as one value: the theme's scene colours and the
 * display and grid settings. The app makes it from the settings and the
 * theme (`sceneLook`) and hands it to `Viewport.setLook`; thumbnails draw in
 * `HOUSE_LOOK` whatever the user chose, so shared pictures look alike.
 */
import * as THREE from 'three';
import {
  defaultAppSettings,
  type AppSettings,
  type EdgeStyle,
  type Shading,
} from '../../storage/appSettings';
import { SCENE_PALETTES, type ScenePalette } from '../theme/scene';
import type { Theme } from '../theme/theme';
import type { SketchScene } from '../../sketcher/host';
import { luminance } from './bodyMaterial';
import { DEFAULT_BODY_COLORS } from './style';

export interface SceneLook {
  palette: ScenePalette;
  shading: Shading;
  /** How far metal shading darkens faces turned from the viewer, 0 to 1. */
  falloff: number;
  /** The colour of a body no attribute colours. */
  bodyColor: number;
  edges: EdgeStyle;
  grid: { size: number; visible: boolean };
}

/** The look for these settings in this theme. */
export function sceneLook(settings: Pick<AppSettings, 'display' | 'grid'>, theme: Theme): SceneLook {
  const { display, grid } = settings;
  return {
    palette: SCENE_PALETTES[theme],
    shading: display.shading,
    falloff: display.falloff / 100,
    bodyColor: DEFAULT_BODY_COLORS[display.bodyColor].scene,
    edges: display.edges,
    grid: { size: grid.size, visible: grid.visible },
  };
}

/** The light theme with every setting at its default. */
export const HOUSE_LOOK: SceneLook = sceneLook(defaultAppSettings(), 'light');

/** Below this luminance a body counts as dark, for edges that follow the body. */
const DARK_BODY = 0.3;

/** The edge colour of a body of `color` (not selected). */
export function edgeColor(look: SceneLook, color: THREE.Color): number {
  return look.edges === 'follow' && luminance(color) < DARK_BODY ? look.palette.edgeOnDark : look.palette.edge;
}

/** The section cap's fill: the default body colour a shade apart, lighter for a dark one and darker for a light one. */
export function sectionCapColor(look: SceneLook): number {
  const c = new THREE.Color(look.bodyColor);
  return luminance(c) > 0.5 ? c.lerp(BLACK, 0.2).getHex() : c.lerp(WHITE, 0.4).getHex();
}

const BLACK = new THREE.Color(0x000000);
const WHITE = new THREE.Color(0xffffff);

/** How the sketch being edited is drawn in `look`. */
export function sketchScene(look: SceneLook): SketchScene {
  return { palette: look.palette.sketchEditing, gridSize: look.grid.size };
}
