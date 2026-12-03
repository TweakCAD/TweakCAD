import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Backdrop } from '../theme/scene';
import { backdropPixels, backdropTexture, colorAt } from './backdrop';

const pixel = (data: Uint8Array, width: number, col: number, row: number) => {
  const i = (row * width + col) * 4;
  return [data[i], data[i + 1], data[i + 2], data[i + 3]];
};

describe('the view backdrop', () => {
  const stops = [
    { at: 0, color: 0x000000 },
    { at: 0.5, color: 0x804020 },
    { at: 1, color: 0xffffff },
  ];

  it('blends between the stops around a point, holding the end colours beyond them', () => {
    expect(colorAt(stops, -1)).toEqual([0, 0, 0]);
    expect(colorAt(stops, 0.25)).toEqual([64, 32, 16]);
    expect(colorAt(stops, 0.5)).toEqual([128, 64, 32]);
    expect(colorAt(stops, 2)).toEqual([255, 255, 255]);
  });

  it('runs a linear backdrop from its first stop at the top to its last at the bottom', () => {
    const b: Backdrop = { kind: 'linear', stops };
    const data = backdropPixels(b, 2, 64);
    // A texture's first row is the bottom of the view.
    expect(pixel(data, 2, 0, 63)[0]).toBeLessThan(5);
    expect(pixel(data, 2, 0, 0)[0]).toBeGreaterThan(250);
    expect(pixel(data, 2, 1, 10)).toEqual(pixel(data, 2, 0, 10));
    expect(pixel(data, 2, 0, 10)[3]).toBe(255);
  });

  it('centres a radial backdrop where it says, from the top left', () => {
    const b: Backdrop = { kind: 'radial', cx: 0.5, cy: 0.25, rx: 0.5, ry: 0.5, stops };
    const data = backdropPixels(b, 64, 64);
    // Column 32 and the row a quarter down from the top: the centre.
    const centre = pixel(data, 64, 32, 64 - 16 - 1)[0] as number;
    const below = pixel(data, 64, 32, 4)[0] as number;
    expect(centre).toBeLessThan(10);
    expect(below).toBeGreaterThan(centre);
  });

  it('fills a flat backdrop with its one colour', () => {
    const data = backdropPixels({ kind: 'flat', color: 0xf0f0f0 }, 3, 3);
    for (let i = 0; i < 9; i++) expect(Array.from(data.slice(i * 4, i * 4 + 4))).toEqual([240, 240, 240, 255]);
    const t = backdropTexture({ kind: 'flat', color: 0xf0f0f0 });
    expect([t.image.width, t.image.height]).toEqual([1, 1]);
    t.dispose();
  });

  it('makes an sRGB texture', () => {
    const t = backdropTexture({ kind: 'linear', stops });
    expect(t.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(t.image.height).toBe(256);
    t.dispose();
  });
});
