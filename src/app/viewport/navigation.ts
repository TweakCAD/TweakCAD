/**
 * What the mouse does to the view, by preset: which button and keys orbit,
 * pan or zoom on a drag, and which way the wheel zooms. A left click picks
 * under every preset; a left drag orbits, or pans with Shift, only under
 * TweakCAD's own.
 */
import type * as THREE from 'three';
import type { MousePreset } from '../../storage/appSettings';

export type DragAction = 'orbit' | 'pan' | 'zoom';

export interface DragStart {
  /** `MouseEvent.button`: 0 left, 1 middle, 2 right. */
  button: number;
  shift: boolean;
  /** Ctrl, or Cmd on a Mac. */
  ctrl: boolean;
}

/** What a drag that starts with this button and these keys does; null for nothing. */
export function dragAction(preset: MousePreset, e: DragStart): DragAction | null {
  switch (preset) {
    case 'tweakcad':
      // Middle pans, and so does any button with Shift (a mouse or trackpad without a middle button);
      // every other button orbits, the mouse's side buttons included.
      return e.button === 1 || e.shift ? 'pan' : 'orbit';
    case 'fusion':
      return e.button === 1 ? (e.shift ? 'orbit' : 'pan') : null;
    case 'solidworks':
      return e.button === 1 ? (e.ctrl ? 'pan' : e.shift ? 'zoom' : 'orbit') : null;
    case 'onshape':
      if (e.button === 2) return e.ctrl ? 'pan' : 'orbit';
      return e.button === 1 ? 'pan' : null;
  }
}

/** The presets as the settings list them, each with what its buttons do. */
export const MOUSE_PRESETS: readonly { id: MousePreset; label: string; orbit: string; pan: string; zoom: string }[] = [
  {
    id: 'tweakcad',
    label: 'TweakCAD',
    orbit: 'Left or right drag',
    pan: 'Middle drag, or Shift + left or right drag',
    zoom: 'Wheel',
  },
  { id: 'fusion', label: 'Fusion', orbit: 'Shift + middle drag', pan: 'Middle drag', zoom: 'Wheel' },
  {
    id: 'solidworks',
    label: 'SolidWorks',
    orbit: 'Middle drag',
    pan: 'Ctrl + middle drag',
    zoom: 'Wheel, or Shift + middle drag',
  },
  { id: 'onshape', label: 'Onshape', orbit: 'Right drag', pan: 'Middle drag, or Ctrl + right drag', zoom: 'Wheel' },
];

/** What one wheel notch (100 pixels of `deltaY`) scales the camera's distance by, zooming in: 15 % nearer. */
const NOTCH = 0.85;
/** Pixels of `deltaY` in a line (`deltaMode` 1) and a page (2), as browsers scroll text. */
const LINE_PIXELS = 100 / 3;
const PAGE_PIXELS = 800;

/**
 * The factor a wheel event scales the camera's distance by, below 1 zooming
 * in: a notch's 100 pixels is one step, so a spin that sends several notches
 * in one event takes that many steps and a touchpad's few pixels a fraction
 * of one. `deltaMode` is the event's unit (0 pixels, 1 lines, 2 pages).
 */
export function wheelZoom(deltaY: number, deltaMode: number, invert: boolean): number {
  const pixels = deltaY * (deltaMode === 1 ? LINE_PIXELS : deltaMode === 2 ? PAGE_PIXELS : 1);
  return NOTCH ** ((invert ? pixels : -pixels) / 100);
}

/** The factor a zoom drag `dy` pixels down scales the camera's distance by: dragging up zooms in. */
export function dragZoom(dy: number, invert: boolean): number {
  return Math.exp((invert ? -dy : dy) * 0.005);
}

/** The nearest the camera comes to the view's centre, in millimetres. */
export const MIN_RADIUS = 1;

/**
 * The camera's distance after a zoom from `current` toward `wanted`.
 * Zooming in goes as far as asked, down to `MIN_RADIUS`; zooming out stops
 * at `limit`, or stays put where the camera is already beyond it (a large
 * model framed from far away), so a zoom never jumps the other way.
 */
export function zoomRadius(current: number, wanted: number, limit: number): number {
  if (wanted <= current) return Math.max(MIN_RADIUS, wanted);
  return Math.min(wanted, Math.max(limit, current));
}

/**
 * The view's centre after a zoom from `before` to `after` mm toward `point`,
 * a point on the plane through the centre facing the camera. The centre moves
 * toward it by 1 − after/before of the way, which keeps the camera, the point
 * and the point's place on screen on one line of sight: the point under the
 * pointer stays under it.
 */
export function zoomCentre(target: THREE.Vector3, point: THREE.Vector3, before: number, after: number): THREE.Vector3 {
  return target.clone().lerp(point, 1 - after / before);
}

/**
 * The framing `framing` gives, its centre moved along `normal` onto the plane
 * through `origin`. Looking along the normal, the picture keeps its centre,
 * and the view orbits and zooms about a point on the plane: zooming in nears
 * the plane rather than passing through it toward a point beyond.
 */
export function onPlane<F extends { target: THREE.Vector3; radius: number }>(
  framing: F,
  origin: readonly [number, number, number],
  normal: readonly [number, number, number],
): F {
  const [nx, ny, nz] = normal;
  const t = framing.target;
  const off = (t.x - origin[0]) * nx + (t.y - origin[1]) * ny + (t.z - origin[2]) * nz;
  return { ...framing, target: t.clone().set(t.x - off * nx, t.y - off * ny, t.z - off * nz) };
}
