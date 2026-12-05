/**
 * A derive placed on a face (or plane): its frame is attached to the plane
 * (`plane` mode, 7.3), so it follows the face. The frame sits at an offset
 * in the plane's frame (x and y on the plane, z along its normal), turned by
 * the offset's rotation (about z it spins on the plane), and with `flip` its
 * y and z reversed. Where the component lands on that frame is the derive's
 * `mate` (11.1). These convert between that frame in the part and the
 * offset a panel shows, for the gizmo.
 */
import * as THREE from 'three';
import type { FrameDisplay, Placement } from '@tweakcad/worker/src/v2/service/types';

type V3 = [number, number, number];
type Quat = [number, number, number, number];

const q = (r: readonly number[]) => new THREE.Quaternion(r[0], r[1], r[2], r[3]);
const out = (r: THREE.Quaternion): Quat => [r.x, r.y, r.z, r.w];

function frameMatrix(frame: FrameDisplay): THREE.Matrix4 {
  return new THREE.Matrix4()
    .makeBasis(new THREE.Vector3(...frame.x), new THREE.Vector3(...frame.y), new THREE.Vector3(...frame.normal))
    .setPosition(new THREE.Vector3(...frame.origin));
}

/** The flip `plane` attachment applies after the offset: the frame's y and normal reversed. */
const FLIP = new THREE.Matrix4().makeScale(1, -1, -1);

/** Where the derive's frame lies in the part, for an offset on a plane frame. */
/**
 * Where a click on a plane puts a frame on it: the hit point's coordinates in the plane's frame, to the whole
 * millimetre, or the plane's origin without a hit.
 */
export function clickedOffset(hit: { uv: readonly [number, number] } | null): [string, string, string] {
  const mm = (n: number): string => String(Math.round(n) || 0);
  return hit ? [mm(hit.uv[0]), mm(hit.uv[1]), '0'] : ['0', '0', '0'];
}

export function worldOf(frame: FrameDisplay, offset: Placement, flip: boolean): Placement {
  const m = frameMatrix(frame).multiply(
    new THREE.Matrix4().compose(new THREE.Vector3(...offset.position), q(offset.rotation), new THREE.Vector3(1, 1, 1)),
  );
  if (flip) m.multiply(FLIP);
  const p = new THREE.Vector3();
  const r = new THREE.Quaternion();
  m.decompose(p, r, new THREE.Vector3());
  return { position: [p.x, p.y, p.z] as V3, rotation: out(r) };
}

/** The offset on a plane frame that puts the derive's frame where `world` says. */
export function offsetOf(frame: FrameDisplay, world: Placement, flip: boolean): Placement {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(...world.position),
    q(world.rotation),
    new THREE.Vector3(1, 1, 1),
  );
  if (flip) m.multiply(FLIP);
  const local = frameMatrix(frame).invert().multiply(m);
  const p = new THREE.Vector3();
  const r = new THREE.Quaternion();
  local.decompose(p, r, new THREE.Vector3());
  return { position: [p.x, p.y, p.z] as V3, rotation: out(r) };
}
