/**
 * A model pick made with a sketch's Project or Intersect tool: the curves it
 * gives in the sketch's frame, and the references the rows store. On another
 * instance while a part is edited in an assembly's context, the curves are
 * read where the assembly places it, in the edited part's frame, and the
 * references go through the part's context (12.4).
 */
import type { CurveShape } from '@tweakcad/format';
import type { Json } from '@tweakcad/editor';
import type { FrameDisplay, Key } from '@tweakcad/worker/src/v2/service/types';
import { neighbourFrame } from '../assembly/contexts';
import { isPickedRegion } from '../picking';
import type { InstanceRef } from '../selection';
import type { AppServices } from '../services';

/** One pick's rows: the reference each stores, with its curves, as `SketchSession.addExternals` takes them. */
export interface ExternalPick {
  picked: { reference: Json; names: Json };
  shapes: readonly CurveShape[];
  along?: readonly Json[];
  names?: Json;
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The rows a pick of `item` adds, written against the part just before
 * `feature`: a face projected is one row per edge of its boundary, each
 * naming its own edge. `live` is asked before the references are written,
 * as an in-context reference captures its instance; null once it says no.
 * `refused` says why the pick adds nothing.
 */
export async function externalPick(
  services: AppServices,
  item: { key: Key; instance?: InstanceRef },
  mode: 'project' | 'intersect',
  frame: FrameDisplay,
  feature: string,
  live: () => boolean = () => true,
): Promise<{ picks: ExternalPick[] } | { refused: string } | null> {
  const frameOf = neighbourFrame(services, item);
  const shapes = await services.client.externalCurves(frameOf === undefined ? item.key : item, mode, frame, {
    frameOf,
  });
  if (!live()) return null;
  if ('pause' in shapes) return { refused: capitalise(shapes.pause) };
  const sources = shapes.edges ?? [item.key];
  const picks = await Promise.all(sources.map((key) => services.pick({ ...item, key }, { before: feature })));
  if (!live()) return null;
  const models = picks.flatMap((p) => (p && !isPickedRegion(p) ? [p] : []));
  if (models.length !== picks.length) return { refused: 'That is not in the model before this sketch' };
  if (shapes.edges) return { picks: models.map((picked, i) => ({ picked, shapes: shapes.shapes.slice(i, i + 1) })) };
  const [picked] = models;
  if (!picked) return { refused: 'That is not in the model before this sketch' };
  return {
    picks: [
      {
        picked,
        shapes: shapes.shapes,
        ...(shapes.along ? { along: shapes.along as Json[] } : {}),
        ...(shapes.names ? { names: shapes.names as Json } : {}),
      },
    ],
  };
}
