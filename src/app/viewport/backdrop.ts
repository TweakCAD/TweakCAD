/**
 * The view's background, drawn as the scene's background texture: it fills
 * the view, stretched to its shape, and is part of every frame (screenshots
 * and thumbnails included). Colours blend in sRGB, as CSS gradients do.
 */
import * as THREE from 'three';
import type { Backdrop, BackdropStop } from '../theme/scene';

/** Texture size; the view stretches it, and filtering smooths it. */
const FLAT_SIZE = { width: 1, height: 1 };
const LINEAR_SIZE = { width: 2, height: 256 };
const RADIAL_SIZE = { width: 256, height: 256 };

const channel = (color: number, shift: number) => (color >> shift) & 0xff;

/** The colour at `t` (0 to 1) along `stops`, as [r, g, b] bytes. */
export function colorAt(stops: readonly BackdropStop[], t: number): [number, number, number] {
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (!first || !last) return [0, 0, 0];
  let lo = first;
  let hi = last;
  if (t <= first.at) hi = first;
  else if (t >= last.at) lo = last;
  else
    for (let i = 1; i < stops.length; i++) {
      const s = stops[i] as BackdropStop;
      if (t <= s.at) {
        lo = stops[i - 1] as BackdropStop;
        hi = s;
        break;
      }
    }
  const span = hi.at - lo.at;
  const f = span > 0 ? (t - lo.at) / span : 0;
  const mix = (shift: number) =>
    Math.round(channel(lo.color, shift) + (channel(hi.color, shift) - channel(lo.color, shift)) * f);
  return [mix(16), mix(8), mix(0)];
}

/** The backdrop's RGBA pixels, `width` × `height`, the first row at the bottom of the view (as a texture's is). */
export function backdropPixels(b: Backdrop, width: number, height: number): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row++) {
    // From the top of the view, 0 to 1, at the texel's centre.
    const y = 1 - (row + 0.5) / height;
    for (let col = 0; col < width; col++) {
      const x = (col + 0.5) / width;
      const [r, g, bl] =
        b.kind === 'flat'
          ? colorAt([{ at: 0, color: b.color }], 0)
          : colorAt(b.stops, b.kind === 'linear' ? y : Math.hypot((x - b.cx) / b.rx, (y - b.cy) / b.ry));
      const i = (row * width + col) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = bl;
      data[i + 3] = 255;
    }
  }
  return data;
}

/** The backdrop as a texture for `Scene.background`. */
export function backdropTexture(b: Backdrop): THREE.DataTexture {
  const { width, height } = b.kind === 'flat' ? FLAT_SIZE : b.kind === 'linear' ? LINEAR_SIZE : RADIAL_SIZE;
  const texture = new THREE.DataTexture(backdropPixels(b, width, height), width, height);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}
