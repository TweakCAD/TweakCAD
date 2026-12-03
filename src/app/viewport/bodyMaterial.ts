/**
 * The materials bodies are drawn with, by shading:
 *
 * - `metal`: a matcap. Every face takes its tone from a picture of a lit
 *   ball, looked up by the face's direction to the viewer, and the body
 *   colour multiplies it. The picture is computed here: near white while a
 *   surface faces the viewer, a steady fall towards the outline, a darker
 *   band just inside it, and surfaces turned up lighter than those turned
 *   down. `falloff` (0 to 1) sets how far it darkens. A second picture, a
 *   small highlight, is added on dark bodies so black does not go flat.
 *   Scene lights play no part.
 * - `simple`: Phong shading under the scene's lights.
 *
 * A selected body glows: its colour mixed halfway to white is added at
 * `HIGHLIGHT_GLOW`, through `emissive` for Phong and in the matcap's shader.
 */
import * as THREE from 'three';
import type { Shading } from '../../storage/appSettings';
import { HIGHLIGHT_GLOW } from './style';

const MATCAP_SIZE = 512;

/** Relative luminance of a colour (its linear components), 0 to 1. */
export function luminance(color: THREE.Color): number {
  return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
}

const softplus = (x: number, k = 0.05) => k * Math.log1p(Math.exp(x / k));

/**
 * One matcap picture's grey level for a surface whose normal, seen from the
 * viewer, points to (`x`, `y`) on the unit disc (`y` up), 0 to 1.
 */
export function matcapLevel(part: 'diffuse' | 'highlight', x: number, y: number, falloff: number): number {
  const r = Math.min(1, Math.hypot(x, y));
  let v: number;
  if (part === 'diffuse') {
    v = (251 - (110 + 110 * falloff) * softplus(r - 0.17)) / 255 + (0.06 + 0.1 * falloff) * y;
    v -= 0.11 * falloff * Math.exp(-Math.pow((r - 0.965) / 0.03, 2));
  } else {
    const nz = Math.sqrt(Math.max(0, 1 - r * r));
    v = 0.9 * Math.pow(nz, 18) + 0.1 * Math.max(0, y) * nz;
  }
  return Math.max(0, Math.min(1, v));
}

function matcapTexture(part: 'diffuse' | 'highlight', falloff: number): THREE.DataTexture {
  const size = MATCAP_SIZE;
  const data = new Uint8Array(size * size * 4);
  for (let row = 0; row < size; row++) {
    // A texture's first row is its bottom, where the matcap's y is -1.
    const y = (row / (size - 1)) * 2 - 1;
    for (let col = 0; col < size; col++) {
      const x = (col / (size - 1)) * 2 - 1;
      const c = Math.round(matcapLevel(part, x, y, falloff) * 255);
      const i = (row * size + col) * 4;
      data[i] = data[i + 1] = data[i + 2] = c;
      data[i + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** The diffuse pictures last asked for, by falloff; older ones are let go (a slider asks for many). */
const diffuseCache = new Map<number, THREE.DataTexture>();
const DIFFUSE_KEPT = 2;
let highlightTexture: THREE.DataTexture | null = null;

/** The diffuse matcap for a falloff (0 to 1, to two places). */
export function diffuseMatcap(falloff: number): THREE.DataTexture {
  const key = Math.round(Math.max(0, Math.min(1, falloff)) * 100) / 100;
  let texture = diffuseCache.get(key);
  if (texture) {
    diffuseCache.delete(key);
  } else {
    texture = matcapTexture('diffuse', key);
    while (diffuseCache.size >= DIFFUSE_KEPT) {
      const [oldest, old] = diffuseCache.entries().next().value as [number, THREE.DataTexture];
      diffuseCache.delete(oldest);
      old.dispose();
    }
  }
  diffuseCache.set(key, texture);
  return texture;
}

function highlightMatcap(): THREE.DataTexture {
  highlightTexture ??= matcapTexture('highlight', 0);
  return highlightTexture;
}

const MATCAP_UNIFORMS = 'uniform sampler2D matcap;';
const MATCAP_OUTPUT = 'vec3 outgoingLight = diffuseColor.rgb * matcapColor.rgb;';

/** A body under metal shading: a matcap with the dark-body highlight and the selection glow added in its shader. */
export class MetalMaterial extends THREE.MeshMatcapMaterial {
  readonly isMetalMaterial = true;
  private readonly extra = {
    highlightMatcap: { value: highlightMatcap() },
    highlightStrength: { value: 0 },
    glow: { value: new THREE.Color(0x000000) },
  };

  constructor(falloff: number) {
    super({ matcap: diffuseMatcap(falloff) });
    this.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.extra);
      shader.fragmentShader = patchMatcapShader(shader.fragmentShader);
    };
  }

  /** The highlight on a dark body, from 0 on bodies of middle grey and lighter. */
  get highlightStrength(): number {
    return this.extra.highlightStrength.value;
  }

  /** The colour the glow adds, black when the body does not glow. */
  get glow(): THREE.Color {
    return this.extra.glow.value;
  }

  setFalloff(falloff: number): void {
    this.matcap = diffuseMatcap(falloff);
  }

  paint(color: THREE.Color, glow: boolean): void {
    this.color.copy(color);
    this.extra.highlightStrength.value = 0.35 * Math.max(0, 1 - 2 * luminance(color));
    if (glow) this.extra.glow.value.copy(color).lerp(WHITE, 0.5).multiplyScalar(HIGHLIGHT_GLOW);
    else this.extra.glow.value.setRGB(0, 0, 0);
  }
}

/** The matcap fragment shader with the highlight and glow added; throws if three's shader no longer has the lines it extends. */
export function patchMatcapShader(source: string): string {
  if (!source.includes(MATCAP_UNIFORMS) || !source.includes(MATCAP_OUTPUT))
    throw new Error('the matcap shader changed: the metal shading cannot extend it');
  return source
    .replace(
      MATCAP_UNIFORMS,
      `${MATCAP_UNIFORMS}\nuniform sampler2D highlightMatcap;\nuniform float highlightStrength;\nuniform vec3 glow;`,
    )
    .replace(
      MATCAP_OUTPUT,
      'vec3 outgoingLight = diffuseColor.rgb * matcapColor.rgb + highlightStrength * texture2D( highlightMatcap, uv ).rgb + glow;',
    );
}

const WHITE = new THREE.Color(0xffffff);

export type BodyMaterial = THREE.MeshPhongMaterial | MetalMaterial;

export function isMetal(m: THREE.Material): m is MetalMaterial {
  return (m as Partial<MetalMaterial>).isMetalMaterial === true;
}

/** A body material for a shading; `paint` gives it its colour. */
export function bodyMaterial(shading: Shading, falloff: number): BodyMaterial {
  return shading === 'metal'
    ? new MetalMaterial(falloff)
    : new THREE.MeshPhongMaterial({ specular: 0x222222, shininess: 30, flatShading: false });
}

/** Sets a body material's colour, and its glow while the body's feature is selected. */
export function paint(m: BodyMaterial, color: THREE.Color, glow: boolean): void {
  if (isMetal(m)) return m.paint(color, glow);
  m.color.copy(color);
  if (glow) {
    m.emissive.copy(color).lerp(WHITE, 0.5);
    m.emissiveIntensity = HIGHLIGHT_GLOW;
  } else {
    m.emissive.setHex(0x000000);
    m.emissiveIntensity = 0;
  }
}
