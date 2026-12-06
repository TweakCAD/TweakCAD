/**
 * A gizmo on a placement typed in a panel's fields: translate or rotate
 * handles in world space at the placement, and a drag that ends writes the
 * placement it ends at. A placement whose fields do not read as numbers has
 * no gizmo. Returns whether a handle is being dragged, so `useClicks` lets
 * the drag through.
 */
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { TransformGizmo } from '@tweakcad/viewport/src/TransformGizmo';
import type { Placement } from '@tweakcad/worker/src/v2/service/types';
import type { Viewport } from '../viewport/Viewport';

export type GizmoMode = 'translate' | 'rotate';

export function usePlacementGizmo(
  viewport: Viewport | null,
  placement: Placement | null,
  mode: GizmoMode,
  onCommit: (placement: Placement) => void,
): () => boolean {
  const gizmo = useRef<TransformGizmo | null>(null);
  const proxy = useRef(new THREE.Object3D());
  const commit = useRef(onCommit);
  useEffect(() => {
    commit.current = onCommit;
  });

  useEffect(() => {
    if (!viewport) return;
    const g = new TransformGizmo(viewport.getScene(), viewport.getCamera(), viewport.getCanvas(), () => undefined);
    gizmo.current = g;
    const scene = viewport.getScene();
    const object = proxy.current;
    scene.add(object);
    return () => {
      g.dispose();
      scene.remove(object);
      gizmo.current = null;
      viewport.requestRender();
    };
  }, [viewport]);

  const key = placement ? JSON.stringify(placement) : null;
  useEffect(() => {
    const g = gizmo.current;
    if (!g || !viewport || g.isDragging()) return;
    if (!placement) {
      g.detach();
      viewport.requestRender();
      return;
    }
    proxy.current.position.set(...placement.position);
    proxy.current.quaternion.set(...placement.rotation);
    proxy.current.updateMatrixWorld();
    g.attach(
      proxy.current,
      { mode, space: 'world' },
      {
        onChange: () => viewport.requestRender(),
        onCommit: (o) => {
          const p = o.position;
          const q = o.quaternion;
          commit.current({ position: [p.x, p.y, p.z], rotation: [q.x, q.y, q.z, q.w] });
        },
      },
    );
    viewport.requestRender();
    // Keyed by the placement's value and the mode.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewport, key, mode]);

  return () => gizmo.current?.isDragging() ?? false;
}
