import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { fitFraming, homeFraming, lerpFraming, HOME_EMPTY_RADIUS, HOME_PHI, HOME_THETA } from './cameraFraming.ts';

const FOV = 45;

function box(min: [number, number, number], max: [number, number, number]): THREE.Box3 {
  return new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max));
}

/** The home view in a window 1.5 times as wide as it is tall. */
const HOME = { fov: FOV, aspect: 1.5, theta: HOME_THETA, phi: HOME_PHI };

/** The box's corners as a camera framed by `f` from `view` puts them, in normalized device coordinates. */
function seen(b: THREE.Box3, f: { target: THREE.Vector3; radius: number }, view: typeof HOME): THREE.Vector3[] {
  const camera = new THREE.PerspectiveCamera(view.fov, view.aspect, 0.1, 10000);
  camera.position.setFromSpherical(new THREE.Spherical(f.radius, view.phi, view.theta)).add(f.target);
  camera.lookAt(f.target);
  camera.updateMatrixWorld();
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < 8; i++)
    out.push(
      new THREE.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).project(
        camera,
      ),
    );
  return out;
}

describe('fitFraming', () => {
  it('fits a 40 mm cube seen across its diagonal inside the view, a tenth of it left either side', () => {
    const cube = box([-20, 0, -20], [20, 40, 20]);
    const f = fitFraming(cube, HOME)!;
    expect(f.target.toArray()).toEqual([0, 20, 0]);
    const ndc = seen(cube, f, HOME);
    const reach = Math.max(...ndc.map((p) => Math.abs(p.x)), ...ndc.map((p) => Math.abs(p.y)));
    expect(reach).toBeLessThanOrEqual(0.8 + 1e-9);
    // Snug: the farthest corner reaches the margin on one side or the other.
    expect(reach).toBeGreaterThan(0.79);
  });

  it('fits a tall thin model in a wide window by its height, and a wide one by its width', () => {
    const front = { ...HOME, theta: 0, phi: Math.PI / 2 };
    const tall = box([-5, 0, -5], [5, 180, 5]);
    const t = seen(tall, fitFraming(tall, front)!, front);
    expect(Math.max(...t.map((p) => Math.abs(p.y)))).toBeCloseTo(0.8, 6);
    expect(Math.max(...t.map((p) => Math.abs(p.x)))).toBeLessThan(0.8);
    const wide = box([-150, 0, -5], [150, 10, 5]);
    const w = seen(wide, fitFraming(wide, front)!, front);
    expect(Math.max(...w.map((p) => Math.abs(p.x)))).toBeCloseTo(0.8, 6);
    expect(Math.max(...w.map((p) => Math.abs(p.y)))).toBeLessThan(0.8);
  });

  it('never sits closer than the minimum distance', () => {
    expect(fitFraming(box([0, 0, 0], [0.1, 0.1, 0.1]), HOME)!.radius).toBe(5);
  });

  it('returns null for an empty or non-finite box', () => {
    expect(fitFraming(new THREE.Box3(), HOME)).toBeNull();
    expect(fitFraming(box([0, 0, 0], [NaN, 1, 1]), HOME)).toBeNull();
  });
});

describe('homeFraming', () => {
  it('frames the bodies exactly like Fit All', () => {
    const b = box([-50, 0, -50], [150, 80, 50]);
    const home = homeFraming(b, HOME);
    const fit = fitFraming(b, HOME)!;
    expect(home.target.toArray()).toEqual(fit.target.toArray());
    expect(home.radius).toBe(fit.radius);
  });

  it('falls back to the origin at the default distance with no bodies', () => {
    const home = homeFraming(new THREE.Box3(), HOME);
    expect(home.target.toArray()).toEqual([0, 0, 0]);
    expect(home.radius).toBe(HOME_EMPTY_RADIUS);
  });
});

describe('lerpFraming', () => {
  const from = { target: new THREE.Vector3(0, 0, 0), radius: 50 };
  const to = { target: new THREE.Vector3(20, 4, -10), radius: 200 };

  it('starts at the current framing and ends at the destination', () => {
    const out = { target: new THREE.Vector3(), radius: 0 };
    lerpFraming(from, to, 0, out);
    expect(out.target.toArray()).toEqual([0, 0, 0]);
    expect(out.radius).toBe(50);
    lerpFraming(from, to, 1, out);
    expect(out.target.toArray()).toEqual([20, 4, -10]);
    expect(out.radius).toBe(200);
  });

  it('blends target and radius together mid-way', () => {
    const out = lerpFraming(from, to, 0.5, { target: new THREE.Vector3(), radius: 0 });
    expect(out.target.toArray()).toEqual([10, 2, -5]);
    expect(out.radius).toBe(125);
  });
});
