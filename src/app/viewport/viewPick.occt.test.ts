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
import type { Display } from '@tweakcad/worker/src/v2/service/types';
import { HOME_PHI, HOME_THETA, homeFraming } from '@tweakcad/viewport/src/cameraFraming';
import type { SelectionItem } from '../selection';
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

const keyOf = (item: SelectionItem | null) => (item && 'key' in item ? item.key : null);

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

describe('a click on the edges of a box', { timeout: 60_000 }, () => {
  // A 31.8 × 9.6 × 15.8 box standing on XZ: x 0…31.8, y 0…9.6, z −15.8…0.
  let display: Display;
  let scene: ModelScene;
  let target: THREE.Vector3;
  let home: THREE.PerspectiveCamera;

  beforeAll(() => {
    const d = new DocBuilder();
    const s = d.sketch('xz', (x) => x.rect(0, 0, 31.8, 15.8));
    d.extrude({ sketch: s.feature, profiles: [s.region([1, 1])], sides: [{ distance: '9.6 mm' }] });
    display = service.evaluate(d.document());
    expect(display.pauses).toEqual([]);
    scene = new ModelScene();
    scene.setDisplay(display, { part: d.partId });
    // Fillet and chamfer pick edges, and faces for their edges.
    scene.setPickFilter(new Set(['edge', 'face']));
    scene.root.updateMatrixWorld(true);
    const framing = homeFraming(scene.bodiesBox(), { fov: 45, aspect: W / H, theta: HOME_THETA, phi: HOME_PHI });
    target = framing.target;
    home = camera(target, framing.radius, HOME_THETA, HOME_PHI);
  });

  /** The upright edge at corner (x, z), picked head-on from outside the box. */
  function cornerEdge(x: number, z: number): number {
    const out = new THREE.Vector3(x - 15.9, 0, z + 7.9).normalize();
    const at = new THREE.Vector3(x, 4.8, z);
    const ray = new THREE.Raycaster(at.clone().addScaledVector(out, 100), out.clone().negate());
    const key = keyOf(scene.pick(ray, 0.01));
    expect(key !== null && display.entities[key]?.kind).toBe('edge');
    return key as number;
  }

  /** What clicks at `offsets` screen pixels across the upright edge at (x, z), at its middle, pick. */
  function across(c: THREE.PerspectiveCamera, x: number, z: number, offsets: readonly number[]): (number | null)[] {
    const a = screen(c, new THREE.Vector3(x, 0, z));
    const b = screen(c, new THREE.Vector3(x, 9.6, z));
    const along = b.clone().sub(a).normalize();
    const normal = new THREE.Vector2(-along.y, along.x);
    const middle = screen(c, new THREE.Vector3(x, 4.8, z));
    return offsets.map((o) => keyOf(clickAt(scene, c, target, middle.clone().addScaledVector(normal, o))));
  }

  it('takes an edge between two faces in view within five pixels either side, and the face beyond', () => {
    // From home the corner at (31.8, 0) is the near one, both its faces in view.
    const edge = cornerEdge(31.8, 0);
    expect(across(home, 31.8, 0, [-4, -2, 0, 2, 4])).toEqual([edge, edge, edge, edge, edge]);
    const beyond = across(home, 31.8, 0, [-8, 8]);
    for (const key of beyond) expect(key !== null && display.entities[key]?.kind).toBe('face');
  });

  it('takes an edge on the outline from inside the outline as from outside it', () => {
    // From home the corners at (0, 0) and (31.8, −15.8) are on the outline: one face in view, one turned away.
    for (const [x, z] of [
      [0, 0],
      [31.8, -15.8],
    ] as const) {
      const edge = cornerEdge(x, z);
      expect(across(home, x, z, [-4, -2, 0, 2, 4])).toEqual([edge, edge, edge, edge, edge]);
    }
  });

  it('does not take an edge hidden behind the box', () => {
    const hidden = cornerEdge(0, -15.8);
    const picked = across(home, 0, -15.8, [-4, -2, 0, 2, 4]);
    expect(picked).not.toContain(hidden);
  });

  it('takes the edge nearest the pointer on screen where two are in reach', () => {
    // Below the top of the near corner the upright edge and the top edges, nearer the eye, all lie within reach:
    // a click a pixel off the upright edge takes it.
    const upright = cornerEdge(31.8, 0);
    const corner = screen(home, new THREE.Vector3(31.8, 9.6, 0));
    const down = screen(home, new THREE.Vector3(31.8, 0, 0))
      .sub(corner)
      .normalize();
    const side = new THREE.Vector2(-down.y, down.x);
    for (const sideways of [-1, 1]) {
      const at = corner.clone().addScaledVector(down, 4).addScaledVector(side, sideways);
      expect(keyOf(clickAt(scene, home, target, at))).toBe(upright);
    }
  });
});

describe('a click on the outline of a box from views around home', { timeout: 60_000 }, () => {
  it('takes each upright outline edge within four pixels either side, at any size or zoom', () => {
    // A 40 × 40 × 20 box on XY: x 0…40, y 0…40, z 0…20. From home its uprights at (0, 20) and (40, 0) are on the outline.
    const d = new DocBuilder();
    const s = d.sketch('xy', (x) => x.rect(0, 0, 40, 40));
    d.extrude({ sketch: s.feature, profiles: [s.region([1, 1])], sides: [{ distance: '20 mm' }] });
    const display = service.evaluate(d.document());
    const scene = new ModelScene();
    scene.setDisplay(display, { part: d.partId });
    scene.setPickFilter(new Set(['edge', 'face']));
    scene.root.updateMatrixWorld(true);
    const framing = homeFraming(scene.bodiesBox(), { fov: 45, aspect: W / H, theta: HOME_THETA, phi: HOME_PHI });
    const missed: string[] = [];
    for (const [w, h] of [
      [1600, 900],
      [1040, 542],
      [800, 1000],
    ] as const)
      for (const turn of [-0.4, 0, 0.4])
        for (const tilt of [-0.4, 0, 0.2])
          for (const zoom of [0.6, 1, 2.5]) {
            const c = new THREE.PerspectiveCamera(45, w / h, 0.1, 10000);
            c.position
              .setFromSpherical(new THREE.Spherical(framing.radius * zoom, HOME_PHI + tilt, HOME_THETA + turn))
              .add(framing.target);
            c.lookAt(framing.target);
            c.updateMatrixWorld();
            const at = (p: THREE.Vector3) => {
              const v = p.clone().project(c);
              return new THREE.Vector2(((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h);
            };
            for (const [x, z] of [
              [0, 20],
              [40, 0],
            ] as const) {
              // Only where one of its faces is in view is the edge on the outline.
              const outline = x === 0 ? c.position.z > 20 || c.position.x < 0 : c.position.x > 40 || c.position.z < 0;
              if (!outline) continue;
              const along = at(new THREE.Vector3(x, 40, z))
                .sub(at(new THREE.Vector3(x, 0, z)))
                .normalize();
              const across = new THREE.Vector2(-along.y, along.x);
              for (const height of [8, 20, 32])
                for (const off of [-4, -2, 0, 2, 4]) {
                  const p = at(new THREE.Vector3(x, height, z)).addScaledVector(across, off);
                  const ray = new THREE.Raycaster();
                  viewRay(ray, c, new THREE.Vector2((p.x / w) * 2 - 1, -(p.y / h) * 2 + 1));
                  const key = keyOf(pickInView(scene, c, ray, h, framing.target));
                  if (key === null || display.entities[key]?.kind !== 'edge')
                    missed.push(
                      `${w}×${h} turn ${turn} tilt ${tilt} zoom ${zoom} (${x}, ${z}) at ${height} off ${off}`,
                    );
                }
            }
          }
    expect(missed).toEqual([]);
  });
});
