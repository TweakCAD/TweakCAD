/**
 * The Bodies choice of a derive's panel: a check box per body name of the
 * source, read from the evaluation the display shows. Shown only when the
 * source has bodies of more than one name.
 */
import { useEffect, useState } from 'react';
import type { Json } from '@tweakcad/editor';
import type { SourceBody } from '@tweakcad/worker/src/v2/service/types';
import { useSlice } from '../hooks';
import { Check, Section } from '../modeling/panelKit';
import type { AppServices } from '../services';
import { bodyGroups, toggleGroup, type DeriveItems } from './deriveItems';

/** The source bodies of derive `feature` of `part`, listed again whenever the display changes; null until listed. */
export function useSourceBodies(services: AppServices, part: string, feature: string): SourceBody[] | null {
  const generation = useSlice(services.display, (s) => s.display?.generation ?? null);
  const [listed, setListed] = useState<SourceBody[] | null>(null);
  useEffect(() => {
    const list = services.client.deriveSourceBodies;
    if (!list || generation === null) return;
    let live = true;
    list
      .call(services.client, { part, feature })
      .then((bodies) => {
        // A display that lacks the derive (a form that cannot build) keeps the last list.
        if (live && bodies) setListed(bodies);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [services, part, feature, generation]);
  return listed;
}

export function DeriveBodies({
  services,
  part,
  feature,
  items,
  onChange,
}: {
  services: AppServices;
  part: string;
  feature: string;
  items: Json;
  onChange: (next: DeriveItems) => void;
}) {
  const listed = useSourceBodies(services, part, feature);
  if (!listed) return null;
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
