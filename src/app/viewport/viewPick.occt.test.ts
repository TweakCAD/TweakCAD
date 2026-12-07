/**
 * Picks made as a click in the view makes them: the camera's ray through a
 * screen point, held to what the camera draws, picked in the scene of a
 * real display with each line held to its screen tolerance.
 */
import { existsSync, realpathSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { make_gcs_wrapper } from '@salusoft89/planegcs';
import { OcctKernel } from 'occt-wasm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DocBuilder } from '@tweakcad/worker/src/v2/docBuilder';
import { EvaluationService } from '@tweakcad/worker/src/v2/service/service';
import { ModelScene, type PickKind } from './ModelScene';
import { pickInView, viewRay } from './viewPick';

let k: OcctKernel;
let service: EvaluationService;

beforeAll(async () => {
  k = await OcctKernel.init();
  const here = dirname(fileURLToPath(import.meta.url));
  const wasm = [3, 4, 5]
    .map((up) =>
      resolvePath(here, '../'.repeat(up), 'node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm'),
    )
    .find((p) => existsSync(p));
  if (!wasm) throw new Error('planegcs.wasm not found');
  service = new EvaluationService(k, await make_gcs_wrapper(realpathSync(wasm)));
}, 60_000);

afterAll(() => {
  service.release();
  k.releaseAll();
});

/** The view's size in CSS pixels. */
const W = 1200;
const H = 800;

/** A camera of the view orbiting `target` at `radius`, at the orbit angles (THREE.Spherical's). */
function camera(target: THREE.Vector3, radius: number, theta: number, phi: number): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(45, W / H, 0.1, 10000);
  c.position.setFromSpherical(new THREE.Spherical(radius, phi, theta)).add(target);
  c.lookAt(target);
  c.updateMatrixWorld();
  return c;
}

/** Where a scene point shows, in CSS pixels. */
function screen(c: THREE.PerspectiveCamera, p: THREE.Vector3): THREE.Vector2 {
  const v = p.clone().project(c);
  return new THREE.Vector2(((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H);
}

/** What a click at a screen point picks, as the view's click does. */
function clickAt(scene: ModelScene, c: THREE.PerspectiveCamera, target: THREE.Vector3, at: THREE.Vector2) {
  const ray = new THREE.Raycaster();
  viewRay(ray, c, new THREE.Vector2((at.x / W) * 2 - 1, -(at.y / H) * 2 + 1));
  scene.root.updateMatrixWorld(true);
  return pickInView(scene, c, ray, H, target);
}

describe('a click on the standard planes', { timeout: 60_000 }, () => {
  const SKETCH_PLANE_PICKS = new Set<PickKind>(['standard', 'construction', 'face']);

  it('takes the plane drawn under the pointer, not one in front of the near plane that is not drawn', () => {
    // A part with only a sketch: the planes are 60 mm across. Looking straight down, zoomed in so the camera sits
    // below the top of the upright XY plane and nearly in it, XY shows as a band from the middle of the view;
    // past the band its nearest part lies closer than the camera's near plane and is not drawn.
    const d = new DocBuilder();
    d.sketch('xz', (x) => x.circle(10, -2, 3));
    const doc = d.document();
    const display = service.evaluate(doc);
    const scene = new ModelScene();
    scene.setDisplay(display, { part: d.partId });
    scene.setOriginShown(new Set(['xy', 'xz', 'yz']));
    scene.setPickFilter(SKETCH_PLANE_PICKS);
    const target = new THREE.Vector3(8, 0, 0);
    const top = camera(target, 20, 0, 0.0003);
    expect(top.position.y).toBeLessThan(30);
    const middle = screen(top, target);
    // The band runs from the middle towards where XY's points above the ground show.
    const band = screen(top, new THREE.Vector3(8, 5, 0))
      .sub(middle)
      .normalize();
    expect(clickAt(scene, top, target, middle.clone().addScaledVector(band, 10))).toEqual({ standard: 'xy' });
    expect(clickAt(scene, top, target, middle.clone().addScaledVector(band, 250))).toEqual({ standard: 'xz' });
  });
});
