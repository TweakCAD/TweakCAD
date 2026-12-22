/**
 * What the model offers to a click while a sketch is open. Project and
 * Intersect take only the model's faces and edges, so while either picks,
 * nothing else is a candidate: a construction or standard plane, the sketch's
 * own plane among them, or another sketch in front of the model never takes
 * the click. Other sketch tools work on the sketch plane and pick nothing in
 * the model.
 */
import type { Picking } from '../appState';
import type { SketchTool } from '../../sketcher/session';

/** Model faces and edges only. */
export const MODEL_GEOMETRY_PICKING: Picking = { kinds: ['face', 'edge'], standardPlanes: false };

/** The picking a sketch tool sets while it is active, or null for one that picks nothing in the model. */
export function sketchToolPicking(tool: SketchTool | null): Picking | null {
  return tool === 'project' || tool === 'intersect' ? MODEL_GEOMETRY_PICKING : null;
}
