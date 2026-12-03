import { describe, expect, it } from 'vitest';
import { MIN_RADIUS, MOUSE_PRESETS, dragAction, dragZoom, wheelZoom, zoomRadius } from './navigation';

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
    expect(wheelZoom(-100, false)).toBeLessThan(1);
    expect(wheelZoom(100, false)).toBeGreaterThan(1);
    expect(wheelZoom(-100, true)).toBeGreaterThan(1);
  });

  it('zooms in dragging up, out dragging down, the other way inverted', () => {
    expect(dragZoom(-20, false)).toBeLessThan(1);
    expect(dragZoom(20, false)).toBeGreaterThan(1);
    expect(dragZoom(20, true)).toBeLessThan(1);
    expect(dragZoom(0, false)).toBe(1);
  });
});
