/**
 * The version-2 worker entry: one evaluation service on its own kernel and
 * sketch solver, exposed with Comlink. Meshes and files come back as
 * transferred typed arrays; everything else is structured-cloned data.
 */
import * as Comlink from 'comlink';
import { OcctKernel } from 'occt-wasm';
import { make_gcs_wrapper } from '@salusoft89/planegcs';
import planegcsWasmUrl from '@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url';
import type { EntityRecord } from '@tweakcad/format';
import type { Json } from '../context';
import { EvaluationService } from './service';
import { evaluateSliced } from './slicing';
import { buffers } from './transfer';
import { applyPatch, type PatchOp } from './docPatch';
import type { ImportFormat, ImportProgress } from './importShape';
import type { SurfaceSpec } from './onSurfaces';
import type {
  BeforeScope,
  ContextRequest,
  Display,
  EvaluateServiceOptions,
  ExportFormat,
  ExportOptions,
  FrameDisplay,
  Key,
  MeasureKind,
  PickOptions,
  PickTarget,
  Progress,
  ExportScope,
  ResolveScope,
} from './types';

let loading: Promise<EvaluationService> | null = null;
/** The document the client last sent to evaluate, by the id it gave it, for the next to be sent as a change from it. */
let kept: { id: number; doc: Json } | null = null;
/** Where progress of a running job goes: the port the client gave at `connect`. */
let progressPort: MessagePort | null = null;

/** Posts a job's progress on the client's port, tagged with the job, so the client can drop a superseded job's. */
function reporter(job: number | undefined): ((p: Progress) => void) | undefined {
  const port = progressPort;
  if (!port || job === undefined) return undefined;
  return (p) => port.postMessage({ job, ...p });
}

/** How long a build runs before it gives way to the messages that came meanwhile (`evaluateSliced`). */
const SLICE_MS = 200;
/** The evaluate running, if any: every other call waits for it, so none sees a build half done. */
let running: Promise<unknown> | null = null;
/** Set by `stopBuild` while an evaluate runs: it ends at its next feature boundary. */
let stopping = false;

/** One task later: the messages that came meanwhile are heard first. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

/** Waits until no evaluate runs. */
async function idle(): Promise<void> {
  while (running) await running.catch(() => undefined);
}

/** Evaluates `doc` a slice at a time, after any evaluate before it; a stop heard between slices ends it. */
async function evaluateInSlices(doc: Json, options: EvaluateServiceOptions | undefined, job: number | undefined) {
  await idle();
  const run = (async () => {
    const svc = await load();
    try {
      return await evaluateSliced(svc, doc, options, reporter(job), {
        sliceMs: SLICE_MS,
        between: nextTask,
        stopped: () => stopping,
      });
    } finally {
      stopping = false;
    }
  })();
  running = run;
  try {
    return await run;
  } finally {
    if (running === run) running = null;
  }
}

/** The service, once no evaluate runs. */
async function service(): Promise<EvaluationService> {
  await idle();
  return load();
}

/** The service, its kernel and solver loaded once per worker; a failed load is tried again on the next call. */
function load(): Promise<EvaluationService> {
  loading ??= (async () => {
    const [kernel, solver] = await Promise.all([OcctKernel.init(), make_gcs_wrapper(planegcsWasmUrl)]);
    return new EvaluationService(kernel, solver);
  })().catch((e: unknown) => {
    loading = null;
    throw e;
  });
  return loading;
}

const api = {
  /** Loads the kernel and solver; later calls return at once. */
  async init(): Promise<{ loadTimeMs: number }> {
    const t0 = performance.now();
    await load();
    return { loadTimeMs: Math.round(performance.now() - t0) };
  },

  /** Takes the port progress of jobs is posted on. */
  connect(port: MessagePort): void {
    progressPort = port;
  },

  /**
   * Evaluates `doc`; with a `job`, its progress is posted on the connected
   * port, tagged with it. With an `id`, the document is kept under it, for
   * the next to come as a change from it (`evaluateChange`).
   */
  async evaluate(doc: Json, options?: EvaluateServiceOptions, job?: number, id?: number): Promise<Display> {
    kept = id === undefined ? null : { id, doc };
    const display = await evaluateInSlices(doc, options, job);
    return Comlink.transfer(display, buffers(display));
  },

  /**
   * Ends the evaluate running at its next feature boundary: it fails with
   * `BUILD_STOPPED`, and what it built stays for the next evaluate to take
   * over. Nothing happens when none runs.
   */
  stopBuild(): void {
    if (running) stopping = true;
  },

  /**
   * Evaluates the document kept under `base` with `patch` applied, kept in
   * turn under `id`; null when the document kept is not `base`, and the
   * client sends the whole document instead.
   */
  async evaluateChange(
    base: number,
    patch: PatchOp[],
    id: number,
    options?: EvaluateServiceOptions,
    job?: number,
  ): Promise<Display | null> {
    if (!kept || kept.id !== base) return null;
    const doc = applyPatch(kept.doc, patch) as Json;
    kept = { id, doc };
    const display = await evaluateInSlices(doc, options, job);
    return Comlink.transfer(display, buffers(display));
  },

  async pick(target: PickTarget, options?: PickOptions) {
    return (await service()).pick(target, options);
  },

  async resolve(record: EntityRecord, scope: ResolveScope) {
    return (await service()).resolve(record, scope);
  },

  async bodiesBefore(scope: BeforeScope, records?: EntityRecord[], options?: { picks?: boolean }) {
    return (await service()).bodiesBefore(scope, records, options);
  },
  async deriveSourceBodies(scope: BeforeScope) {
    return (await service()).deriveSourceBodies(scope);
  },
  async sourceReference(scope: BeforeScope, key: Key) {
    return (await service()).sourceReference(scope, key);
  },

  async tangentChainBefore(scope: BeforeScope, record: EntityRecord) {
    return (await service()).tangentChainBefore(scope, record);
  },

  async outlinesBefore(scope: BeforeScope, records: EntityRecord[]) {
    const outlines = (await service()).outlinesBefore(scope, records);
    return Comlink.transfer(outlines, buffers(outlines));
  },

  async measure(kind: MeasureKind, targets: (Key | PickTarget)[]) {
    return (await service()).measure(kind, targets);
  },

  async properties(key: Key) {
    return (await service()).properties(key);
  },

  async bodyMeasures(key: Key) {
    return (await service()).bodyMeasures(key);
  },

  async externalCurves(
    target: Key | PickTarget,
    mode: 'project' | 'intersect',
    frame: FrameDisplay,
    options: Pick<PickOptions, 'frameOf'> = {},
  ) {
    return (await service()).externalCurves(target, mode, frame, options);
  },

  async entities(keys: Key[]) {
    return (await service()).entities(keys);
  },

  async neighbours(key: Key) {
    return (await service()).neighbours(key);
  },

  async threadAt(key: Key) {
    return (await service()).threadAt(key);
  },

  async assemblyFrames(assembly: string, frames: Json[]) {
    return (await service()).assemblyFrames(assembly, frames);
  },

  async updateContexts(doc: Json, requests: ContextRequest[], options?: { passes?: number; capturedAt?: string }) {
    return (await service()).updateContexts(doc, requests, options);
  },

  async freeze(doc: Json, feature: string) {
    return (await service()).freeze(doc, feature);
  },

  async exportFile(format: ExportFormat, scope: ExportScope, options?: ExportOptions): Promise<Uint8Array> {
    const bytes = (await service()).exportFile(format, scope, options);
    return Comlink.transfer(bytes, buffers(bytes));
  },

  /** Reads a file into an import's stored shape; `onProgress` hears each stage as it starts. */
  async importFile(bytes: Uint8Array, format: ImportFormat, name: string, onProgress?: (p: ImportProgress) => void) {
    return (await service()).importFile(bytes, format, name, onProgress && ((p) => void onProgress(p)));
  },

  async bodyRecords(part: string, before: string | undefined) {
    return (await service()).bodyRecords(part, before);
  },

  async exportFreeCad() {
    return (await service()).exportFreeCad();
  },

  async billOfMaterials(assembly?: string) {
    return (await service()).billOfMaterials(assembly);
  },

  async shapeMeasures(brep: string) {
    return (await service()).shapeMeasures(brep);
  },

  async stepMeasures(part: string, feature: string) {
    return (await service()).stepMeasures(part, feature);
  },

  async locate(
    part: string,
    before: string | undefined,
    brep: string,
    kind: 'edge' | 'face',
    indices: number[] | 'all',
    ofFaces?: number[],
  ) {
    return (await service()).locate(part, before, brep, kind, indices, ofFaces);
  },
  async locateOnSurfaces(part: string, before: string | undefined, pairs: [SurfaceSpec, SurfaceSpec][]) {
    return (await service()).locateOnSurfaces(part, before, pairs);
  },
  async bodiesMadeBy(part: string, before: string | undefined, features: string[]) {
    return (await service()).bodiesMadeBy(part, before, features);
  },
  async locateFacesOnSurfaces(part: string, before: string | undefined, surfaces: SurfaceSpec[]) {
    return (await service()).locateFacesOnSurfaces(part, before, surfaces);
  },
  async vetSketch(inputs: Record<string, unknown>) {
    return (await service()).vetSketch(inputs);
  },
  async vetSketches(doc: Json, features: string[]) {
    return (await service()).vetSketches(doc, features);
  },

  /** Releases the kept evaluation and its kernel shapes. */
  async release(): Promise<void> {
    (await service()).release();
  },
};

export type ServiceWorkerApi = typeof api;

Comlink.expose(api);
