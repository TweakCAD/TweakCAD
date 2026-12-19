/**
 * A join, cut or intersect that names no bodies acts on every body but
 * those hidden when it is written: a panel records the bodies hidden in the
 * part just before its feature in the operation's `targets.all.except`, as
 * they are when the panel opens, and records them again each time the
 * feature is edited. An operation with bodies picked, and a new body, is
 * written as the form says.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { isPlainObject, makeSet } from '@tweakcad/format';
import type { Doc, Json } from '@tweakcad/editor';
import type { PickedEntity } from '@tweakcad/worker/src/v2/service/types';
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
 * against that state, with its name as the browser shows it.
 */
export async function hiddenListed(
  services: AppServices,
  scope: { part: string; feature: string },
): Promise<{ hidden: PickedEntity[]; names: string[] }> {
  if (!services.client.bodiesBefore) return { hidden: [], names: [] };
  const listed = await services.client.bodiesBefore({ part: scope.part, feature: scope.feature }, [], {
    picks: true,
  });
  const shown = listed.bodies.filter((b) => !b.visible && b.picked);
  return { hidden: shown.map((b) => b.picked as PickedEntity), names: shown.map((b) => b.name) };
}

/** The bodies hidden in `scope.part` just before `scope.feature`, each written against that state. */
export async function hiddenBodiesBefore(
  services: AppServices,
  scope: { part: string; feature: string },
): Promise<PickedEntity[]> {
  return (await hiddenListed(services, scope)).hidden;
}

const NONE = { hidden: [] as readonly PickedEntity[], names: [] as readonly string[] };

/**
 * The bodies hidden in the state a panel works in, read once when it opens:
 * hiding or showing a body while the panel is open changes nothing it
 * writes or shows, as a command's bodies are settled when it starts.
 * `settled` gives them once the reading is in.
 */
export function useHiddenBodies(
  services: AppServices,
  target: FeatureTarget | null,
): {
  hidden: readonly PickedEntity[];
  /** The names of the hidden bodies, as the browser showed them when the panel opened. */
  names: readonly string[];
  settled(): readonly PickedEntity[] | Promise<readonly PickedEntity[]>;
} {
  const [read, setRead] = useState(NONE);
  const latest = useRef<readonly PickedEntity[]>(NONE.hidden);
  const reading = useRef<Promise<readonly PickedEntity[]> | null>(null);
  useEffect(() => {
    if (!target) return;
    let live = true;
    reading.current = hiddenListed(services, target).then(
      (r) => {
        if (live) {
          latest.current = r.hidden;
          setRead(r);
          reading.current = null;
        }
        return r.hidden;
      },
      () => [],
    );
    return () => {
      live = false;
    };
  }, [services, target]);
  const settled = useCallback(() => reading.current ?? latest.current, []);
  return { hidden: read.hidden, names: read.names, settled };
}
