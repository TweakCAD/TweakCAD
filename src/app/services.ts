/**
 * Everything the app runs on, made once at boot: the editor holding the
 * document, the worker service and the rebuild scheduler over it, the
 * display, selection and app stores, the working copy and the file session.
 */
import { Editor, randomIds, type IdGenerator } from '@tweakcad/editor';
import type { EntityRecord } from '@tweakcad/format';
import type { FcstdExport } from '@tweakcad/worker/src/v2/fcstd/export';
import type {
  BeforeScope,
  BodiesBefore,
  SourceBodies,
  PickedEntity,
  ContextRequest,
  ContextsUpdate,
  ExportFormat,
  FrozenResult,
  ExportOptions,
  ExportScope,
  ExternalCandidates,
  FrameDisplay,
  Key,
  BodyMeasures,
  MeasureKind,
  Measured,
  PickOutline,
  PickOptions,
  PickTarget,
  Placement,
  ResolveScope,
  BomLine,
  Resolved,
  ThreadAt,
  Vec3,
} from '@tweakcad/worker/src/v2/service/types';
import { nameDocumentInUrl, newLocalId, rememberLocalIdInUrl } from '../storage/context.ts';
import { UNTITLED } from '../storage/projectName.ts';
import { createAppStore, type AppStore } from './appState';
import { lockUnderPanel } from './panelLock';
import { clearConsole } from './console';
import { createDisplayStore, RebuildScheduler, type DisplayStore, type Evaluator } from './display/scheduler';
import { watchdogTimer } from './display/watchdog';
import { inContextPick } from './assembly/contexts';
import { designParts, shownOf } from './assembly/focus';
import type { PickClient, PickResult } from './picking';
import {
  clearSelection,
  createSelectionStore,
  followGeneration,
  type SelectionItem,
  type SelectionStore,
} from './selection';
import { Autosave } from './storage/autosave';
import { CloudConflictError, type CloudProjects } from './storage/cloud';
import * as disk from './storage/disk';
import { otherTabs } from './storage/otherTabs';
import { followPreview } from './storage/preview';
import { bootDocument, DocumentSession, type BootResult, type DiskApi } from './storage/session';
import type { WorkingCopyStore } from './storage/workingCopy';

/** The worker service as the app uses it (`ServiceClient`, or a fake in tests). */
export interface AppServiceClient extends Evaluator, PickClient {
  init(): Promise<{ loadTimeMs: number }>;
  /** Stops the work in the worker and starts a fresh one; calls waiting fail. Absent where the client cannot. */
  restart?(): void;
  exportFile(format: ExportFormat, scope: ExportScope, options?: ExportOptions): Promise<Uint8Array>;
  exportFreeCad(): Promise<FcstdExport>;
  billOfMaterials(assembly?: string): Promise<BomLine[]>;
  /**
   * A model entity kind and measures (9.7), a planar face's `outerCentroid`
   * (holes filled), and a circular edge's `circle` (an arc's too); null for
   * anything else.
   */
  properties(key: Key): Promise<{
    kind: string;
    measures: Measures;
    outerCentroid?: Vec3;
    circle?: { center: Vec3; axis: Vec3; radius: number };
  } | null>;
  /** A shown body's volume, surface area, centre of mass and bounding box; absent where the client cannot read them. */
  bodyMeasures?(key: Key): Promise<BodyMeasures | null>;
  /** A measure between picked keys (6.3), in base units. */
  measure(kind: MeasureKind, targets: (Key | PickTarget)[]): Promise<Measured>;
  /**
   * The keys a stored record lands on in the shown evaluation (9.6); in an
   * assembly, also each as the instance it lies in shows it (its index and
   * its key in that instance's definition).
   */
  resolve(record: EntityRecord, scope: ResolveScope): Promise<Resolved & { instances?: { index: number; key: Key }[] }>;
  /** The bodies of a part just before a feature in the kept evaluation, and where `records` land there; absent where the client cannot list them. */
  bodiesBefore?(scope: BeforeScope, records?: EntityRecord[], options?: { picks?: boolean }): Promise<BodiesBefore>;
  /** The bodies of the build a derive copies from, to choose among; absent where the client cannot list them. */
  deriveSourceBodies?(scope: BeforeScope): Promise<SourceBodies | null>;
  /** Where an entity a derive brought in comes from, as a reference into its source; absent where the client cannot say. */
  sourceReference?(scope: BeforeScope, key: Key): Promise<PickedEntity | null>;
  /** The edges or faces tangent-chained to a stored edge or face in a part just before a feature, that one left out; absent where the client cannot read them. */
  tangentChainBefore?(scope: BeforeScope, record: EntityRecord): Promise<PickedEntity[]>;
  /** Where stored records lie in a part just before a feature, drawn; absent where the client cannot draw them. */
  outlinesBefore?(scope: BeforeScope, records: EntityRecord[]): Promise<(PickOutline | null)[]>;
  /**
   * The curves an external sketch row would take from a model entity, in a sketch's frame (8.1); through an
   * instance, where the assembly places it, in the frame of the part at `frameOf` (12.4).
   */
  externalCurves(
    target: Key | PickTarget,
    mode: 'project' | 'intersect',
    frame: FrameDisplay,
    options?: Pick<PickOptions, 'frameOf'>,
  ): Promise<ExternalCandidates>;
  /** The faces an edge or vertex of the shown evaluation lies on. */
  neighbours?(key: Key): Promise<Key[]>;
  /** The modelled thread a shown face or edge lies on: a face of it, its axis and its reach; absent where the client cannot find one. */
  threadAt?(key: Key): Promise<ThreadAt | null>;
  /** Attached frames of an assembly where its instances stand (not where a panel's preview solved them); absent where the client cannot resolve them. */
  assemblyFrames?(assembly: string, frames: unknown[]): Promise<(Placement | null)[]>;
  /** Re-captures contexts of a document (12.4) apart from the shown evaluation. */
  updateContexts?(
    doc: unknown,
    requests: ContextRequest[],
    options?: { passes?: number; capturedAt?: string },
  ): Promise<ContextsUpdate>;
  /** A feature of a document frozen (7.2) apart from the shown evaluation. */
  freeze?(doc: unknown, feature: string): Promise<FrozenResult>;
}

/** The measures of a model entity (9.7) the app reads, in its part's frame. */
export interface Measures {
  surface?: string;
  curve?: string;
  centroid?: readonly [number, number, number];
  normal?: readonly [number, number, number];
  axis?: readonly [number, number, number];
  center?: readonly [number, number, number];
  point?: readonly [number, number, number];
  bbox?: readonly [readonly [number, number, number], readonly [number, number, number]];
  /** A face's vertices. */
  vertices?: readonly (readonly [number, number, number])[];
}

export interface AppServices {
  editor: Editor;
  client: AppServiceClient;
  scheduler: RebuildScheduler;
  display: DisplayStore;
  selection: SelectionStore;
  app: AppStore;
  autosave: Autosave;
  session: DocumentSession;
  /**
   * What a command needs to reference `item` (see `pickReference`), once the
   * newest display is shown; null when the item's display is no longer the
   * one shown.
   */
  pick(item: SelectionItem, options?: { before?: string; merged?: boolean }): Promise<PickResult | null>;
  /** Resolves once the newest document is shown: a change made while waiting is waited for too. */
  whenShown(): Promise<void>;
  /**
   * The shown part or assembly as a file; empty when it shows nothing. An
   * assembly's purchased and reference parts go in as `include` says, by
   * default as `defaultIncludes` gives for the format. `bodies` (keys of
   * the shown display) writes only those; all shown bodies by default.
   */
  exportShown(format: ExportFormat, include?: ExportIncludes, bodies?: readonly Key[]): Promise<Uint8Array>;
  /** What an export of the shown part or assembly could leave out, once evaluation has settled. */
  exportChoices(): Promise<ExportChoices | null>;
  /** The document's bill of materials, once evaluation has settled. */
  billOfMaterials(): Promise<BomLine[]>;
  /** The document as a FreeCAD file, once evaluation has settled. */
  exportFreeCad(): Promise<FcstdExport>;
  /** Resolves once the kernel and solver are loaded in the worker, or rejects with why not. */
  ready: Promise<{ loadTimeMs: number }>;
  dispose(): void;
}

/** Which kinds of part an assembly export puts in. */
export interface ExportIncludes {
  purchased: boolean;
  reference: boolean;
}

/** What the shown part or assembly is, and for an assembly how many instances of each kind it places. */
/**
 * What an export may leave out. An assembly counts the instances it places;
 * a design (several parts of a document whose root is a part) counts its parts.
 */
export type ExportChoices =
  | { kind: 'part' }
  | { kind: 'assembly' | 'design'; name: string; instances: number; purchased: number; reference: number };

/**
 * What an assembly export puts in unless asked otherwise: files for
 * printing (STL, 3MF) leave purchased and reference parts out; files for
 * other CAD programs (STEP, BREP) keep the whole assembly.
 */
export function defaultIncludes(format: ExportFormat): ExportIncludes {
  const cad = format === 'step' || format === 'brep';
  return { purchased: cad, reference: cad };
}

export interface BootAppOptions {
  client: AppServiceClient;
  workingCopy: WorkingCopyStore;
  /** The working-copy record the address names. */
  localId: string | null;
  reset?: boolean;
  ids?: IdGenerator;
  name?: () => string;
  disk?: DiskApi;
  autosaveMs?: number;
  /** What boot opens, when the caller resolved it (`resolveBoot`); otherwise read from the working copy. */
  boot?: BootResult;
  /** Cloud projects, when the site is there. */
  cloud?: CloudProjects | null;
  /** Whether autosave hears other tabs' writes to its record (`otherTabs`), in a browser window. */
  watchOtherTabs?: boolean;
}

export interface BootedApp {
  services: AppServices;
  /** Something to tell the user about what boot opened. */
  notice?: { title?: string; message: string; reopen?: boolean };
}

export async function bootApp(o: BootAppOptions): Promise<BootedApp> {
  const ids = o.ids ?? randomIds();
  const name = o.name ?? (() => UNTITLED);
  const ready = o.client.init();
  const boot =
    o.boot ??
    (await bootDocument({ workingCopy: o.workingCopy, localId: o.localId, reset: o.reset ?? false, ids, name }));
  const cloud = o.cloud ?? null;
  const editor = new Editor(boot.doc, { ids });
  const display = createDisplayStore();
  // A stop's restart deadline holds in a hidden page too.
  const scheduler = new RebuildScheduler(
    o.client,
    display,
    undefined,
    undefined,
    undefined,
    typeof Worker === 'undefined' ? undefined : watchdogTimer(),
  );
  const selection = createSelectionStore();
  const app = createAppStore();
  const cleanups: (() => void)[] = [];
  cleanups.push(scheduler.attach(editor.store));
  cleanups.push(followGeneration(selection, display));

  const tabs = o.watchOtherTabs ? otherTabs() : null;
  const autosave = new Autosave(
    editor,
    o.workingCopy,
    boot.localId,
    boot.storage,
    {
      mintId: newLocalId,
      onMinted: rememberLocalIdInUrl,
      cloud,
      isConflict: (e) => e instanceof CloudConflictError,
      ...(tabs ? { onWritten: (id: string, revision: number) => tabs.tell(id, revision) } : {}),
      ...(o.autosaveMs !== undefined ? { debounceMs: o.autosaveMs } : {}),
    },
    boot.session.kind === 'cloud' ? boot.session.projectId : null,
    boot.revision,
  );
  cleanups.push(autosave.attach());
  if (boot.unsent) autosave.changed(true);
  if (tabs) cleanups.push(tabs.attach(autosave));

  const session = new DocumentSession({
    editor,
    disk: o.disk ?? disk,
    autosave,
    ids,
    newName: name,
    storage: boot.session,
    ...(boot.edited ? { edited: true } : {}),
    cloud,
    onLeaving: () => {
      // The last document's build is not waited for: the worker is restarted, and the next document is built on a fresh one.
      if (scheduler.evaluatingNow) o.client.restart?.();
    },
    onRebound: () => {
      // Another document: nothing selected, back to modelling, an empty console (its warnings were the last document's), and the address names no record until autosave makes one.
      clearSelection(selection);
      clearConsole();
      app.setState({ mode: { kind: 'model' }, panel: null });
      nameDocumentInUrl({ kind: 'local-fresh' });
    },
    onStorage: (storage, localId) => {
      if (storage.kind === 'cloud' && localId)
        nameDocumentInUrl({ kind: 'cloud', cloudProjectId: storage.projectId, localId });
      else nameDocumentInUrl(localId ? { kind: 'local-stored', localId } : { kind: 'local-fresh' });
    },
  });
  // A revision's preview is read-only: no sketch, editing panel or dialog stays open over it.
  cleanups.push(followPreview({ session, app, selection }));
  // Nothing is deleted from under an open panel.
  cleanups.push(lockUnderPanel(editor, app));

  /** Waits until the newest document is shown; a change made while waiting starts another evaluate, which is waited for too. */
  const settled = async () => {
    do await scheduler.whenIdle();
    while (scheduler.busy);
  };

  const services: AppServices = {
    editor,
    client: o.client,
    scheduler,
    display,
    selection,
    app,
    autosave,
    session,
    ready,
    whenShown: settled,
    async pick(item, options) {
      const generation = display.getState().display?.generation;
      await settled();
      if ('key' in item && display.getState().display?.generation !== generation) return null;
      // While a part is edited in an assembly's context, a pick on another instance goes through the part's context.
      return inContextPick(services, item, options);
    },
    async exportShown(format, include = defaultIncludes(format), bodies) {
      await settled();
      const doc = editor.document;
      const focus = app.getState().focus;
      const root = shownOf(doc, focus);
      if (!root || !display.getState().display) return new Uint8Array();
      const parts = designParts(doc, focus);
      const scope: ExportScope =
        parts && parts.length > 1 ? { parts } : 'part' in root ? { part: root.part } : { assembly: root.assembly };
      const docName = (editor.document.metadata as { name?: unknown }).name;
      const leaveOut = (['purchased', 'reference'] as const).filter((kind) => !include[kind]);
      return o.client.exportFile(format, scope, {
        name: typeof docName === 'string' ? docName : 'model',
        ...(leaveOut.length > 0 ? { leaveOut } : {}),
        ...(bodies ? { bodies: [...bodies] } : {}),
      });
    },
    async exportChoices() {
      await settled();
      const doc = editor.document;
      const focus = app.getState().focus;
      const root = shownOf(doc, focus);
      if (!root || !display.getState().display) return null;
      const parts = designParts(doc, focus);
      const count = (lines: BomLine[], kind?: BomLine['kind']) =>
        lines.filter((l) => kind === undefined || l.kind === kind).reduce((n, l) => n + l.quantity, 0);
      if (parts && parts.length > 1) {
        // A document whose root is a part lists each of its parts once.
        const lines = (await o.client.billOfMaterials()).filter((l) => !l.library && parts.includes(l.part));
        const docName = (doc.metadata as { name?: unknown }).name;
        return {
          kind: 'design',
          name: typeof docName === 'string' && docName !== '' ? docName : 'Design',
          instances: parts.length,
          purchased: count(lines, 'purchased'),
          reference: count(lines, 'reference'),
        };
      }
      if ('part' in root) return { kind: 'part' };
      const lines = await o.client.billOfMaterials(root.assembly);
      const row = (editor.document.assemblies as { id: string; name?: unknown }[] | undefined)?.find(
        (a) => a.id === root.assembly,
      );
      return {
        kind: 'assembly',
        name: typeof row?.name === 'string' ? row.name : 'Assembly',
        instances: count(lines),
        purchased: count(lines, 'purchased'),
        reference: count(lines, 'reference'),
      };
    },
    async billOfMaterials() {
      await settled();
      return o.client.billOfMaterials();
    },
    async exportFreeCad() {
      await settled();
      return o.client.exportFreeCad();
    },
    dispose() {
      for (const c of cleanups) c();
      scheduler.dispose();
    },
  };
  return { services, ...(boot.notice ? { notice: boot.notice } : {}) };
}
