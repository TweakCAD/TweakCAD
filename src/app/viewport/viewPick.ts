/**
 * Picking at a point of the view as the view draws it. The ray runs from
 * the camera's near plane to its far plane, since nothing nearer or farther
 * is drawn, and each line or point is held to its tolerance in screen pixels
 * where it lies.
 */
import * as THREE from 'three';
import type { SelectionItem } from '../selection';
import type { ModelScene } from './ModelScene';
import { PICK_PIXELS } from './style';

/** Scene units per screen pixel at `point`, for a view `height` CSS pixels tall. */
export function pixelSizeAt(camera: THREE.PerspectiveCamera, height: number, point: THREE.Vector3): number {
  const distance = camera.position.distanceTo(point);
  return (2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / (height || 1);
}

/**
 * Sets `raycaster` to the camera's ray through `ndc` (normalised device
 * coordinates), held to the depths the camera draws: a hit is taken only
 * between its near and far planes, measured along the view direction.
 */
export function viewRay(raycaster: THREE.Raycaster, camera: THREE.PerspectiveCamera, ndc: THREE.Vector2): void {
  raycaster.setFromCamera(ndc, camera);
  const along = raycaster.ray.direction.dot(camera.getWorldDirection(new THREE.Vector3()));
  raycaster.near = camera.near / along;
  raycaster.far = camera.far / along;
}

/**
 * What `model` shows under `raycaster`'s ray, set by `viewRay`, in a view
 * `height` CSS pixels tall orbiting `target`.
 */
export function pickInView(
  model: ModelScene,
  camera: THREE.PerspectiveCamera,
  raycaster: THREE.Raycaster,
  height: number,
  target: THREE.Vector3,
): SelectionItem | null {
  // The search reaches the farthest shown geometry; each hit is then held to its own on-screen tolerance.
  const sphere = new THREE.Box3().setFromObject(model.root).getBoundingSphere(new THREE.Sphere());
  const far = sphere.isEmpty()
    ? target
    : camera.position
        .clone()
        .add(raycaster.ray.direction.clone().multiplyScalar(camera.position.distanceTo(sphere.center) + sphere.radius));
  const reach = Math.max(pixelSizeAt(camera, height, target), pixelSizeAt(camera, height, far));
  return model.pick(raycaster, reach * PICK_PIXELS, (p) => pixelSizeAt(camera, height, p));
}
