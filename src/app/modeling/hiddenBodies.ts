/**
 * A join, cut or intersect that names no bodies acts on every body but
 * those hidden when it is written: a panel records the bodies hidden in the
 * part just before its feature in the operation's `targets.all.except`, as
 * they are when it writes the feature, and records them again each time the
 * feature is edited. An operation with bodies picked, and a new body, is
 * written as the form says.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isPlainObject, makeSet } from '@tweakcad/format';
import type { Doc, Json } from '@tweakcad/editor';
import type { PickedEntity } from '@tweakcad/worker/src/v2/service/types';
import { useSlice } from '../hooks';
import type { AppServices } from '../services';
import { fieldReader, type Built, type FeatureTarget } from './feature';

/** The operations that act on the part's bodies. */
const ON_BODIES = new Set(['join', 'cut', 'intersect']);

/** What a panel's build gives: inputs and their name entries, or why the form does not build. */
type BuiltInputs = { ok: true; inputs: Json; names: Json } | { ok: false };

/** `built` with an operation on all bodies leaving `hidden` out; the same object when it is not one. */
export function leaveHiddenOut<B extends Built | BuiltInputs>(doc: Doc, built: B, hidden: readonly PickedEntity[]): B {
  if (!built.ok) return built;
  const operation = built.inputs.operation;
  if (!isPlainObject(operation) || !isPlainObject(operation.targets) || !('all' in operation.targets)) return built;
  if (!ON_BODIES.has(fieldReader(doc).choice(operation.op))) return built;
  const targets: Json =
    hidden.length === 0 ? { all: {} } : { all: { except: makeSet(hidden.map((h) => h.reference)) as unknown as Json } };
  const names: Json = { ...built.names };
  for (const h of hidden) Object.assign(names, h.names);
  return { ...built, inputs: { ...built.inputs, operation: { ...operation, targets } }, names } as B;
}

/**
 * The bodies hidden in `scope.part` just before `scope.feature` (at the
 * part's rollback for a feature it does not hold yet), each written
 * against that state.
 */
export async function hiddenBodiesBefore(
  services: AppServices,
  scope: { part: string; feature: string },
): Promise<PickedEntity[]> {
  if (!services.client.bodiesBefore) return [];
  const listed = await services.client.bodiesBefore({ part: scope.part, feature: scope.feature }, [], {
    picks: true,
  });
  return listed.bodies.flatMap((b) => (!b.visible && b.picked ? [b.picked] : []));
}

/**
 * The bodies hidden in the state a panel works in, as the browser lists
 * them while it is open, kept current as bodies are hidden and shown.
 * `settled` gives them once a reading of a newer listing is in.
 */
export function useHiddenBodies(
  services: AppServices,
  target: FeatureTarget | null,
): {
  hidden: readonly PickedEntity[];
  /** The names of the hidden bodies, as the browser shows them. */
  names: readonly string[];
  settled(): readonly PickedEntity[] | Promise<readonly PickedEntity[]>;
} {
  const [hidden, setHidden] = useState<readonly PickedEntity[]>([]);
  const latest = useRef<readonly PickedEntity[]>(hidden);
  const reading = useRef<Promise<readonly PickedEntity[]> | null>(null);
  // Which bodies the listing shows hidden, by identity; a change reads their references again.
  const ids = useSlice(services.display, (s) =>
    target && s.before?.part === target.part && s.before.feature === target.feature
      ? s.before.bodies
          .filter((b) => !b.visible)
          .map((b) => b.id)
          .join('\n')
      : '',
  );
  const listed = useSlice(services.display, (s) =>
    target && s.before?.part === target.part && s.before.feature === target.feature
      ? s.before.bodies
          .filter((b) => !b.visible)
          .map((b) => b.name)
          .join('\n')
      : '',
  );
  const names = useMemo(() => (listed === '' ? [] : listed.split('\n')), [listed]);
  useEffect(() => {
    if (!target) return;
    let live = true;
    const publish = (next: readonly PickedEntity[]) => {
      if (!live) return next;
      latest.current = next;
      setHidden(next);
      reading.current = null;
      return next;
    };
    if (ids === '') {
      publish([]);
      return;
    }
    reading.current = hiddenBodiesBefore(services, target).then(publish, () => publish([]));
    return () => {
      live = false;
    };
  }, [services, target, ids]);
  const settled = useCallback(() => reading.current ?? latest.current, []);
  return { hidden, names, settled };
}
