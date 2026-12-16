/**
 * Camera framing for the orbit camera: where to put the orbit target and how
 * far back to sit so a bounding box fills the view. Shared by Fit All and
 * Home, which frame the model the same way and differ only in whether the
 * view angles change.
 */

import * as THREE from 'three';

/** Home view angles (THREE.Spherical: theta = azimuth from +Z, phi = polar from +Y). */
export const HOME_THETA = Math.PI / 4;
export const HOME_PHI = Math.PI / 3;

/** Home distance from the origin when there is nothing to frame. */
export const HOME_EMPTY_RADIUS = 50;

/** Closest the camera sits when fitting a box. */
const MIN_FIT_RADIUS = 5;

/** The share of the view's width and height a fitted box takes at most: a tenth of each is left either side. */
const FIT_FILL = 0.8;

export interface CameraFraming {
  target: THREE.Vector3;
  radius: number;
}

/** The view a framing is for: the camera's vertical field and aspect, and where it will look from. */
export interface FramingView {
  /** Vertical field of view, degrees. */
  fov: number;
  /** Width over height. */
  aspect: number;
  /** The orbit angles the camera will sit at (THREE.Spherical), and its up. */
  theta: number;
  phi: number;
  up?: THREE.Vector3;
}

/**
 * Framing that shows the whole box as `view` sees it, centred on it: each
 * corner, projected through the camera at the orbit distance found, lies
 * within `FIT_FILL` of the view's width and height, so a cube seen across
 * its diagonal and a wide window are both fitted. Null when the box is empty
 * or its extents are non-finite (a degenerate box would otherwise send the
 * camera to NaN).
 */
export function fitFraming(box: THREE.Box3, view: FramingView): CameraFraming | null {
  if (box.isEmpty()) return null;

  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  if (![size.x, size.y, size.z, center.x, center.y, center.z].every(Number.isFinite)) return null;

  // The camera's axes looking from the orbit angles at the centre: z from the centre towards the camera.
  const eye = new THREE.Vector3().setFromSpherical(new THREE.Spherical(1, view.phi, view.theta));
  const look = new THREE.Matrix4().lookAt(eye, new THREE.Vector3(), view.up ?? new THREE.Vector3(0, 1, 0));
  const [right, up, back] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  look.extractBasis(right, up, back);
  const tanV = Math.tan((view.fov * Math.PI) / 360) * FIT_FILL;
  const tanH = tanV * view.aspect;
  let distance = 0;
  for (let i = 0; i < 8; i++) {
    const corner = new THREE.Vector3(
      i & 1 ? box.max.x : box.min.x,
      i & 2 ? box.max.y : box.min.y,
      i & 4 ? box.max.z : box.min.z,
    ).sub(center);
    // A corner a camera at distance d sees within the view: |x| <= (d - z) tan, so d >= z + |x| / tan.
    const z = corner.dot(back);
    distance = Math.max(distance, z + Math.abs(corner.dot(right)) / tanH, z + Math.abs(corner.dot(up)) / tanV);
  }
  return { target: center, radius: Math.max(distance, MIN_FIT_RADIUS) };
}

/** Home framing: fit the box, or the origin at the default distance when there is nothing to fit. */
export function homeFraming(box: THREE.Box3, view: FramingView): CameraFraming {
  return fitFraming(box, view) ?? { target: new THREE.Vector3(0, 0, 0), radius: HOME_EMPTY_RADIUS };
}

/** Blend two framings at `t` in [0, 1], writing into `out`. */
export function lerpFraming(from: CameraFraming, to: CameraFraming, t: number, out: CameraFraming): CameraFraming {
  out.target.lerpVectors(from.target, to.target, t);
  out.radius = from.radius + (to.radius - from.radius) * t;
  return out;
}
