/**
 * What each live `core.derive` of a part built: where it put the derived
 * bodies and the plane it reflected them in, so an opposite-hand assembly
 * mirror (12.1) can place an instance of that part as the mirror image;
 * and the build each derive copies from, so its bodies can be listed to
 * choose from.
 */
import type { Plane, Rigid } from './rigid';

export interface DeriveRecord {
  feature: string;
  /** The derive's frame in its part: the source's frame lands there. */
  frame: Rigid;
  /** The plane of the part the derived bodies were then reflected in. */
  mirror?: Plane;
}

const records = new WeakMap<object, DeriveRecord[]>();

export function recordDerive(part: object, record: DeriveRecord): void {
  records.set(part, [...(records.get(part) ?? []), record]);
}

export function deriveRecordsOf(part: object): readonly DeriveRecord[] {
  return records.get(part) ?? [];
}

const sources = new WeakMap<object, Map<string, object>>();

/** Notes that `feature`, a derive of `part`, copies bodies from `source`, a part's build; noted before the derive can pause. */
export function recordDeriveSource(part: object, feature: string, source: object): void {
  const byFeature = sources.get(part) ?? new Map<string, object>();
  byFeature.set(feature, source);
  sources.set(part, byFeature);
}

/** The build `feature`, a derive of `part`, copies bodies from, if it got that far. */
export function deriveSourceOf(part: object, feature: string): object | undefined {
  return sources.get(part)?.get(feature);
}
