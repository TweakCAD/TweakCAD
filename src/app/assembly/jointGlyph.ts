/**
 * The joint glyph the Joint panel draws while it is open, where the parts
 * stand: the joint frame's origin as a point, each axis the joint slides
 * along as a line through it with an arrowhead at each end, each axis it
 * turns about as a line with a ring round it, and a short triad of the
 * frame (x red, y green, z blue). It is drawn over the parts, so a joint
 * origin inside or behind them is still seen.
 */
import { useEffect } from 'react';
import * as THREE from 'three';
import type { Placement } from '@tweakcad/worker/src/v2/service/types';
import type { Viewport } from '../viewport/Viewport';
import { ORDER } from '../viewport/style';
import { H } from '../theme/hues';

type V3 = [number, number, number];
export type Axis = 'x' | 'y' | 'z';

const AXES: readonly Axis[] = ['x', 'y', 'z'];
const UNIT: Record<Axis, V3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
/** The axis an arrowhead or ring is drawn towards, across each axis. */
const ACROSS: Record<Axis, [Axis, Axis]> = { x: ['y', 'z'], y: ['z', 'x'], z: ['x', 'y'] };
const COLOR: Record<Axis, V3> = { x: [1, 0, 0], y: [0, 0.7, 0], z: [0, 0, 1] };

/** What a joint's degrees of freedom (`tx` … `rz`) do along each axis of its frame. */
export function glyphAxes(dofs: readonly string[]): { axis: Axis; slides: boolean; turns: boolean }[] {
  return AXES.filter((a) => dofs.includes(`t${a}`) || dofs.includes(`r${a}`)).map((axis) => ({
    axis,
    slides: dofs.includes(`t${axis}`),
    turns: dofs.includes(`r${axis}`),
  }));
}

const scaled = (v: V3, k: number): V3 => [v[0] * k + 0, v[1] * k + 0, v[2] * k + 0];
const plus = (...vs: V3[]): V3 => vs.reduce((s, v) => [s[0] + v[0], s[1] + v[1], s[2] + v[2]], [0, 0, 0]);

/**
 * The glyph's lines in the joint frame, `size` the half length of a moving
 * axis: the triad a quarter of it, a ring a third of it across.
 */
export function glyphLines(dofs: readonly string[], size: number): { from: V3; to: V3; axis: Axis }[] {
  const lines: { from: V3; to: V3; axis: Axis }[] = AXES.map((axis) => ({
    from: [0, 0, 0],
    to: scaled(UNIT[axis], size / 4),
    axis,
  }));
  for (const { axis, slides, turns } of glyphAxes(dofs)) {
    const e = UNIT[axis];
    const [u, w] = ACROSS[axis].map((a) => UNIT[a]) as [V3, V3];
    lines.push({ from: scaled(e, -size), to: scaled(e, size), axis });
    if (slides)
      for (const end of [1, -1]) {
        const tip = scaled(e, end * size);
        const back = scaled(e, -end * size * 0.12);
        for (const side of [1, -1]) lines.push({ from: tip, to: plus(tip, back, scaled(u, side * size * 0.06)), axis });
      }
    if (turns) {
      const r = size / 3;
      const n = 32;
      const at = (i: number) =>
        plus(scaled(u, r * Math.cos((2 * Math.PI * i) / n)), scaled(w, r * Math.sin((2 * Math.PI * i) / n)));
      for (let i = 0; i < n; i++) lines.push({ from: at(i), to: at(i + 1), axis });
    }
  }
  return lines;
}

/** The glyph as scene objects, in the joint frame. */
function glyphObject(dofs: readonly string[], size: number): THREE.Group {
  const group = new THREE.Group();
  const lines = glyphLines(dofs, size);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array(lines.flatMap((l) => [...l.from, ...l.to])), 3),
  );
  geometry.setAttribute(
    'color',
    new THREE.BufferAttribute(new Float32Array(lines.flatMap((l) => [...COLOR[l.axis], ...COLOR[l.axis]])), 3),
  );
  const segments = new THREE.LineSegments(
    geometry,
    new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false }),
  );
  segments.renderOrder = ORDER.glyph;
  const point = new THREE.Points(
    new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0]), 3)),
    new THREE.PointsMaterial({ color: H.indigo, size: 10, sizeAttenuation: false, depthTest: false }),
  );
  point.renderOrder = ORDER.glyph;
  group.add(segments, point);
  return group;
}

/**
 * Draws the joint glyph at `frame` (in the assembly, where the parts stand)
 * while it is given, sized to the bodies shown; nothing while it is null.
 */
export function useJointGlyph(viewport: Viewport | null, frame: Placement | null, dofs: readonly string[]): void {
  const key = frame ? JSON.stringify(frame) : null;
  const motion = dofs.join(' ');
  useEffect(() => {
    if (!viewport || !frame) return;
    const box = viewport.model.bodiesBox();
    const size = box.isEmpty() ? 10 : Math.max(2, box.getSize(new THREE.Vector3()).length() * 0.12);
    const group = glyphObject(dofs, size);
    group.position.set(...frame.position);
    group.quaternion.set(...frame.rotation);
    const scene = viewport.getScene();
    scene.add(group);
    viewport.requestRender();
    return () => {
      scene.remove(group);
      group.traverse((o) => {
        if (o instanceof THREE.LineSegments || o instanceof THREE.Points) {
          o.geometry.dispose();
          (o.material as THREE.Material).dispose();
        }
      });
      viewport.requestRender();
    };
    // Keyed by the frame's value and the motion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewport, key, motion]);
}
