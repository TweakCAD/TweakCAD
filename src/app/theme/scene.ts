/**
 * The 3D view's colours for each theme. The scene needs numbers and is
 * tested without a DOM, so these are values here, not CSS variables;
 * `scene.test.ts` checks every theme sets every role. Colours that do not
 * depend on the background (selection, hover, datum axes, snap markers)
 * stay with the code that draws them.
 */
import type { Theme } from './theme';

/** A background colour stop: `at` from 0 to 1 along the gradient. */
export interface BackdropStop {
  at: number;
  color: number;
}

/**
 * The view's background: one colour, a gradient from top to bottom, or an
 * elliptical one out from a centre (`cx`, `cy` from the top left, `rx`,
 * `ry`; all as fractions of the view).
 */
export type Backdrop =
  | { kind: 'flat'; color: number }
  | { kind: 'linear'; stops: BackdropStop[] }
  | { kind: 'radial'; cx: number; cy: number; rx: number; ry: number; stops: BackdropStop[] };

/** The sketch being edited. */
export interface SketchPalette {
  /** Curves and the outline of points. */
  line: number;
  /** Curves of a sketch with no freedom left. */
  defined: number;
  /** Dimension and extension lines, arrowheads. */
  dimension: number;
  /** A driven (reported) dimension's lines. */
  dimensionDriven: number;
  /** The selection box. */
  box: number;
  /** The sketch grid's lines. */
  grid: number;
  gridOpacity: number;
}

/** The orientation cube. */
export interface ViewCubePalette {
  /** A face's fill, its border and its label, as CSS colours for the canvas that draws them. */
  face: string;
  faceBorder: string;
  label: string;
  edge: number;
  corner: number;
  outline: number;
  hover: number;
}

export interface ScenePalette {
  backdrop: Backdrop;
  /** The ground grid: its lines, and the two through the origin. */
  grid: { line: number; lineOpacity: number; center: number; centerOpacity: number };
  /** Body edges. */
  edge: number;
  /** Edges of dark bodies, when edges follow the body. */
  edgeOnDark: number;
  /** Curves and points of a shown sketch, not being edited. */
  sketch: number;
  sketchEditing: SketchPalette;
  viewCube: ViewCubePalette;
}

const LIGHT: ScenePalette = {
  backdrop: { kind: 'flat', color: 0xf0f0f0 },
  grid: { line: 0xd9dde3, lineOpacity: 1, center: 0xc2c8d0, centerOpacity: 1 },
  edge: 0x333333,
  edgeOnDark: 0xbdbdbd,
  sketch: 0x3b82f6,
  sketchEditing: {
    line: 0x3b82f6,
    defined: 0x1f2937,
    dimension: 0x6b7280,
    dimensionDriven: 0xb6bcc6,
    box: 0x3b82f6,
    grid: 0xd9dde3,
    gridOpacity: 0.5,
  },
  viewCube: {
    face: '#f0f0f0',
    faceBorder: '#dddddd',
    label: '#444444',
    edge: 0xe8e8e8,
    corner: 0xdddddd,
    outline: 0xbbbbbb,
    hover: 0xaaddff,
  },
};

/** A neutral mid grey, light enough that dark bodies still read against it. */
const GRAPHITE: ScenePalette = {
  backdrop: {
    kind: 'linear',
    stops: [
      { at: 0, color: 0x5a5d63 },
      { at: 1, color: 0x393b3f },
    ],
  },
  grid: { line: 0x5e6167, lineOpacity: 1, center: 0x74777e, centerOpacity: 1 },
  edge: 0x1e1e1e,
  edgeOnDark: 0xc4c4c4,
  sketch: 0x60a5fa,
  sketchEditing: {
    line: 0x60a5fa,
    defined: 0xe5e7eb,
    dimension: 0xb0b0b0,
    dimensionDriven: 0x7c8088,
    box: 0x60a5fa,
    grid: 0x74777e,
    gridOpacity: 0.5,
  },
  viewCube: {
    face: '#d9dbde',
    faceBorder: '#c4c7cc',
    label: '#2d2f33',
    edge: 0xc9ccd0,
    corner: 0xbec1c6,
    outline: 0x8d9096,
    hover: 0x9fcfff,
  },
};

/** Deep blue-black, lighter in the middle of the view. */
const NAVY: ScenePalette = {
  backdrop: {
    kind: 'radial',
    cx: 0.5,
    cy: 0.4,
    rx: 0.9,
    ry: 0.85,
    stops: [
      { at: 0, color: 0x3b4763 },
      { at: 0.55, color: 0x222838 },
      { at: 1, color: 0x12151c },
    ],
  },
  grid: { line: 0xffffff, lineOpacity: 0.06, center: 0xffffff, centerOpacity: 0.13 },
  edge: 0x10131a,
  edgeOnDark: 0xb4bccb,
  sketch: 0x60a5fa,
  sketchEditing: {
    line: 0x60a5fa,
    defined: 0xe2e8f0,
    dimension: 0x9aa6bd,
    dimensionDriven: 0x5d6880,
    box: 0x60a5fa,
    grid: 0xffffff,
    gridOpacity: 0.05,
  },
  viewCube: {
    face: '#d5dbe5',
    faceBorder: '#bcc4d2',
    label: '#1f2533',
    edge: 0xc3cad6,
    corner: 0xb8c0cd,
    outline: 0x8792a6,
    hover: 0x9cc8ff,
  },
};

export const SCENE_PALETTES: Readonly<Record<Theme, ScenePalette>> = { light: LIGHT, graphite: GRAPHITE, navy: NAVY };
