import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { homeFraming } from '@tweakcad/viewport/src/cameraFraming';
import {
  MIN_RADIUS,
  MOUSE_PRESETS,
  dragAction,
  dragZoom,
  onPlane,
  wheelZoom,
  zoomCentre,
  zoomRadius,
} from './navigation';

const press = (button: number, keys: { shift?: boolean; ctrl?: boolean } = {}) => ({
  button,
  shift: keys.shift ?? false,
  ctrl: keys.ctrl ?? false,
});

describe('mouse presets', () => {
  it("TweakCAD's own: middle drag pans, every other button orbits", () => {
    expect(dragAction('tweakcad', press(0))).toBe('orbit');
    expect(dragAction('tweakcad', press(2))).toBe('orbit');
    expect(dragAction('tweakcad', press(3))).toBe('orbit');
    expect(dragAction('tweakcad', press(4))).toBe('orbit');
    expect(dragAction('tweakcad', press(1))).toBe('pan');
  });

  it("TweakCAD's own: Shift + left or right drag pans, for a mouse or trackpad without a middle button", () => {
    expect(dragAction('tweakcad', press(0, { shift: true }))).toBe('pan');
    expect(dragAction('tweakcad', press(2, { shift: true }))).toBe('pan');
    expect(dragAction('tweakcad', press(1, { shift: true }))).toBe('pan');
    expect(MOUSE_PRESETS.find((p) => p.id === 'tweakcad')?.pan).toBe('Middle drag, or Shift + left or right drag');
  });

  it('Fusion: middle pans, Shift + middle orbits, left only picks', () => {
    expect(dragAction('fusion', press(1))).toBe('pan');
    expect(dragAction('fusion', press(1, { shift: true }))).toBe('orbit');
    expect(dragAction('fusion', press(0))).toBeNull();
    expect(dragAction('fusion', press(2))).toBeNull();
  });

  it('SolidWorks: middle orbits, Ctrl + middle pans, Shift + middle zooms', () => {
    expect(dragAction('solidworks', press(1))).toBe('orbit');
    expect(dragAction('solidworks', press(1, { ctrl: true }))).toBe('pan');
    expect(dragAction('solidworks', press(1, { shift: true }))).toBe('zoom');
    expect(dragAction('solidworks', press(0))).toBeNull();
  });

  it('Onshape: right orbits, middle or Ctrl + right pans', () => {
    expect(dragAction('onshape', press(2))).toBe('orbit');
    expect(dragAction('onshape', press(2, { ctrl: true }))).toBe('pan');
    expect(dragAction('onshape', press(1))).toBe('pan');
    expect(dragAction('onshape', press(0))).toBeNull();
  });

  it('are each listed once for the settings', () => {
    expect(MOUSE_PRESETS.map((p) => p.id)).toEqual(['tweakcad', 'fusion', 'solidworks', 'onshape']);
  });
});

describe('zoom', () => {
  it('steps in from wherever the camera is, and stops zooming out at the limit', () => {
    // Framed from beyond the limit: zooming in steps closer, not to the limit.
    expect(zoomRadius(3000, 2400, 1000)).toBe(2400);
    // Beyond the limit, zooming out stays put.
    expect(zoomRadius(3000, 3750, 1000)).toBe(3000);
    expect(zoomRadius(900, 1125, 1000)).toBe(1000);
    expect(zoomRadius(500, 625, 1000)).toBe(625);
    expect(zoomRadius(1.1, 0.5, 1000)).toBe(MIN_RADIUS);
  });

  it('zooms in rolling the wheel forward, out when inverted', () => {
    expect(wheelZoom(-100, 0, false)).toBeLessThan(1);
    expect(wheelZoom(100, 0, false)).toBeGreaterThan(1);
    expect(wheelZoom(-100, 0, true)).toBeGreaterThan(1);
  });

  it('zooms by how far the wheel turned: a notch is 15 %, several notches at once that many, a touchpad nudge a little', () => {
    // One notch: 100 pixels, or 3 lines in a browser that counts lines.
    expect(wheelZoom(-100, 0, false)).toBeCloseTo(0.85, 6);
    expect(wheelZoom(-3, 1, false)).toBeCloseTo(0.85, 2);
    expect(wheelZoom(100, 0, false)).toBeCloseTo(1 / 0.85, 6);
    // Five notches in one event, as a fast spin sends: five steps, not one.
    expect(wheelZoom(-500, 0, false)).toBeCloseTo(0.85 ** 5, 6);
    // A touchpad's few pixels move it a little, not a whole step.
    expect(wheelZoom(-4, 0, false)).toBeGreaterThan(0.99);
  });

  it('zooms in dragging up, out dragging down, the other way inverted', () => {
    expect(dragZoom(-20, false)).toBeLessThan(1);
    expect(dragZoom(20, false)).toBeGreaterThan(1);
    expect(dragZoom(20, true)).toBeLessThan(1);
    expect(dragZoom(0, false)).toBe(1);
  });
});

describe('zoom toward the pointer', () => {
  /** The view's camera as the viewport places it: `radius` from `target` along the spherical angles. */
  const view = (target: THREE.Vector3, radius: number) => {
    const camera = new THREE.PerspectiveCamera(45, 1.6, 0.1, 10000);
    camera.position.setFromSpherical(new THREE.Spherical(radius, 1.1, 0.7)).add(target);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    return camera;
  };

  it('keeps the point under the pointer where it is on screen, zooming in and out', () => {
    for (const factor of [wheelZoom(-1, false), wheelZoom(1, false)]) {
      const target = new THREE.Vector3(5, -2, 3);
      const radius = 120;
      const before = view(target, radius);
      // The point under the pointer: where the pointer's ray meets the plane through the centre facing the camera.
      const pointer = new THREE.Vector2(0.62, -0.41);
      const ray = new THREE.Raycaster();
      ray.setFromCamera(pointer, before);
      const facing = new THREE.Vector3();
      before.getWorldDirection(facing);
      const point = new THREE.Vector3();
      expect(
        ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(facing, target), point),
      ).not.toBeNull();

      const after = view(zoomCentre(target, point, radius, radius * factor), radius * factor);
      const onScreen = point.clone().project(after);
      expect(onScreen.x).toBeCloseTo(pointer.x, 9);
      expect(onScreen.y).toBeCloseTo(pointer.y, 9);
    }
  });

  it('leaves the centre where it is when the zoom is at its limit', () => {
    const target = new THREE.Vector3(1, 2, 3);
    expect(zoomCentre(target, new THREE.Vector3(9, 9, 9), 50, 50).toArray()).toEqual([1, 2, 3]);
  });
});

describe('looking at a sketch plane', () => {
  it('centres the view on the plane, so zooming in on a plane high above the model nears it and never passes it', () => {
    // A model 80 mm tall about the y axis, and a sketch plane 115 mm up facing +y.
    const box = new THREE.Box3(new THREE.Vector3(-30, 0, -30), new THREE.Vector3(30, 80, 30));
    const framing = onPlane(homeFraming(box, { fov: 45, aspect: 1.5, theta: 0, phi: 0.001 }), [0, 115, 0], [0, 1, 0]);
    expect(framing.target.toArray()).toEqual([0, 115, 0]);
    // Zoom In clicks shrink the distance to the centre; the camera stays above the plane, looking at it.
    let radius = framing.radius;
    for (let i = 0; i < 30; i++) {
      radius = Math.max(MIN_RADIUS, radius * 0.8);
      const camera = framing.target.clone().add(new THREE.Vector3(0, radius, 0));
      expect(camera.y).toBeGreaterThan(115);
    }
  });

  it('moves the centre only along the normal, keeping where it is across the plane', () => {
    const framing = onPlane({ target: new THREE.Vector3(3, 4, 5), radius: 50 }, [0, 0, 10], [0, 0, 1]);
    expect(framing.target.toArray()).toEqual([3, 4, 10]);
    expect(framing.radius).toBe(50);
  });
});
