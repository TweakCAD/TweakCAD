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
  /** Why the newest reading of the hidden bodies failed: `hidden` is then not known, and nothing is written with it. */
  failed?: string;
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
 * `asStored`, otherwise the hidden bodies, refused with the reason when
 * they could not be read; the same object when it is not one.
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
  if (!(stored && 'all' in stored) && leftOut.failed !== undefined) return { ok: false, message: leftOut.failed } as B;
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

/** The listing of `target`'s state: the ids of the bodies it shows hidden, as one key, and its generation; null when it lists another state. */
function listingOf(services: AppServices, target: FeatureTarget): { key: string; generation: number } | null {
  const before = services.display.getState().before;
  if (!before || before.part !== target.part || before.feature !== target.feature) return null;
  const key = before.bodies
    .filter((b) => !b.visible)
    .map((b) => b.id)
    .sort()
    .join('|');
  return { key, generation: before.generation };
}

/** The names of the bodies an edited feature's stored targets leave out, as the state before it names them. */
async function storedNames(services: AppServices, target: FeatureTarget): Promise<string[]> {
  const stored = storedTargets(target.base);
  if (!stored || !('all' in stored)) return [];
  const picks = picksOf(at(stored, 'all', 'except'), 'Body');
  if (picks.length === 0) return [];
  const labels = await labelsOfStoredPicks(services, target, picks);
  return picks.map((p) => labels.get(p.reference)?.label ?? p.label);
}

interface Read {
  leftOut: LeftOut;
  /** The names of the bodies left out, as the browser shows them. */
  names: readonly string[];
}

const NONE: Read = { leftOut: NOTHING_LEFT_OUT, names: [] };

/** The refusal of a failed reading, in the panel's words. */
export function failedReading(reason: unknown): string {
  const detail = reason instanceof Error ? reason.message : String(reason);
  return `Could not read which bodies are hidden: ${detail}`;
}

/**
 * What an operation on all bodies leaves out in the state a panel works
 * in: an edited feature's stored targets, and a new feature's bodies hidden
 * when the panel opens, until a body is shown or hidden while the panel is
 * open (the listing of that state, `DisplayState.before`, shows other
 * bodies hidden); from then on the bodies hidden, read again at each such
 * change. A reading that fails is never taken for no bodies hidden: it
 * gives `failed` (OK is refused with it where the hidden bodies are
 * needed), and the next listing, or the next OK, reads again. One that
 * fails after the panel closed says nothing.
 */
export class HiddenBodiesTracker {
  private read: Read = NONE;
  private reading: Promise<LeftOut> | null = null;
  private reads = 0;
  private seen: string | null = null;
  /** The generation of the listing when the newest reading failed. */
  private failedAt: number | null = null;
  /** Whether the newest reading kept an edited feature's stored targets. */
  private asStored = false;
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

  /** What OK writes with, once the newest reading is in; after a failed one, a new reading. */
  settled(): LeftOut | Promise<LeftOut> {
    if (this.reading) return this.reading;
    if (this.read.leftOut.failed !== undefined) return this.start(this.asStored);
    return this.read.leftOut;
  }

  /** Reads what is left out as the panel opens and follows the listing until the returned function is called. */
  attach(): () => void {
    this.attached = true;
    this.seen = listingOf(this.services, this.target)?.key ?? null;
    void this.start(this.target.base !== undefined);
    const off = this.services.display.subscribe(() => this.listed());
    return () => {
      this.attached = false;
      off();
    };
  }

  private listed(): void {
    const listing = listingOf(this.services, this.target);
    if (!listing) return;
    if (listing.key !== this.seen) {
      const first = this.seen === null;
      this.seen = listing.key;
      if (!first) {
        void this.start(false);
        return;
      }
    }
    // After a failed reading, a newer listing reads again.
    if (this.read.leftOut.failed !== undefined && !this.reading && listing.generation !== this.failedAt)
      void this.start(this.asStored);
  }

  private start(asStored: boolean): Promise<LeftOut> {
    const mine = ++this.reads;
    const { services, target } = this;
    const current = () => mine === this.reads && this.attached;
    this.asStored = asStored;
    const reading = Promise.all([hiddenListed(services, target), asStored ? storedNames(services, target) : null]).then(
      ([r, stored]): LeftOut => {
        const leftOut: LeftOut = { hidden: r.hidden, asStored };
        if (current()) this.settle({ leftOut, names: stored ?? r.names });
        return leftOut;
      },
      (e: unknown): LeftOut => {
        const leftOut: LeftOut = { hidden: this.read.leftOut.hidden, asStored, failed: failedReading(e) };
        if (current()) {
          this.failedAt = listingOf(services, target)?.generation ?? null;
          this.settle({ ...this.read, leftOut });
        }
        return leftOut;
      },
    );
    this.reading = reading;
    return reading;
  }

  private settle(next: Read): void {
    this.read = next;
    this.reading = null;
    for (const l of this.listeners) l();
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
  return {
    leftOut: read.leftOut,
    names: read.names,
    hiddenNow: !read.leftOut.asStored,
    settled,
  };
}
