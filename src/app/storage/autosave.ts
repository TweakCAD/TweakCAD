/**
 * Writes the open document to the working copy shortly after each change,
 * so nothing is lost to a reload or a crash, and, for a cloud project, to
 * the project's live document after it. A document without a record gets
 * one on its first write; the record's id goes into the address bar
 * (`?local=`), which is what brings a reload back to this document. A cloud
 * project's record is named by the project, and its address by `?project=`.
 *
 * Each write names the record's revision it was based on, and the store
 * refuses it when another tab wrote the record since. The tab then stops
 * saving (`conflict`, from `tab`) until the user chooses between the two
 * versions; it hears of such a write at once where it can (`observe`, or
 * `check` when the tab comes back into view), before more work is done.
 *
 * What it writes is always the live document: while another is shown
 * read-only (a revision's preview), showing it or the live one again is no
 * change to write, and a write still pending writes the live document held.
 */
import { saveDocument, type Doc, type Editor } from '@tweakcad/editor';
import {
  revisionOf,
  type CloudMark,
  type StorageSnapshot,
  type WorkingCopyRecord,
  type WorkingCopyStore,
} from './workingCopy';

export type AutosaveStatus =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; at: number }
  /**
   * The cloud could not be reached; the work is in the working copy and the
   * write is retried. `queued`: the edits made since the cloud last took
   * the document.
   */
  | { kind: 'offline'; queued: number }
  /**
   * Another tab wrote the working-copy record since this one last did
   * (`tab`), or the cloud refused the write because another tab or device
   * moved the project (`cloud`). Not retried, since retrying would replace
   * that work with this tab's.
   */
  | { kind: 'conflict'; elsewhere: 'tab' | 'cloud'; message: string }
  | { kind: 'error'; message: string };

/** Where a cloud project's live document is written. */
export interface CloudWriter {
  save(projectId: string, doc: Doc): Promise<{ etag: string }>;
  /** The etag of the project's live document as this tab last read or wrote it: what its next save says it replaces. */
  etagOf(projectId: string): string | null;
}

export interface AutosaveOptions {
  debounceMs?: number;
  /** How long after a failed cloud write it is tried again. */
  retryMs?: number;
  /** A new record id. */
  mintId: () => string;
  /** Told the record id when one is minted. */
  onMinted?: (id: string) => void;
  cloud?: CloudWriter | null;
  /** Whether a cloud error is a conflict (`CloudConflictError`). */
  isConflict?: (err: unknown) => boolean;
  /** Told each revision this tab writes, so other tabs on the record hear of it. */
  onWritten?: (id: string, revision: number) => void;
}

/** What the status says when another tab wrote the record. */
export const TAB_CONFLICT_STATUS =
  'Another tab saved this document after this one last did. This tab stopped saving, so neither replaces the other.';

export class Autosave {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  /** Whether the record must be written again to say where the document is kept now, or that Save wrote it, with no change to the document. */
  private moved = false;
  private skipReplace = false;
  /** Whether a change waiting to be written is an edit; the write of a document as it was opened is not one, and shows no status. */
  private edited = false;
  private writing: Promise<void> | null = null;
  private status: AutosaveStatus = { kind: 'idle' };
  private readonly listeners = new Set<(s: AutosaveStatus) => void>();
  private readonly debounceMs: number;
  private readonly retryMs: number;
  /** Edits made since the document was opened, and how many of them the cloud has. */
  private edits = 0;
  private sent = 0;
  /** Whether the live document holds changes Save has not written, as the record keeps it. */
  private unsaved: () => boolean = () => true;
  /** Where the document is kept and whether it was edited, as this session last wrote them to the record. */
  private recorded: string | null = null;
  /** Whether another tab wrote the record since this one: nothing is written until the document is replaced (`reset`). */
  private stale = false;
  /** Where the record stands against the cloud, as this session last wrote it. */
  private mark: CloudMark | null = null;
  /** The text last written to the record, and the document it is of. */
  private written: { doc: Doc; text: string } | null = null;

  constructor(
    private readonly editor: Editor,
    private readonly store: WorkingCopyStore,
    private localId: string | null,
    private storage: StorageSnapshot,
    private readonly options: AutosaveOptions,
    /** The cloud project the document is written to, or null. */
    private cloudProject: string | null = null,
    /** The record's revision as this tab read it, or null for no record yet. */
    private base: number | null = null,
  ) {
    this.debounceMs = options.debounceMs ?? 2_000;
    this.retryMs = options.retryMs ?? 5_000;
  }

  /** Saves after document changes; returns the stop function. */
  attach(): () => void {
    const off = this.editor.store.subscribe((change) => {
      if (change.cause === 'readOnly' || change.cause === 'live') return;
      // A new, untouched document leaves no record behind until it is edited.
      if (change.cause === 'replace' && this.skipReplace) {
        this.skipReplace = false;
        return;
      }
      // A document opened in place of the last is written as it is, quietly: nothing was edited yet.
      this.changed(change.cause === 'replace');
    });
    return () => {
      off();
      this.clearTimers();
    };
  }

  private clearTimers(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.timer = null;
    this.retryTimer = null;
  }

  get recordId(): string | null {
    return this.localId;
  }

  /** The cloud project written to, or null. */
  get project(): string | null {
    return this.cloudProject;
  }

  /**
   * Another document: it gets a record of its own on its first write (or
   * the record `localId` names, read at `revision`). With `keep` false, its
   * loading is not written; its first edit is.
   */
  reset(
    localId: string | null,
    storage: StorageSnapshot,
    keep = true,
    cloudProject: string | null = null,
    revision: number | null = null,
  ): void {
    this.clearTimers();
    this.base = revision;
    this.stale = false;
    this.dirty = false;
    this.moved = false;
    this.localId = localId;
    this.storage = storage;
    this.cloudProject = cloudProject;
    this.edits = 0;
    this.sent = 0;
    this.edited = false;
    this.recorded = null;
    this.mark = null;
    this.skipReplace = !keep;
    this.setStatus({ kind: 'idle' });
  }

  /** Where the record reads whether the live document holds changes Save has not written. */
  followUnsaved(read: () => boolean): void {
    this.unsaved = read;
  }

  /**
   * Where the document is kept from now on (a file saved under another
   * name). The record says so at its next write; `saved` writes it.
   */
  setStorage(storage: StorageSnapshot): void {
    if (JSON.stringify(storage) === JSON.stringify(this.storage)) return;
    this.storage = storage;
  }

  /**
   * The document was written where Save writes it, or found to match it. A
   * record already minted is written again at once to say so, with where the
   * document is kept now, so a reload names the file last saved and knows
   * the work is in it, even when nothing was edited after it.
   */
  saved(): void {
    if (this.localId === null || this.recordKey() === this.recorded) return;
    this.moved = true;
    void this.flush();
  }

  /** The next replacement of the document (a restore read back) is not written. */
  skipNextReplace(): void {
    this.skipReplace = true;
  }

  getStatus(): AutosaveStatus {
    return this.status;
  }

  onStatus(listener: (s: AutosaveStatus) => void): () => void {
    this.listeners.add(listener);
    listener(this.status);
    return () => this.listeners.delete(listener);
  }

  /** Writes the document a moment after this; `quiet` for a write that is not an edit (a document just opened), which the status does not show. */
  changed(quiet = false): void {
    this.dirty = true;
    if (!quiet) this.edited = true;
    this.edits++;
    if (this.status.kind === 'offline') this.setStatus({ kind: 'offline', queued: this.edits - this.sent });
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.debounceMs);
  }

  /** Writes now if anything changed since the last write. */
  async flushNow(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.flush();
  }

  /**
   * Another tab wrote revision `revision` of record `id`: when it is this
   * tab's record and newer than what this tab read or wrote, this tab stops
   * saving and says so.
   */
  observe(id: string, revision: number): void {
    if (id !== this.localId || this.stale || (this.base !== null && revision <= this.base)) return;
    this.stop();
  }

  /** Reads the record's revision and stops saving when another tab wrote it since; one step with the writes, so none of this tab's own is mistaken for another's. */
  async check(): Promise<void> {
    while (this.writing) await this.writing;
    const id = this.localId;
    if (id === null || this.stale) return;
    this.writing = this.store
      .get(id)
      .then((record) => {
        const at = revisionOf(record);
        if (id === this.localId && at !== null && at !== this.base) this.stop();
      })
      .catch(() => undefined)
      .finally(() => {
        this.writing = null;
      });
    await this.writing;
  }

  /** The record as it is stored now, whoever wrote it last. */
  storedRecord(): Promise<WorkingCopyRecord | undefined> {
    return this.localId === null ? Promise.resolve(undefined) : this.store.get(this.localId);
  }

  /** Whether the live document holds changes this tab has not written to the record. */
  get unwritten(): boolean {
    return this.dirty;
  }

  /** Whether an edit is not yet in the record: waiting for the delay, being written, or refused because another tab wrote the record. */
  get pending(): boolean {
    return this.dirty || this.writing !== null;
  }

  /** The record's revision as this tab last read or wrote it, or null for no record yet. */
  get revision(): number | null {
    return this.base;
  }

  /**
   * Writes record `id`, still at revision `base`, as cloud project
   * `storage`'s document `doc` at version `etag`, which the cloud holds: so
   * the record no longer says it holds work the cloud lacks once the user
   * chose the cloud's version over it, or kept that work elsewhere. Leaves
   * the record as it is when another tab wrote it since; this tab's own
   * record so written stops this tab. Whether it was written.
   */
  async writeHeld(
    id: string,
    base: number | null,
    doc: Doc,
    storage: StorageSnapshot,
    etag: string | null,
  ): Promise<boolean> {
    while (this.writing) await this.writing;
    const own = id === this.localId;
    if (own && (this.stale || this.base !== base)) return false;
    const name = (doc.metadata as { name?: unknown } | undefined)?.name;
    const text = saveDocument(doc);
    const mark: CloudMark = { etag, holds: true };
    let written = false;
    this.writing = this.store
      .write(
        {
          id,
          name: typeof name === 'string' ? name : '',
          text,
          updatedAt: new Date().toISOString(),
          storage,
          edited: own ? this.unsaved() : false,
          cloud: mark,
        },
        base,
      )
      .then((outcome) => {
        if (!outcome.ok) {
          if (own) this.stop();
          return;
        }
        written = true;
        this.options.onWritten?.(id, outcome.revision);
        if (!own) return;
        this.base = outcome.revision;
        this.mark = mark;
        this.written = { doc, text };
        this.recorded = this.recordKey();
      })
      .catch(() => undefined)
      .finally(() => {
        this.writing = null;
      });
    await this.writing;
    return written;
  }

  /** Whether another tab wrote the record since this one did, so this one writes nothing. */
  get stopped(): boolean {
    return this.stale;
  }

  private stop(): void {
    this.stale = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.setStatus({ kind: 'conflict', elsewhere: 'tab', message: TAB_CONFLICT_STATUS });
  }

  private async flush(): Promise<void> {
    // One write at a time; a change during a write is written after it.
    while (this.writing) await this.writing;
    if (this.stale || (!this.dirty && !this.moved)) return;
    const edited = this.dirty;
    this.dirty = false;
    this.moved = false;
    this.writing = (edited ? this.write() : this.writeRecord().then(() => undefined)).finally(() => {
      this.writing = null;
    });
    await this.writing;
  }

  private async write(): Promise<void> {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const shown = this.edited;
    this.edited = false;
    if (shown) this.setStatus({ kind: 'saving' });
    if (this.localId === null) {
      this.localId = this.options.mintId();
      this.options.onMinted?.(this.localId);
    }
    const doc = this.editor.store.liveDocument;
    const edits = this.edits;
    const project = this.cloudProject;
    const cloud = project !== null ? this.options.cloud : null;
    // Until the cloud takes it, the record says it holds work the cloud lacks, and which version that work builds on.
    if (
      !(await this.writeRecord(cloud && project !== null ? { etag: cloud.etagOf(project), holds: false } : undefined))
    )
      return;
    if (cloud && project !== null) {
      try {
        const { etag } = await cloud.save(project, doc);
        if (!this.dirty && this.editor.store.liveDocument === doc && !(await this.writeRecord({ etag, holds: true })))
          return;
      } catch (e) {
        if (this.options.isConflict?.(e)) {
          this.setStatus({ kind: 'conflict', elsewhere: 'cloud', message: e instanceof Error ? e.message : String(e) });
          return;
        }
        console.warn('[autosave] cloud save failed', e);
        // The working copy has the work, so trying again is safe.
        this.setStatus({ kind: 'offline', queued: this.edits - this.sent });
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          this.dirty = true;
          void this.flush();
        }, this.retryMs);
        return;
      }
    }
    this.sent = edits;
    if (shown || this.status.kind !== 'idle') this.setStatus({ kind: 'saved', at: Date.now() });
  }

  private recordKey(): string {
    return JSON.stringify([this.storage, this.unsaved()]);
  }

  /**
   * Writes the live document and its storage to the working-copy record;
   * false, with the error shown, when that fails, and with this tab stopped
   * when another tab wrote the record since this one read or wrote it.
   */
  private async writeRecord(mark?: CloudMark): Promise<boolean> {
    const id = this.localId;
    if (id === null) return false;
    const doc = this.editor.store.liveDocument;
    const name = (doc.metadata as { name?: unknown } | undefined)?.name;
    const key = this.recordKey();
    const project = this.cloudProject;
    const cloud =
      project === null || !this.options.cloud
        ? undefined
        : (mark ?? this.mark ?? { etag: this.options.cloud.etagOf(project), holds: false });
    const text = this.written?.doc === doc ? this.written.text : saveDocument(doc);
    try {
      const outcome = await this.store.write(
        {
          id,
          name: typeof name === 'string' ? name : '',
          text,
          updatedAt: new Date().toISOString(),
          storage: this.storage,
          edited: this.unsaved(),
          ...(cloud ? { cloud } : {}),
        },
        this.base,
      );
      if (!outcome.ok) {
        this.dirty = true;
        this.stop();
        return false;
      }
      this.base = outcome.revision;
      this.recorded = key;
      this.mark = cloud ?? null;
      this.written = { doc, text };
      this.options.onWritten?.(id, outcome.revision);
      return true;
    } catch (e) {
      this.setStatus({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      return false;
    }
  }

  private setStatus(status: AutosaveStatus): void {
    this.status = status;
    for (const listener of this.listeners) listener(status);
  }
}
