/**
 * Pauses as the console tells them: each named as the browser names what
 * paused (a feature, a part's joint origin, or an assembly's instance,
 * joint, joint origin, relation or feature), never by its id.
 */
import type { Doc, Json } from '@tweakcad/editor';
import type { Display } from '@tweakcad/worker/src/v2/service/types';
import { assembliesOf, instanceLabel, jointLabel, relationLabel, rowsOf } from './assembly/assembly';
import { findFeature, partsOf } from './features';
import { jointOriginsOf } from './modeling/jointOrigin';

const named = (row: Json | undefined): string | null =>
  typeof row?.name === 'string' && row.name.trim() !== '' ? row.name : null;

/** What `id` names in `document`, as the browser names it; the id itself when it names nothing there. */
export function pausedName(document: Doc, id: string): string {
  const feature = named(findFeature(document, id));
  if (feature) return feature;
  for (const part of partsOf(document)) {
    const origin = jointOriginsOf(document, String(part.id)).find((o) => o.id === id);
    if (origin) return origin.name;
  }
  for (const assembly of assembliesOf(document)) {
    const has = (table: string) => rowsOf(assembly, table).some((r) => r.id === id);
    if (has('joints')) return jointLabel(assembly, id);
    if (has('relations')) return relationLabel(assembly, id);
    if (has('instances')) return instanceLabel(document, assembly, id);
    const step = named(rowsOf(assembly, 'timeline').find((r) => r.id === id));
    if (step) return step;
    if (has('jointOrigins')) {
      // A joint origin the Joint panel wrote: named after its joint and the component the panel lists it as, the
      // moving end `b` first.
      const endOf = (joint: Json, end: 'a' | 'b') => ((joint[end] as Json | undefined)?.origin as Json | undefined)?.id;
      const joint = rowsOf(assembly, 'joints').find((j) => endOf(j, 'a') === id || endOf(j, 'b') === id);
      if (!joint) return 'Joint origin';
      return `${jointLabel(assembly, String(joint.id))}, component ${endOf(joint, 'b') === id ? 1 : 2}`;
    }
  }
  return id;
}

/**
 * The console lines for the pauses `display` has that `before` had not,
 * each naming what paused as `document` (the one the display was built
 * from, a panel's preview too) names it.
 */
export function pauseWarnings(before: Display | null, display: Display, document: Doc): string[] {
  const told = new Set((before?.pauses ?? []).map((p) => `${p.feature}|${p.message}`));
  return display.pauses
    .filter((p) => !told.has(`${p.feature}|${p.message}`))
    .map((p) => `${pausedName(document, p.feature)}: ${p.message}`);
}
