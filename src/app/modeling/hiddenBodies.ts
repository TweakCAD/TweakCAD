/**
 * A join, cut or intersect that names no bodies acts on every body but
 * those hidden when it is written: a panel records the bodies hidden in the
 * part just before its feature in the operation's `targets.all.except`.
 * A new feature's panel starts from the bodies hidden when it opens; an
 * edited feature's starts from what it stores, so OK with nothing changed
 * writes the feature as it was. Showing or hiding a body while the panel is
 * open makes the list the bodies hidden then. An operation with bodies
 * picked, and a new body, is written as the form says.
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { isPlainObject, makeSet } from '@tweakcad/format';
import type { Doc, Json } from '@tweakcad/editor';
import type { PickedEntity } from '@tweakcad/worker/src/v2/service/types';
import type { AppServices } from '../services';
import { labelsOfStoredPicks } from './beforeState';
import { at, fieldReader, picksOf, type Built, type FeatureTarget } from './feature';

/** The operations that act on the part's bodies. */
const ON_BODIES = new Set(['join', 'cut', 'intersect']);

/** What a panel's build gives: inputs and their name entries, or why the form does not build. */
type BuiltInputs = { ok: true; inputs: Json; names: Json } | { ok: false };

/** The bodies an operation on all bodies leaves out, as a panel holds them. */
export interface LeftOut {
  /** The bodies hidden just before the feature, as last read. */
  hidden: readonly PickedEntity[];
  /**
   * Whether an edited feature keeps its stored targets for all bodies: until
   * a body is shown or hidden while its panel is open.
   */
  asStored: boolean;
}

export const NOTHING_LEFT_OUT: LeftOut = { hidden: [], asStored: false };

/** An edited feature's stored targets: its operation's, or a hole's own. */
export function storedTargets(base: Json | undefined): Json | undefined {
  const operation = base?.operation;
  if (isPlainObject(operation)) return isPlainObject(operation.targets) ? operation.targets : undefined;
  return isPlainObject(base?.targets) ? base.targets : undefined;
}

/** The targets of an operation on all bodies leaving `hidden` out, with the name entries they use. */
export function allBut(hidden: readonly PickedEntity[]): { targets: Json; names: Json } {
  return hidden.length === 0
    ? { targets: { all: {} }, names: {} }
    : {
        targets: { all: { except: makeSet(hidden.map((h) => h.reference)) as unknown as Json } },
        names: Object.assign({}, ...hidden.map((h) => h.names)) as Json,
      };
}

/**
 * `built` with an operation on all bodies leaving out what `leftOut` says:
 * the stored targets of an edited feature that stores all bodies, while
 * `asStored`, otherwise the hidden bodies; the same object when it is not one.
 */
export function leaveHiddenOut<B extends Built | BuiltInputs>(
  doc: Doc,
  target: FeatureTarget,
  built: B,
  leftOut: LeftOut,
): B {
  if (!built.ok) return built;
  const operation = built.inputs.operation;
  if (!isPlainObject(operation) || !isPlainObject(operation.targets) || !('all' in operation.targets)) return built;
  if (!ON_BODIES.has(fieldReader(doc).choice(operation.op))) return built;
  const stored = leftOut.asStored ? storedTargets(target.base) : undefined;
  const chosen =
    stored && 'all' in stored ? { targets: structuredClone(stored), names: {} as Json } : allBut(leftOut.hidden);
  const names: Json = { ...built.names, ...chosen.names };
  return { ...built, inputs: { ...built.inputs, operation: { ...operation, targets: chosen.targets } }, names } as B;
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

/** What an operation on all bodies of a feature written in one step (no panel) leaves out: the bodies hidden now. */
export async function leftOutNow(services: AppServices, scope: { part: string; feature: string }): Promise<LeftOut> {
  return { hidden: await hiddenBodiesBefore(services, scope), asStored: false };
}

/** The ids of the bodies the listing of `target`'s state shows hidden, as one key; null when it lists another state. */
function hiddenKey(services: AppServices, target: FeatureTarget | null): string | null {
  const before = services.display.getState().before;
  if (!target || !before || before.part !== target.part || before.feature !== target.feature) return null;
  return before.bodies
    .filter((b) => !b.visible)
    .map((b) => b.id)
    .sort()
    .join('|');
}

/** The names of the bodies an edited feature's stored targets leave out, as the state before it names them. */
async function storedNames(services: AppServices, target: FeatureTarget): Promise<string[]> {
  const stored = storedTargets(target.base);
  if (!stored || !('all' in stored)) return [];
  const picks = picksOf(at(stored, 'all', 'except'), 'Body');
  if (picks.length === 0) return [];
  const labels = await labelsOfStoredPicks(services, target, picks).catch(() => new Map());
  return picks.map((p) => labels.get(p.reference)?.label ?? p.label);
}

interface Read {
  leftOut: LeftOut;
  /** The names of the bodies left out, as the browser shows them. */
  names: readonly string[];
}

const NONE: Read = { leftOut: NOTHING_LEFT_OUT, names: [] };

/**
 * What an operation on all bodies leaves out in the state a panel works
 * in: an edited feature's stored targets, and a new feature's bodies hidden
 * when the panel opens, until a body is shown or hidden while the panel is
 * open (the listing of that state, `DisplayState.before`, shows other
 * bodies hidden); from then on the bodies hidden, read again at each such
 * change.
 */
export class HiddenBodiesTracker {
  private read: Read = NONE;
  private reading: Promise<LeftOut> | null = null;
  private reads = 0;
  private seen: string | null = null;
  private attached = false;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly services: AppServices,
    private readonly target: FeatureTarget,
  ) {}

  get state(): Read {
    return this.read;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** What is left out, once the newest reading is in. */
  settled(): LeftOut | Promise<LeftOut> {
    return this.reading ?? this.read.leftOut;
  }

  /** Reads what is left out as the panel opens and follows the listing until the returned function is called. */
  attach(): () => void {
    this.attached = true;
    this.seen = hiddenKey(this.services, this.target);
    this.start(this.target.base !== undefined);
    const off = this.services.display.subscribe(() => this.listed());
    return () => {
      this.attached = false;
      off();
    };
  }

  private listed(): void {
    const key = hiddenKey(this.services, this.target);
    if (key === null || key === this.seen) return;
    const first = this.seen === null;
    this.seen = key;
    if (!first) this.start(false);
  }

  private start(asStored: boolean): void {
    const mine = ++this.reads;
    const { services, target } = this;
    this.reading = Promise.all([hiddenListed(services, target), asStored ? storedNames(services, target) : null]).then(
      ([r, stored]) => {
        const next: Read = { leftOut: { hidden: r.hidden, asStored }, names: stored ?? r.names };
        if (mine === this.reads && this.attached) {
          this.read = next;
          this.reading = null;
          for (const l of this.listeners) l();
        }
        return next.leftOut;
      },
      () => NOTHING_LEFT_OUT,
    );
  }
}

const unsubscribed = () => () => {};

/** `HiddenBodiesTracker` for a panel on `target`, for as long as it is open. */
export function useHiddenBodies(
  services: AppServices,
  target: FeatureTarget | null,
): {
  leftOut: LeftOut;
  /** The names of the bodies left out, as the browser shows them. */
  names: readonly string[];
  /** Whether those are the bodies hidden now, rather than ones an edited feature stores. */
  hiddenNow: boolean;
  settled(): LeftOut | Promise<LeftOut>;
} {
  const tracker = useMemo(() => (target ? new HiddenBodiesTracker(services, target) : null), [services, target]);
  useEffect(() => tracker?.attach(), [tracker]);
  const read = useSyncExternalStore(tracker ? tracker.subscribe : unsubscribed, () => tracker?.state ?? NONE);
  const settled = useCallback(() => (tracker ? tracker.settled() : NOTHING_LEFT_OUT), [tracker]);
  return { leftOut: read.leftOut, names: read.names, hiddenNow: !read.leftOut.asStored, settled };
}
