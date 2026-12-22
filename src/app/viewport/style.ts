/**
 * The viewport's colours and sizes that are the same in every theme. The
 * ones that follow the theme (background, grid, edges, sketch lines) are in
 * `app/theme/scene.ts`.
 */
import type { DefaultBodyColor } from '../../storage/appSettings';

/**
 * The colour of a body no attribute colours (16.1), by the display
 * setting: `scene` is drawn, `icon` stands for it in the browser.
 */
export const DEFAULT_BODY_COLORS: Readonly<Record<DefaultBodyColor, { scene: number; icon: string }>> = {
  steel: { scene: 0xeceef1, icon: '#8a94a3' },
  blue: { scene: 0x6699cc, icon: '#6699cc' },
};

/** Edges of a body whose feature is selected. */
export const SELECTED_EDGE_COLOR = 0x1a6fd1;
/** A selected body glows in its own colour mixed halfway to white, at this intensity. */
export const HIGHLIGHT_GLOW = 0.35;
/** Opacity of bodies while a sketch is edited. */
export const GHOST_OPACITY = 0.25;

export interface HighlightStyle {
  faceColor: number;
  faceOpacity: number;
  lineColor: number;
  regionColor: number;
  regionOpacity: number;
  /** Opacity of a standard plane in this state. */
  planeOpacity: number;
}

export const SELECTION: HighlightStyle = {
  faceColor: 0xfacc15,
  faceOpacity: 0.35,
  lineColor: 0xeab308,
  regionColor: 0xfbbf24,
  regionOpacity: 0.35,
  planeOpacity: 0.45,
};

/** Where a feature could not build (a fillet's or chamfer's failing edges, a face a shell cannot offset): red, a face nearly opaque so it reads red on every body colour. */
export const FAULT: HighlightStyle = {
  faceColor: 0xef4444,
  faceOpacity: 0.75,
  lineColor: 0xdc2626,
  regionColor: 0xef4444,
  regionOpacity: 0.25,
  planeOpacity: 0.45,
};

/** Hovered edges, curves and points are orange: they stand out on a picked (yellow) face and on a body. */
export const PRESELECTION: HighlightStyle = {
  faceColor: 0xfef08a,
  faceOpacity: 0.35,
  lineColor: 0xf97316,
  regionColor: 0x60a5fa,
  regionOpacity: 0.25,
  planeOpacity: 0.45,
};

export const SKETCH_CONSTRUCTION = 0x94a3b8;
/** A shown sketch's closed profiles: a pale orange that stays visible on every body colour. */
export const SKETCH_PROFILE = 0xffb066;
export const SKETCH_PROFILE_OPACITY = 0.38;
/** Sketch curves sit this far above their plane, so a sketch on a face is not hidden by it. */
export const SKETCH_LIFT = 0.01;

export const CONSTRUCTION_FILL = 0x3b82f6;
export const CONSTRUCTION_OUTLINE = 0x1d4ed8;
export const CONSTRUCTION_PLANE_SIZE = 80;
export const CONSTRUCTION_OPACITY = 0.12;

export const STANDARD_PLANE_SIZE = 60;
export const STANDARD_PLANE_OPACITY = 0.15;

/** Pick tolerance for body edges and vertices, sketch curves and points and construction geometry, in screen pixels. */
export const PICK_PIXELS = 5;

/** Width of a highlighted edge, sketch curve or construction outline, in screen pixels. */
export const HIGHLIGHT_EDGE_PIXELS = 2;

/** Render orders: translucent layers after solid bodies, highlights after them, the joint glyph over everything. */
export const ORDER = {
  thread: 800,
  region: 900,
  highlight: 999,
  construction: 1450,
  standard: 1500,
  glyph: 1600,
} as const;
