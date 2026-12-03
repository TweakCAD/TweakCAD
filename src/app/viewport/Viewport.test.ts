import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { SCENE_PALETTES } from '../theme/scene';
import { gridStep, groundGrid, pictureFov, viewAlong } from './Viewport';

describe('viewAlong', () => {
  it('puts the camera on the side the normal points to', () => {
    for (const n of [
      [0, 0, 1],
      [1, 0, 0],
      [0, 0, -1],
      [0.6, 0, 0.8],
      [0, 0.6, 0.8],
    ] as [number, number, number][]) {
      const { theta, phi } = viewAlong(n);
      const camera = new THREE.Vector3().setFromSpherical(new THREE.Spherical(1, phi, theta));
      expect(camera.x).toBeCloseTo(n[0], 6);
      expect(camera.y).toBeCloseTo(n[1], 6);
      expect(camera.z).toBeCloseTo(n[2], 6);
    }
  });

  it('keeps off the poles for a plane facing up or down', () => {
    expect(viewAlong([0, 1, 0]).phi).toBeCloseTo(0.001, 6);
    expect(viewAlong([0, -1, 0]).phi).toBeCloseTo(Math.PI - 0.001, 6);
    expect(viewAlong([0, -1, 0]).theta).toBe(0);
  });
});

/** The x of each line across the grid's z direction, from a segments object's positions. */
function lineXs(segments: THREE.LineSegments): number[] {
  const p = segments.geometry.getAttribute('position');
  const xs = new Set<number>();
  for (let i = 0; i < p.count; i += 2) if (p.getX(i) === p.getX(i + 1)) xs.add(p.getX(i));
  return [...xs].sort((a, b) => a - b);
}

describe('the ground grid', () => {
  const palette = SCENE_PALETTES.light.grid;

  it('draws first and writes no depth, so bodies below the ground hide it', () => {
    const grid = groundGrid(200, palette);
    expect(grid.children.length).toBe(2);
    for (const child of grid.children) {
      expect(child.renderOrder).toBeLessThan(0);
      expect(((child as THREE.LineSegments).material as THREE.Material).depthWrite).toBe(false);
    }
  });

  it('spaces its lines 10 mm apart across its size, the lines through the origin apart', () => {
    const [lines] = groundGrid(200, palette).children as THREE.LineSegments[];
    const xs = lineXs(lines as THREE.LineSegments);
    expect(xs.length).toBe(20);
    expect(xs[0]).toBe(-100);
    expect(xs[xs.length - 1]).toBe(100);
    expect(xs).not.toContain(0);
  });

  it('draws its two lines through the origin in the neutral centre colour, as far as it reaches', () => {
    const [, center] = groundGrid(500, palette).children as THREE.LineSegments[];
    const ends = Array.from((center as THREE.LineSegments).geometry.getAttribute('position').array);
    expect(ends).toEqual([-250, 0, 0, 250, 0, 0, 0, 0, -250, 0, 0, 250]);
    expect(((center as THREE.LineSegments).material as THREE.LineBasicMaterial).color.getHex()).toBe(palette.center);
  });

  it('coarsens its spacing tenfold while more than 200 lines would cross it', () => {
    expect(gridStep(200)).toBe(10);
    expect(gridStep(2000)).toBe(10);
    expect(gridStep(2010)).toBe(100);
  });

  it('closes its edge where the size is not a whole number of steps', () => {
    const xs = lineXs(groundGrid(250, palette).children[0] as THREE.LineSegments);
    expect(xs[0]).toBe(-125);
    expect(xs).toContain(-120);
    expect(xs[xs.length - 1]).toBe(125);
  });

  it('draws see-through lines where the palette asks', () => {
    const navy = groundGrid(200, SCENE_PALETTES.navy.grid);
    const m = (navy.children[0] as THREE.LineSegments).material as THREE.LineBasicMaterial;
    expect(m.transparent).toBe(true);
    expect(m.opacity).toBe(SCENE_PALETTES.navy.grid.lineOpacity);
  });
});

describe('a picture of the view', () => {
  it('widens the field where the picture is narrower than the view, so nothing on screen is lost', () => {
    expect(pictureFov(45, 4 / 3, 4 / 3)).toBeCloseTo(45, 9);
    expect(pictureFov(45, 1, 4 / 3)).toBeCloseTo(45, 9);
    const wide = pictureFov(45, 16 / 9, 4 / 3);
    const half = (deg: number) => Math.tan(THREE.MathUtils.degToRad(deg) / 2);
    // The picture's half-width at its new field equals the view's.
    expect(half(wide) * (4 / 3)).toBeCloseTo(half(45) * (16 / 9), 9);
  });
});
