/**
 * How large a part's origin planes and axes are drawn: fitted to the model,
 * as reference planes are in other CAD tools. Each plane covers the shown
 * bodies' bounds as seen in that plane, and each axis spans them along its
 * direction, both reaching the origin and 5 % larger than the bodies. A
 * direction the bodies have no depth in (a flat plate's thickness) still
 * gets a tenth of the model's size either side. With no bodies, everything
 * is `EMPTY_SIZE` across, centred on the origin.
 */
import * as THREE from 'three';
import type { FrameDisplay, Vec3 } from '@tweakcad/worker/src/v2/service/types';
import type { StandardDatum, StandardPlane } from '../selection';
import { STANDARD_PLANE_SIZE } from './style';

/** The size of the origin's planes and axes with no bodies, in millimetres. */
export const EMPTY_SIZE = STANDARD_PLANE_SIZE;

/** How much larger than the bodies the planes and axes are. */
const MARGIN = 0.05;
/** The least span, as a share of the model's largest dimension. */
const LEAST = 0.2;

export interface Span {
  min: number;
  max: number;
}

export type OriginAxis = Exclude<StandardDatum, 'origin'>;

export interface OriginSizes {
  /** Each plane's rectangle in its own frame: along its `x` (u) and `y` (v). */
  planes: Record<StandardPlane, { u: Span; v: Span }>;
  /** Each axis's extent along its direction. */
  axes: Record<OriginAxis, Span>;
}

const AXIS_DIRECTIONS: Record<OriginAxis, Vec3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

/** The span the box covers along `direction` (a unit vector), with the origin, padded and held to the least span. */
function spanAlong(corners: readonly THREE.Vector3[], direction: Vec3, size: number): Span {
  const d = new THREE.Vector3(...direction);
  let min = 0;
  let max = 0;
  for (const c of corners) {
    const t = c.dot(d);
    min = Math.min(min, t);
    max = Math.max(max, t);
  }
  const pad = ((max - min) * MARGIN) / 2;
  min -= pad;
  max += pad;
  const least = size * LEAST;
  if (max - min < least) {
    const mid = (min + max) / 2;
    min = mid - least / 2;
    max = mid + least / 2;
  }
  return { min, max };
}

/** The origin's planes and axes for bodies within `box`, in the frames given for the planes. */
export function originSizes(box: THREE.Box3, frames: Record<StandardPlane, FrameDisplay>): OriginSizes {
  const names = Object.keys(frames) as StandardPlane[];
  if (box.isEmpty()) {
    const half = { min: -EMPTY_SIZE / 2, max: EMPTY_SIZE / 2 };
    return {
      planes: Object.fromEntries(names.map((n) => [n, { u: half, v: half }])) as OriginSizes['planes'],
      axes: { x: half, y: half, z: half },
    };
  }
  const { min, max } = box;
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(
    (i) => new THREE.Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z),
  );
  const extent = box.getSize(new THREE.Vector3());
  const size = Math.max(extent.x, extent.y, extent.z, 1e-6);
  const planes = Object.fromEntries(
    names.map((n) => [n, { u: spanAlong(corners, frames[n].x, size), v: spanAlong(corners, frames[n].y, size) }]),
  ) as OriginSizes['planes'];
  const axes = Object.fromEntries(
    (Object.keys(AXIS_DIRECTIONS) as OriginAxis[]).map((a) => [a, spanAlong(corners, AXIS_DIRECTIONS[a], size)]),
  ) as OriginSizes['axes'];
  return { planes, axes };
}
