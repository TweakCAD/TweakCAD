/**
 * The Bodies choice of a derive's panel: a check box per body name of the
 * source, read from the evaluation the display shows. Shown while the list
 * is still to come, then only when the source has bodies of more than one
 * name.
 */
import { useEffect, useState } from 'react';
import type { Json } from '@tweakcad/editor';
import type { SourceBody } from '@tweakcad/worker/src/v2/service/types';
import { sourceKey, sourceOfFrom } from './derive';
import { useSlice } from '../hooks';
import { Check, Section, styles } from '../modeling/panelKit';
import type { AppServices } from '../services';
import { bodyGroups, toggleGroup, type DeriveItems } from './deriveItems';

/**
 * The source bodies of derive `feature` of `part`, listed again whenever the
 * display changes: the list for the source `source` (a `sourceKey`), so a
 * list of the source chosen before never shows; 'listing' while it is still
 * to come; null once an evaluation that is done has none (a form that
 * cannot build).
 */
export function useSourceBodies(
  services: AppServices,
  part: string,
  feature: string,
  source: string,
): SourceBody[] | 'listing' | null {
  const generation = useSlice(services.display, (s) => s.display?.generation ?? null);
  const evaluating = useSlice(services.display, (s) => s.evaluating);
  const [listed, setListed] = useState<{ source: string; bodies: SourceBody[] } | null>(null);
  const [none, setNone] = useState(false);
  useEffect(() => {
    const list = services.client.deriveSourceBodies;
    if (!list || generation === null) return;
    let live = true;
    list
      .call(services.client, { part, feature })
      .then((found) => {
        if (!live) return;
        // A display that lacks the derive keeps the last list; once the evaluation is done, there is none.
        setNone(!found && !services.display.getState().evaluating);
        if (found) setListed({ source: sourceKey(sourceOfFrom(found.from)), bodies: found.bodies });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [services, part, feature, generation, evaluating]);
  if (listed && listed.source === source) return listed.bodies;
  return none || !services.client.deriveSourceBodies ? null : 'listing';
}

export function DeriveBodies({
  services,
  part,
  feature,
  source,
  items,
  onChange,
}: {
  services: AppServices;
  part: string;
  feature: string;
  /** The source the derive copies from (a `sourceKey`): a list of another one is not shown. */
  source: string;
  items: Json;
  onChange: (next: DeriveItems) => void;
}) {
  const listed = useSourceBodies(services, part, feature, source);
  if (!listed) return null;
  if (listed === 'listing') {
    return (
      <Section label="Bodies">
        <div style={styles.emptyHint}>Listing the bodies…</div>
      </Section>
    );
  }
  const groups = bodyGroups(listed, items);
  if (groups.length < 2) return null;
  return (
    <Section label="Bodies">
      {groups.map((g) => (
        <Check
          key={g.name}
          label={g.count > 1 ? `${g.name} ×${g.count}` : g.name}
          checked={g.chosen}
          onChange={(on) => {
            const next = toggleGroup(listed, groups, g.name, on);
            if (next) onChange(next);
          }}
        />
      ))}
    </Section>
  );
}
