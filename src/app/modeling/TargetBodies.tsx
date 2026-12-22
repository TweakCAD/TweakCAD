/**
 * The bodies a join, cut or intersect acts on: all bodies until some are
 * picked, but those left out (`hiddenBodies.ts`), which the list names; clicking the list arms it,
 * and then a click on any face or edge of a body adds that body, or drops it
 * when it is there already.
 */
import type { AppServices } from '../services';
import type { SelectionItem } from '../selection';
import { added, pickBody, toggled } from './BodyPanels';
import type { FeatureTarget, PickedRef } from './feature';
import { PickList } from './panelKit';
import { inOtherPart, OWN_GEOMETRY } from './picks';
import type { Toggle } from './profiles';

/** What the viewport may pick while the target list is armed. */
export const TARGET_PICKING = { kinds: ['face', 'edge'], standardPlanes: false } as const;

/**
 * The body under `item` added to the targets or dropped from them, or a hint
 * why nothing changed. With `add` (a range of browser rows) it is only added.
 */
export async function toggleTarget(
  services: AppServices,
  target: FeatureTarget,
  item: SelectionItem,
  add = false,
): Promise<Toggle<PickedRef>> {
  const picked = await pickBody(services, target, item);
  if (!picked) return { hint: inOtherPart(item) ? OWN_GEOMETRY : 'Click a body' };
  return { toggle: (now) => (add ? added(now, picked) : toggled(now, picked)) };
}

/** The bodies an operation on all bodies leaves out, by name. */
export interface LeftOutNames {
  names: readonly string[];
  /** Whether they are the bodies hidden now; false for those an edited feature stores. */
  hidden: boolean;
}

/** What the list says with no bodies picked: all bodies, but those it leaves out. */
export function allBodiesText(armed: boolean, leftOut: LeftOutNames): string {
  const { names } = leftOut;
  const all =
    names.length === 0 ? 'All bodies' : `All bodies except ${names.join(', ')}${leftOut.hidden ? ' (hidden)' : ''}`;
  return armed ? `${all}; click the bodies to act on` : all;
}

const NONE_LEFT_OUT: LeftOutNames = { names: [], hidden: true };

export function TargetBodies({
  targets,
  leftOut = NONE_LEFT_OUT,
  armed,
  onArm,
  onChange,
}: {
  targets: readonly PickedRef[];
  /** The bodies an operation on all bodies leaves out: those hidden just before the feature, or an edited feature's stored ones. */
  leftOut?: LeftOutNames;
  armed: boolean;
  onArm: () => void;
  onChange: (targets: PickedRef[]) => void;
}) {
  return (
    <PickList
      label="Target bodies"
      items={targets}
      armed={armed}
      onArm={onArm}
      onRemove={(i) => onChange(targets.filter((_, j) => j !== i))}
      empty={allBodiesText(armed, leftOut)}
    />
  );
}
