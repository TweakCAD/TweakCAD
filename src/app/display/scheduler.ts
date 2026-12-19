/**
 * Keeps a display of the newest document. On every document change it asks
 * the worker service to evaluate the document; one evaluate is in flight at
 * a time, and the document changed most recently wins: changes that arrive
 * while one is in flight collapse into a single next evaluate.
 *
 * A result is published only when no newer document is waiting. Each
 * evaluate replaces the worker's kept evaluation, so a display whose
 * successor has already been asked for names keys the worker no longer
 * holds.
 *
 * A feature panel may show a preview: a candidate document that is not the
 * editor's. While one is set it is evaluated in place of the editor's
 * document; document changes then only update what is shown once the
 * preview is cleared.
 *
 * A panel on a feature also names the state it works in: the part just
 * before that feature. While it is named, the viewport shows the part as it
 * stands there: without a preview, the editor's document rolled back to
 * just before the feature; with one, the preview rolled back to just after
 * it, so the features after it do not show. Each published display is
 * followed by that state's bodies, read from the evaluation the worker
 * keeps (no evaluation of its own), which the browser lists. A preview is
 * asked for as one (`EvaluateServiceOptions.preview`): the worker builds
 * each part only up to its rollback, and keeps the committed evaluation to
 * resume from when the preview is cleared.
 *
 * Work that evaluates documents of its own on the same worker (finishing an
 * import) runs through `exclusive`, so it never interleaves with the
 * scheduler's evaluates and the shown document is evaluated again after it.
 *
 * A document that differs from the one the worker keeps only in what is
 * shown (`displayOnly`: a body hidden, shown, coloured or named) is asked
 * for as a restyle of that display: the worker evaluates nothing and meshes
 * only a body shown for the first time.
 *
 * While a sketch is edited the scheduler is held (`hold`): the editor's
 * changes are not evaluated and the display stays the model as it was;
 * leaving the sketch releases it, and the newest document is evaluated
 * once.
 *
 * While busy, the status line shows what the worker reports it is doing
 * (`statusOf`), or what work run through `exclusive` reports (`report`).
 *
 * A preview build stops being wanted when the panel's feature, as it
 * builds, is no longer in the document to show: the form changed (a newer
 * preview, or one that cannot build), or the panel was let go without
 * writing it (Cancel). It ends at its next feature boundary, keeping what it
 * built. A kernel call cannot be interrupted, so when such a build has not
 * ended a while later (`patience`: about as long as the feature building
 * should still take, by the document's last build times, and no longer than
 * a build afresh; `stopAfter` ms without times) the worker is restarted
 * (`Evaluator.restart`) and the newest document is built on the fresh one.
 * A panel whose OK wrote the feature as previewed waits for the build, which
 * the committed document takes over.
 *
 * A build of the editor's document, or of the preview of a panel still
 * open, can be stopped while it builds features (`stop`, the build badge's
 * Stop): the worker is restarted and the document, kept as edited (the
 * preview, its panel staying open), is built only up to the feature that was
 * building. That feature and those after it in its part pause as not
 * computed (`stopped`), until the document is built again: by an edit, an
 * undo, a change of the panel's form, or `recompute`.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import { canonicalize, type JsonValue } from '@tweakcad/format';
import type { Doc, Json } from '@tweakcad/editor';
import type {
  BeforeScope,
  BodiesBefore,
  BuildTimes,
  Display,
  Drive,
  EarlyBody,
  EvaluateServiceOptions,
  ListedBody,
  Progress,
} from '@tweakcad/worker/src/v2/service/types';
import { BuildStopped } from '@tweakcad/worker/src/v2/service/client';
import { statusOf, type BuildStatus } from './status';
import { localBuildTimes, type BuildTimesStore } from './buildTimes';
import type { EarlyParts } from './earlyDisplay';
import { displayOnly } from './displayOnly';
import { pageTimer, type After } from './watchdog';

/** The bodies of a part just before a feature, from the evaluation of the display with `generation`. */
export interface BeforeListing extends BeforeScope {
  generation: number;
  bodies: ListedBody[];
}

export interface DisplayState {
  /** The newest published display, or null before the first. */
  display: Display | null;
  /** The document revision the display shows (for a preview, the revision it was made from). */
  revision: number;
  /** The document the display was built from: the editor's, rolled back or not, or a panel's preview; null before the first. */
  document: Doc | null;
  /** True while an evaluate is in flight or waiting. */
  evaluating: boolean;
  /** While evaluating: what the worker (or an import holding it) reports it is doing; null before it says. */
  status: BuildStatus | null;
  /** While evaluating: when the app became busy (`Date.now()`), for the time spent; null otherwise. */
  busySince: number | null;
  /** Why the newest evaluate failed; the display stays the one before. */
  error: string | null;
  /** True when the display shows a document other than the editor's: a preview, or the editor's rolled back to the state a panel works in. */
  preview: boolean;
  /** True when the display shows a panel's preview document, the feature as its form stands. */
  candidate: boolean;
  /**
   * The newest display of the editor's document, which a preview does not
   * replace: what the browser lists while a panel previews. Its keys name
   * entities of the worker's kept evaluation only while it is `display`.
   */
  committed: Display | null;
  /** While a panel names the state it works in: that state's bodies, as the newest listing read them; null otherwise. */
  before: BeforeListing | null;
  /**
   * While a just-opened document builds: the parts the worker has finished
   * so far, to show until its display arrives (`earlyDisplay`); null otherwise.
   */
  early: EarlyParts | null;
  /** True while a build of the editor's document, or of a panel's preview, is building its features, which `RebuildScheduler.stop` can end. */
  stoppable: boolean;
  /** The feature a stopped build was building, while the display shows the build stopped there; null otherwise. */
  stopped: StoppedAt | null;
  /**
   * True while the build running is a preview nothing wants any more, and the
   * display already shows what is wanted (a panel cancelled): no build is
   * shown as running. A request for anything else ends it.
   */
  background: boolean;
}

/** Where a build was stopped: the feature it was building, and its name as the progress gave it. */
export interface StoppedAt {
  part: string;
  feature: string;
  name: string;
}

/** The pause of a feature a stopped build did not compute. */
export const NOT_COMPUTED = 'not computed: stopped';

export type DisplayStore = StoreApi<DisplayState>;

export function createDisplayStore(): DisplayStore {
  return createStore<DisplayState>(() => ({
    display: null,
    revision: -1,
    document: null,
    evaluating: false,
    status: null,
    busySince: null,
    error: null,
    preview: false,
    candidate: false,
    committed: null,
    before: null,
    early: null,
    stoppable: false,
    stopped: null,
    background: false,
  }));
}

/** The part of the worker service the scheduler uses. */
export interface Evaluator {
  evaluate(doc: unknown, options?: EvaluateServiceOptions): Promise<Display>;
  /** The bodies of a part just before a feature, in the kept evaluation; absent where the service cannot list them. */
  bodiesBefore?(scope: BeforeScope): Promise<BodiesBefore>;
  /** Hears the progress of the evaluation running; returns the unsubscribe. Absent where the service reports none. */
  onProgress?(listener: (p: Progress) => void): () => void;
  /** Stops whatever the worker is doing and starts a fresh one; calls waiting fail. Absent where the service cannot. */
  restart?(): void;
  /**
   * Ends the evaluate running at its next feature boundary, keeping what it
   * built: it fails with `BuildStopped`. Absent where the service cannot.
   */
  stopBuild?(): void;
}

/**
 * How long a build asked to stop (one nothing wants any more, or Stop) may
 * run on before the worker is restarted: the stop is heard at the next
 * feature boundary, so only a single long feature runs past this.
 */
export const STOP_ABANDONED_AFTER_MS = 1000;

/** The status line changes at most this often. */
const STATUS_INTERVAL_MS = 100;

/** Where documents come from: the editor's store. */
export interface DocumentSource {
  readonly document: Doc;
  readonly revision: number;
  onRebuild(listener: (document: Doc, revision: number) => void): () => void;
}

interface Request {
  document: Doc;
  revision: number;
  /** Whether it shows other than the editor's newest document: a preview, or a rollback. */
  preview: boolean;
  /** Whether it is a panel's preview document. */
  candidate?: true;
  /** A preview's feature: the panel's when it was asked for. */
  scope?: BeforeScope;
  /** For a build stopped by `stop`: where it stopped. */
  stopped?: StoppedAt;
  /** The joint the preview drives. */
  drive?: Drive;
}

/**
 * `doc` with `part` rolled back to `rollback` (7.1), or `doc` itself when
 * the part already stands there or the document has no such part.
 */
function withRollback(doc: Doc, part: string, rollback: Json): Doc {
  const parts = Array.isArray(doc.parts) ? (doc.parts as Json[]) : [];
  const i = parts.findIndex((p) => p.id === part);
  const row = parts[i];
  if (!row || JSON.stringify(row.rollback) === JSON.stringify(rollback)) return doc;
  const next = parts.slice();
  next[i] = { ...row, rollback };
  return { ...doc, parts: next } as Doc;
}

/** The index of the top-level row of a part's timeline that is `feature` or holds it among its children; -1 when none does. */
function rowOf(doc: Doc, part: string, feature: string): { timeline: Json[]; index: number } {
  const row = (Array.isArray(doc.parts) ? (doc.parts as Json[]) : []).find((p) => p.id === part);
  const timeline = Array.isArray(row?.timeline) ? (row.timeline as Json[]) : [];
  const holds = (f: Json): boolean =>
    f.id === feature || (Array.isArray(f.children) && (f.children as Json[]).some(holds));
  return { timeline, index: timeline.findIndex(holds) };
}

/**
 * The part as it stands just before `scope.feature`: `doc` rolled back to
 * that feature. `doc` itself when the part does not hold the feature (a
 * new one, which goes in at the part's rollback) or already stands there.
 */
export function rolledBefore(doc: Doc, scope: BeforeScope): Doc {
  const { timeline, index } = rowOf(doc, scope.part, scope.feature);
  if (index < 0) return doc;
  return withRollback(doc, scope.part, { before: { id: (timeline[index] as Json).id } });
}

/**
 * The part as it stands just after `scope.feature`: `doc` rolled back to
 * the feature after it, or to the end of the timeline. `doc` itself when
 * the part does not hold the feature or already stands there.
 */
export function rolledThrough(doc: Doc, scope: BeforeScope): Doc {
  const { timeline, index } = rowOf(doc, scope.part, scope.feature);
  if (index < 0) return doc;
  const next = timeline[index + 1];
  return withRollback(doc, scope.part, next ? { before: { id: next.id } } : { end: {} });
}

/**
 * `display` with the features a stopped build left out paused as not
 * computed: in `at.part`, the feature it stopped at and every feature after
 * it, those inside them included.
 */
function notComputed(display: Display, document: Doc, at: StoppedAt): Display {
  const { timeline, index } = rowOf(document, at.part, at.feature);
  if (index < 0) return display;
  const ids: string[] = [];
  const visit = (f: Json) => {
    if (typeof f.id === 'string') ids.push(f.id);
    if (Array.isArray(f.children)) for (const c of f.children as Json[]) visit(c);
  };
  for (const row of timeline.slice(index)) visit(row);
  const paused = new Set(display.pauses.map((p) => p.feature));
  const added = ids.filter((id) => !paused.has(id)).map((feature) => ({ feature, message: NOT_COMPUTED }));
  return { ...display, pauses: [...display.pauses, ...added] };
}

export class RebuildScheduler {
  private pending: Request | null = null;
  /** The editor's newest document. */
  private base: { document: Doc; revision: number } | null = null;
  private previewDoc: Doc | null = null;
  /** The joint the preview drives (Drive Joint): its solve holds it. */
  private previewDrive: Drive | undefined;
  private beforeScope: BeforeScope | null = null;
  /**
   * The state the preview shows rolled through: the one its panel named.
   * A panel letting go of its state keeps it until the preview goes too.
   */
  private previewScope: BeforeScope | null = null;
  /** While held: the editor's document when the hold began. */
  private heldFrom: { document: Doc | null } | null = null;
  /** The document asked for last. */
  private requested: Doc | null = null;
  /** The document the worker's kept evaluation is of, and the generation of its display; null when unknown. */
  private kept: { document: Doc; generation: number } | null = null;
  /** The document the `committed` display was built from; null before the first. */
  private committedDoc: Doc | null = null;
  /** The document of the evaluation the worker keeps beside its previews (the last not built as one); null when unknown. */
  private workerCommitted: Doc | null = null;
  /** True while the restart `stopTimer` holds is for an abandoned preview, due by `patience`. */
  private abandonTimer = false;
  /** Counts listings asked for; only the newest one is published. */
  private listings = 0;
  /** Listings in flight. */
  private listing = 0;
  private running = false;
  private disposed = false;
  private unsubscribe: (() => void) | null = null;
  private idleWaiters: (() => void)[] = [];
  private readonly offProgress: (() => void) | undefined;
  /** A status held back until the interval since the last one is over. */
  private heldStatus: BuildStatus | null = null;
  private statusTimer: ReturnType<typeof setTimeout> | null = null;
  private statusAt = 0;
  /** The request whose evaluate is in the worker now, while one is. */
  private current: Request | null = null;
  /** The feature the build in the worker reports it is building, while it builds features. */
  private building: StoppedAt | null = null;
  /** When the feature `building` names started (`Date.now()`). */
  private buildingSince = 0;
  /** Cancels the restart due once a build asked to stop has run on for `stopAfter`. */
  private stopTimer: (() => void) | null = null;

  constructor(
    private readonly evaluator: Evaluator,
    readonly store: DisplayStore = createDisplayStore(),
    private readonly options: EvaluateServiceOptions = {},
    /** Each document's last build times (`buildTimes.ts`). */
    private readonly times: BuildTimesStore = localBuildTimes,
    /** How long an abandoned preview build may run on before the worker is restarted. */
    private readonly stopAfter = STOP_ABANDONED_AFTER_MS,
    /**
     * Keeps that deadline: the app's watchdog (`watchdogTimer`) keeps time
     * while the page is hidden, when the page's own timers are throttled.
     */
    private readonly after: After = pageTimer,
  ) {
    this.offProgress = evaluator.onProgress?.((p) => {
      if (p.phase === 'building') {
        this.building = { part: p.part, feature: p.feature, name: p.name };
        this.buildingSince = Date.now();
      } else if (p.phase === 'placing' || p.phase === 'meshing') this.building = null;
      this.followStoppable();
      if (p.phase === 'built') this.built(p.part, p.bodies);
      else {
        const status = statusOf(p);
        if (status) this.report(status);
      }
    });
  }

  /**
   * Shows `status` on the status line while the scheduler is busy: the
   * worker's progress, or what work run through `exclusive` (an import)
   * says it is doing. It changes at most every 100 ms, to the newest
   * reported: a build of a thousand features reports a thousand times.
   */
  /** Adds a part the worker built early to what shows until the display arrives. */
  private built(part: string, bodies: EarlyBody[]): void {
    if (this.disposed || !this.evaluatingNow) return;
    const early = this.store.getState().early;
    this.store.setState({ early: { parts: [...(early?.parts ?? []), { part, bodies }] } });
  }

  report(status: BuildStatus): void {
    if (this.disposed || !this.store.getState().evaluating) return;
    const now = Date.now();
    if (now - this.statusAt >= STATUS_INTERVAL_MS) {
      this.showStatus(status);
      return;
    }
    this.heldStatus = status;
    this.statusTimer ??= setTimeout(
      () => {
        this.statusTimer = null;
        const held = this.heldStatus;
        this.heldStatus = null;
        if (held && this.store.getState().evaluating) this.showStatus(held);
      },
      STATUS_INTERVAL_MS - (now - this.statusAt),
    );
  }

  private showStatus(status: BuildStatus): void {
    this.heldStatus = null;
    this.statusAt = Date.now();
    this.store.setState({ status });
  }

  /** Marks the scheduler busy, from now unless it already is. */
  private startBusy(): void {
    if (this.store.getState().evaluating) return;
    // The first report of a build shows at once.
    this.statusAt = 0;
    this.store.setState({ evaluating: true, status: null, busySince: Date.now() });
  }

  /** Follows `source`, starting with its current document. */
  attach(source: DocumentSource): () => void {
    this.unsubscribe?.();
    const off = source.onRebuild((document, revision) => this.request(document, revision));
    this.unsubscribe = off;
    this.request(source.document, source.revision);
    return () => {
      off();
      if (this.unsubscribe === off) this.unsubscribe = null;
    };
  }

  /**
   * Asks for `document` to be shown; a later request before it starts
   * replaces it. Held back while a preview is set; while a panel names the
   * state it works in, shown rolled back to just before its feature.
   */
  request(document: Doc, revision: number): void {
    if (this.disposed) return;
    this.base = { document, revision };
    if (this.previewDoc === null && this.heldFrom === null) this.show();
  }

  /**
   * Holds the editor's changes back (true) while a sketch is edited, so
   * nothing evaluates and the display stays; false releases them, and the
   * newest document is evaluated if it changed meanwhile.
   */
  hold(on: boolean): void {
    if (this.disposed || on === (this.heldFrom !== null)) return;
    if (on) {
      this.heldFrom = { document: this.base?.document ?? null };
      return;
    }
    const changed = this.base !== null && this.base.document !== this.heldFrom?.document;
    this.heldFrom = null;
    if (changed && this.previewDoc === null) this.show();
  }

  /** True while the editor's changes are held back. */
  get held(): boolean {
    return this.heldFrom !== null;
  }

  /**
   * Shows `document` in place of the editor's, until null clears it and the
   * editor's newest document is shown again. While a panel names the state
   * it works in, the preview shows rolled back to just after its feature,
   * and the editor's document to just before it. The panel letting go of
   * that state leaves the preview as it shows until the preview is cleared:
   * a panel closing lets go of both, and the preview unrolled is nothing
   * anyone asked for.
   */
  setPreview(document: Doc | null, solve: { drive?: Drive } = {}): void {
    const drive = document ? solve.drive : undefined;
    const same = (a?: Drive, b?: Drive) => a?.assembly === b?.assembly && a?.joint === b?.joint;
    if (this.disposed || (document === this.previewDoc && same(drive, this.previewDrive))) return;
    this.previewDoc = document;
    this.previewDrive = drive;
    this.previewScope = document ? this.beforeScope : null;
    this.show();
    this.stopIfAbandoned();
    this.followStoppable();
  }

  /** True while a preview document is set. */
  get previewing(): boolean {
    return this.previewDoc !== null;
  }

  /** The preview document set, or null. */
  get previewDocument(): Doc | null {
    return this.previewDoc;
  }

  /**
   * Names the state a panel works in, the part just before `scope.feature`,
   * whose bodies are then listed after each display; null stops that.
   */
  setBefore(scope: BeforeScope | null): void {
    if (this.disposed) return;
    const same =
      scope && this.beforeScope && scope.part === this.beforeScope.part && scope.feature === this.beforeScope.feature;
    if (same || (!scope && !this.beforeScope)) return;
    this.beforeScope = scope;
    this.listings++;
    if (this.store.getState().before) this.store.setState({ before: null });
    // A preview still set goes on showing as it did: it goes with its panel, which lets go of both.
    const kept = this.previewDoc !== null && scope === null;
    if (this.previewDoc && scope) this.previewScope = scope;
    // What the viewport shows changes with the state named, unless that rolls nothing back (a new feature).
    const next = kept ? null : this.shown();
    if (next && next.document !== this.requested) this.enqueue(next);
    else if (scope && !this.running) void this.list();
    this.stopIfAbandoned();
    this.followStoppable();
  }

  /** True while an evaluate, or a listing of the state a panel works in, is in flight or waiting. */
  get busy(): boolean {
    return this.running || this.pending !== null || this.listing > 0;
  }

  /** Resolves once nothing is in flight or waiting, after the newest display is published. */
  whenIdle(): Promise<void> {
    if (!this.busy) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  /**
   * Runs `task`, which evaluates documents of its own on the same worker,
   * with the worker to itself: it starts once nothing is in flight, document
   * changes made meanwhile wait, and afterwards the shown document (the
   * newest, or the preview) is evaluated again, since the worker then keeps
   * the task's evaluation. The scheduler is busy until that display is
   * published, so `whenIdle` callers never use the display's keys against
   * the task's evaluation.
   */
  async exclusive<T>(task: () => Promise<T>): Promise<T> {
    while (this.busy) await this.whenIdle();
    this.running = true;
    this.startBusy();
    try {
      return await task();
    } finally {
      this.running = false;
      this.kept = null;
      this.workerCommitted = null;
      if (!this.disposed && !this.pending) this.pending = this.shown();
      if (this.pending && !this.disposed) void this.drain();
      else this.settle();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clearStop();
    this.pending = null;
    this.offProgress?.();
    if (this.statusTimer) clearTimeout(this.statusTimer);
    this.statusTimer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.settle();
  }

  /**
   * The document to show: the preview, or the editor's newest; rolled back
   * to the state a panel names, when it names one. Null before the first.
   */
  private shown(): Request | null {
    if (this.previewDoc) {
      const scope = this.previewScope;
      return {
        document: scope ? rolledThrough(this.previewDoc, scope) : this.previewDoc,
        revision: this.base?.revision ?? -1,
        preview: true,
        candidate: true,
        ...(scope ? { scope } : {}),
        ...(this.previewDrive ? { drive: this.previewDrive } : {}),
      };
    }
    const scope = this.beforeScope;
    if (!this.base) return null;
    const document = scope ? rolledBefore(this.base.document, scope) : this.base.document;
    return { document, revision: this.base.revision, preview: document !== this.base.document };
  }

  private show(): void {
    const next = this.shown();
    if (next) this.enqueue(next);
  }

  private enqueue(request: Request): void {
    this.requested = request.document;
    this.pending = request;
    this.startBusy();
    if (this.store.getState().background) this.store.setState({ background: false });
    this.showCommitted(request);
    if (!this.running) void this.drain();
  }

  /**
   * Shows the `committed` display at once when `request` asks for the very
   * document it was built from (a panel cancelled), rather than once a
   * build still running, such as an abandoned preview, has ended. The
   * request still builds, so the display's keys come to name the worker's
   * evaluation; until then the scheduler is busy, as during any build.
   */
  private showCommitted(request: Request): void {
    const state = this.store.getState();
    const { document, revision, preview, candidate, stopped } = request;
    if (preview || candidate || stopped || document !== this.committedDoc || !state.committed) return;
    // What runs on, an abandoned preview, is then nothing the display waits for.
    const background = this.evaluatingNow && this.abandoned();
    if (state.display === state.committed) {
      if (background) this.store.setState({ background });
      return;
    }
    this.store.setState({
      background,
      display: state.committed,
      document,
      revision,
      error: null,
      preview: false,
      candidate: false,
      stopped: null,
      early: null,
    });
  }

  private async drain(): Promise<void> {
    this.running = true;
    while (this.pending && !this.disposed) {
      const request = this.pending;
      const { document, revision, preview, candidate, drive } = request;
      this.pending = null;
      try {
        // A change that only shows the kept document otherwise evaluates nothing in the worker.
        const kept = this.kept;
        const restyled =
          kept && displayOnly(kept.document, document) ? { ...this.options, restyle: kept.generation } : this.options;
        // The document's last build times, for progress in time; a preview builds only part of it.
        const id = typeof document.id === 'string' ? document.id : undefined;
        const expected = id !== undefined && !candidate ? this.times.get(id) : undefined;
        // What is not the editor's document as it stands (a panel's preview, the state before a
        // panel's feature, a build stopped short) is built only up to the parts' rollbacks.
        const options =
          preview || candidate || request.stopped
            ? { ...restyled, preview: true, ...(candidate && drive ? { drive } : {}) }
            : { ...restyled, ...(expected ? { expected } : {}) };
        this.kept = null;
        // A build not asked for as a preview replaces the evaluation the worker keeps beside previews.
        const committing = !options.preview;
        if (committing) this.workerCommitted = null;
        // Parts shown early belong to the build they came from.
        if (this.store.getState().early) this.store.setState({ early: null });
        // The badge times the build running now, not those before it that a newer one replaced or a restart ended.
        this.store.setState({ busySince: Date.now(), background: false });
        this.evaluatingNow = true;
        this.current = request;
        this.building = null;
        let display: Display;
        try {
          display = await this.evaluator.evaluate(document, options);
        } finally {
          this.evaluatingNow = false;
          this.current = null;
          this.building = null;
          this.clearStop();
          this.followStoppable();
        }
        if (id !== undefined && !candidate && display.timing?.times) this.times.set(id, display.timing.times);
        this.kept = { document, generation: display.generation };
        if (committing) this.workerCommitted = document;
        if (this.disposed || this.pending) continue;
        if (request.stopped) display = notComputed(display, document, request.stopped);
        const shown = {
          display,
          revision,
          document,
          error: null,
          preview,
          candidate: candidate === true,
          stopped: request.stopped ?? null,
        };
        this.store.setState(preview ? { ...shown, early: null } : { ...shown, committed: display, early: null });
        if (!preview) this.committedDoc = document;
      } catch (e) {
        if (this.disposed || this.pending) continue;
        // A build stopped at a feature boundary failed at nothing; what comes next shows.
        if (e instanceof BuildStopped) continue;
        this.store.setState({ error: e instanceof Error ? e.message : String(e), early: null });
      }
    }
    this.running = false;
    if (this.beforeScope && !this.disposed) void this.list();
    this.settle();
  }

  /** Lists the bodies of the named state in the newest evaluation, and publishes them unless a newer listing or evaluate was asked for. */
  private async list(): Promise<void> {
    const scope = this.beforeScope;
    if (!scope || !this.evaluator.bodiesBefore || !this.store.getState().display) return;
    const mine = ++this.listings;
    this.listing++;
    try {
      const listed = await this.evaluator.bodiesBefore(scope);
      if (mine === this.listings && !this.disposed && !this.busyEvaluating)
        this.store.setState({ before: { ...scope, generation: listed.generation, bodies: listed.bodies } });
    } catch {
      // A part or feature the evaluation does not hold lists nothing; the browser keeps the committed model.
    } finally {
      this.listing--;
      this.settle();
    }
  }

  /**
   * An evaluate of the scheduler's own is in the worker now (not work run
   * through `exclusive`): what a restart of the worker would stop.
   */
  evaluatingNow = false;

  private get busyEvaluating(): boolean {
    return this.running || this.pending !== null;
  }

  /**
   * Stops the build of the editor's document, or of an open panel's preview,
   * in the worker while it builds features (`stoppable`): the worker is
   * restarted, and the document, as edited (the preview, as the panel's form
   * stands), is built up to the feature it was building, which with the
   * features after it in its part pauses as not computed. False when there
   * is no such build to stop.
   */
  stop(): boolean {
    const running = this.current;
    const at = this.building;
    if (!this.store.getState().stoppable || !running || !at || !this.evaluator.restart || !this.base) return false;
    // A build of the feature an open panel previews gives way to that preview, the form as it stands now.
    const scope = this.beforeScope;
    if (!running.candidate && this.previewDoc && scope && scope.part === at.part) {
      const panelRow = rowOf(this.base.document, scope.part, scope.feature).index;
      if (panelRow >= 0 && panelRow === rowOf(this.base.document, at.part, at.feature).index) {
        const next = this.shown();
        if (next) this.enqueue(next);
        this.halt(running, () => true, true);
        return true;
      }
    }
    // The preview of a panel still open stops as that preview, and the panel stays open on it.
    const open = running.candidate && this.previewDoc !== null;
    // A preview OK has written is stopped as the editor's document it now is.
    const source = running.candidate && !open ? { ...this.base, preview: false } : { ...running };
    const { timeline, index } = rowOf(source.document, at.part, at.feature);
    if (index < 0) return false;
    this.enqueue({
      ...source,
      document: withRollback(source.document, at.part, { before: { id: (timeline[index] as Json).id } }),
      stopped: at,
    });
    this.halt(running, () => true, true);
    return true;
  }

  /** Restarts the worker: what it keeps goes with it, and the status waits for the next build's first report. */
  private restartWorker(): void {
    this.kept = null;
    this.workerCommitted = null;
    this.store.setState({ status: null });
    this.evaluator.restart?.();
  }

  /** Builds the shown document again after a stop, all of it. */
  recompute(): void {
    if (this.disposed || !this.store.getState().stopped) return;
    this.show();
  }

  /** Publishes whether Stop can end the build running now. */
  private followStoppable(): void {
    const running = this.current;
    // A preview counts while it is the one wanted: the panel's form as it stands, or what OK wrote.
    const wanted = running !== null && (!running.candidate || !this.abandoned());
    const stoppable = this.evaluatingNow && wanted && this.building !== null && this.evaluator.restart !== undefined;
    if (this.store.getState().stoppable !== stoppable) this.store.setState({ stoppable });
  }

  /**
   * Whether the build in the worker is a preview nothing wants any more: the
   * document to show now (the newest preview, or the editor's) does not hold
   * its feature as that preview wrote it.
   */
  private abandoned(): boolean {
    const running = this.current;
    const wanted = this.previewDoc ?? this.base?.document;
    if (!running?.candidate || !running.scope || !wanted) return false;
    const { part, feature } = running.scope;
    const rowIn = (doc: Doc) => {
      const { timeline, index } = rowOf(doc, part, feature);
      return index < 0 ? undefined : canonicalize(timeline[index] as unknown as JsonValue);
    };
    const built = rowIn(running.document);
    return built === undefined || built !== rowIn(wanted);
  }

  /**
   * Stops an abandoned preview build (`halt`). Each change of what is
   * wanted while it runs on sets its restart again by `patience`, which
   * that document decides.
   */
  private stopIfAbandoned(): void {
    if (!this.abandoned()) return;
    const running = this.current;
    const wait = this.patience(running);
    if (!this.stopTimer) {
      this.halt(running, () => this.abandoned(), false, wait);
      this.abandonTimer = this.stopTimer !== null;
    } else if (this.abandonTimer) {
      this.clearStop();
      this.armRestart(running, () => this.abandoned(), wait);
      this.abandonTimer = true;
    }
  }

  /**
   * How long an abandoned build may run on before the worker is restarted,
   * by the document's last build times (`times`). Waiting costs what the
   * build has left: the feature running, and placing and meshing, which
   * follow the last feature with no boundary to stop at. A restart costs the
   * features the document to show now would take over from the evaluation
   * the worker keeps beside previews (`resumable`), which it loses. When
   * the restart costs less, as for a newer form of the same feature, which
   * builds it again anyway, the worker is restarted at once; otherwise, as
   * for Cancel, which takes over all of it, the build is waited for: up to
   * twice what it has left, and no longer than that and the restart's cost
   * together. Without times for the feature, `stopAfter`.
   */
  private patience(running: Request | null): number {
    const id = running?.document.id;
    const times = typeof id === 'string' ? this.times.get(id) : undefined;
    const at = this.building;
    const took = at ? times?.features[`${at.part}/${at.feature}`] : undefined;
    if (!times || took === undefined) return this.stopAfter;
    const left = Math.max(0, took - (Date.now() - this.buildingSince)) + (times.placing ?? 0) + (times.meshing ?? 0);
    const restart = this.resumable(times);
    if (left > restart + this.stopAfter) return 0;
    return Math.max(this.stopAfter, Math.min(2 * left, left + restart) + this.stopAfter);
  }

  /**
   * By `times`, how long the features take that the document to show now
   * would take over from the evaluation the worker keeps beside previews:
   * in each part, the features from the first on that this evaluation's
   * document holds as they are, up to the part's rollback. None when the
   * documents' own values (parameters and the like) differ.
   */
  private resumable(times: BuildTimes): number {
    const wanted = this.shown()?.document;
    const kept = this.workerCommitted;
    if (!wanted || !kept) return 0;
    const { parts: wantedParts, ...wantedOwn } = wanted;
    const { parts: keptParts, ...keptOwn } = kept;
    if (canonicalize(wantedOwn as JsonValue) !== canonicalize(keptOwn as JsonValue)) return 0;
    const listOf = (parts: unknown): Json[] => (Array.isArray(parts) ? (parts as Json[]) : []);
    let ms = 0;
    for (const part of listOf(wantedParts)) {
      const other = listOf(keptParts).find((p) => p.id === part.id);
      if (!other) continue;
      // A part's own values: all but its timeline and the rollback, which only says how far it builds.
      const own = (p: Json) => canonicalize({ ...p, timeline: null, rollback: null } as unknown as JsonValue);
      if (own(part) !== own(other)) continue;
      const rows = listOf(part.timeline);
      const before = ((part.rollback as Json | undefined)?.before as Json | undefined)?.id;
      const stop = before === undefined ? rows.length : rows.findIndex((r) => r.id === before);
      const built = listOf(other.timeline);
      for (let i = 0; i < (stop < 0 ? rows.length : stop) && i < built.length; i++) {
        const row = rows[i] as Json;
        if (canonicalize(row as unknown as JsonValue) !== canonicalize(built[i] as unknown as JsonValue)) break;
        ms += times.features[`${String(part.id)}/${String(row.id)}`] ?? 0;
      }
    }
    return ms;
  }

  /**
   * Ends the build `running`: the worker stops it at its next feature
   * boundary and keeps what it built; if it is still running `wait` ms
   * from now and `still` holds (a single long feature), the worker is
   * restarted. A worker that cannot stop a build is restarted at once when
   * `now` (Stop), and after the same wait otherwise, so a preview about to
   * end is not lost.
   */
  private halt(running: Request | null, still: () => boolean, now = false, wait = this.stopAfter): void {
    if (!this.evaluator.stopBuild && now) {
      this.restartWorker();
      return;
    }
    this.evaluator.stopBuild?.();
    if (this.stopTimer) return;
    this.armRestart(running, still, wait);
  }

  /** Restarts the worker `wait` ms from now if the build `running` is still running then and `still` holds. */
  private armRestart(running: Request | null, still: () => boolean, wait: number): void {
    if (!this.evaluator.restart) return;
    this.stopTimer = this.after(wait, () => {
      this.stopTimer = null;
      this.abandonTimer = false;
      if (this.disposed || this.current !== running || !still()) return;
      this.restartWorker();
    });
  }

  private clearStop(): void {
    this.stopTimer?.();
    this.stopTimer = null;
    this.abandonTimer = false;
  }

  private settle(): void {
    if (this.busy) return;
    if (this.store.getState().evaluating)
      this.store.setState({ evaluating: false, status: null, busySince: null, background: false });
    this.heldStatus = null;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }
}
