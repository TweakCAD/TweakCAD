import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  MetalMaterial,
  bodyMaterial,
  diffuseMatcap,
  isMetal,
  matcapLevel,
  paint,
  patchMatcapShader,
} from './bodyMaterial';
import { HIGHLIGHT_GLOW } from './style';

describe('the metal matcap', () => {
  it('is near white facing the viewer and falls towards the outline', () => {
    const centre = matcapLevel('diffuse', 0, 0, 0.4);
    const side = matcapLevel('diffuse', 0.7, 0, 0.4);
    const rim = matcapLevel('diffuse', 0.99, 0, 0.4);
    expect(centre).toBeGreaterThan(0.95);
    expect(side).toBeLessThan(centre);
    expect(rim).toBeLessThan(side);
  });

  it('is lighter on surfaces turned up than on surfaces turned down', () => {
    expect(matcapLevel('diffuse', 0, 0.6, 0.4)).toBeGreaterThan(matcapLevel('diffuse', 0, -0.6, 0.4));
  });

  it('darkens turned faces further the stronger the falloff', () => {
    expect(matcapLevel('diffuse', 0.8, 0, 1)).toBeLessThan(matcapLevel('diffuse', 0.8, 0, 0.4));
    expect(matcapLevel('diffuse', 0.8, 0, 0.4)).toBeLessThan(matcapLevel('diffuse', 0.8, 0, 0));
  });

  it('keeps its highlight to surfaces facing the viewer', () => {
    expect(matcapLevel('highlight', 0, 0, 0)).toBeGreaterThan(0.8);
    expect(matcapLevel('highlight', 0.6, 0, 0)).toBeLessThan(0.05);
  });

  it('keeps the two latest falloffs and lets older pictures go', () => {
    const a = diffuseMatcap(0.11);
    let disposed = false;
    a.addEventListener('dispose', () => {
      disposed = true;
    });
    expect(diffuseMatcap(0.11)).toBe(a);
    diffuseMatcap(0.12);
    expect(disposed).toBe(false);
    diffuseMatcap(0.13);
    expect(disposed).toBe(true);
  });

  it('extends three.js matcap shader with the highlight and the glow', () => {
    const patched = patchMatcapShader(THREE.ShaderLib.matcap.fragmentShader);
    expect(patched).toContain('uniform sampler2D highlightMatcap;');
    expect(patched).toContain('highlightStrength * texture2D( highlightMatcap, uv ).rgb + glow');
    expect(() => patchMatcapShader('void main() {}')).toThrow(/matcap shader changed/);
  });
});

describe('painting a body', () => {
  it('gives dark metal bodies a highlight and light ones none', () => {
    const m = new MetalMaterial(0.4);
    paint(m, new THREE.Color(0x212121), false);
    expect(m.highlightStrength).toBeGreaterThan(0.3);
    paint(m, new THREE.Color(0xeceef1), false);
    expect(m.highlightStrength).toBe(0);
    m.dispose();
  });

  it('adds the selection glow, its colour halfway to white, under either shading', () => {
    const color = new THREE.Color(0x6699cc);
    const expected = color.clone().lerp(new THREE.Color(0xffffff), 0.5).multiplyScalar(HIGHLIGHT_GLOW);
    const metal = bodyMaterial('metal', 0.4);
    paint(metal, color, true);
    expect(isMetal(metal) && metal.glow.equals(expected)).toBe(true);
    paint(metal, color, false);
    expect(isMetal(metal) && metal.glow.getHex()).toBe(0);

    const simple = bodyMaterial('simple', 0.4) as THREE.MeshPhongMaterial;
    paint(simple, color, true);
    expect(simple.color.equals(color)).toBe(true);
    expect(simple.emissiveIntensity).toBe(HIGHLIGHT_GLOW);
    paint(simple, color, false);
    expect(simple.emissiveIntensity).toBe(0);
    metal.dispose();
    simple.dispose();
  });

  it('uses Phong for simple shading and a matcap for metal', () => {
    expect(bodyMaterial('simple', 0)).toBeInstanceOf(THREE.MeshPhongMaterial);
    const metal = bodyMaterial('metal', 0.4);
    expect(metal).toBeInstanceOf(THREE.MeshMatcapMaterial);
    expect((metal as MetalMaterial).matcap).toBe(diffuseMatcap(0.4));
  });
});
