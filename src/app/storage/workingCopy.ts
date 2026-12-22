/**
 * The working copy of open documents in this browser, in IndexedDB, so a
 * reload or a crash comes back to the work. Documents are kept as their
 * canonical text, which reloads byte for byte. The database holds version-2
 * documents only, under a name no other store uses.
 */

export const WORKING_COPY_DB = 'tweakcad-documents-v2';
const STORE = 'documents';

/**
 * Where the document came from, so a restored copy can say so. The file
 * handle is not kept. A cloud project's copy is the record `cloudRecordId`
 * names, one per project.
 */
export type StorageSnapshot =
  { kind: 'unsaved' } | { kind: 'disk'; filename: string } | { kind: 'cloud'; projectId: string; name: string };

/** The working-copy record of cloud project `projectId`. */
export function cloudRecordId(projectId: string): string {
  return `cloud-${projectId}`;
}

/** Whether record `id` is a cloud project's copy. */
export function isCloudRecord(id: string | null): boolean {
  return id !== null && id.startsWith('cloud-');
}

export interface WorkingCopyRecord {
  id: string;
  name: string;
  /** The document as `saveDocument` writes it. */
  text: string;
  /** ISO time of the write. */
  updatedAt: string;
  storage: StorageSnapshot;
  /**
   * Whether the text holds changes Save has not written to the document's
   * file or project. Absent in records written before it was kept: taken as
   * changed.
   */
  edited?: boolean;
  /**
   * How many times the record was written, so a tab can tell another wrote
   * it since. Absent in records written before it was kept: taken as 0.
   */
  revision?: number;
  /**
   * On a cloud project's record, where its text stands against the cloud.
   * Absent on other records, and on records written before it was kept:
   * the cloud is taken to hold the text.
   */
  cloud?: CloudMark;
}

/** Where a cloud project's record stands against the cloud. */
export interface CloudMark {
  /** The etag of the project's live document the text builds on: what the next save of it says it replaces. */
  etag: string | null;
  /** Whether the cloud holds the text: the write of it reached the cloud. */
  holds: boolean;
}

/** Whether `record` holds work its cloud project does not have, because its last write did not reach the cloud. */
export function aheadOfCloud(
  record: WorkingCopyRecord | undefined,
): record is WorkingCopyRecord & { cloud: CloudMark } {
  return record?.cloud?.holds === false;
}

/** The revision of `record` as a write is checked against it, or null for no record. */
export function revisionOf(record: WorkingCopyRecord | undefined): number | null {
  return record ? (record.revision ?? 0) : null;
}

/**
 * The revision a write based on revision `base` (null: the writer knows of no
 * record) gives the record, or null when the stored record moved on from
 * `base`: another tab wrote it, and this write would replace that work. With
 * no record stored there is nothing to replace.
 */
export function nextRevision(stored: WorkingCopyRecord | undefined, base: number | null): number | null {
  if (!stored) return (base ?? 0) + 1;
  const at = revisionOf(stored);
  return base !== null && at === base ? base + 1 : null;
}

/** A write's outcome: the record's new revision, or the record another tab wrote since the base. */
export type WriteOutcome = { ok: true; revision: number } | { ok: false; current: WorkingCopyRecord };

export interface WorkingCopyStore {
  /**
   * Writes `record` when the stored one is still at revision `base`
   * (`nextRevision`), checked and written in one step, so two tabs cannot
   * both write over the same revision.
   */
  write(record: Omit<WorkingCopyRecord, 'revision'>, base: number | null): Promise<WriteOutcome>;
  get(id: string): Promise<WorkingCopyRecord | undefined>;
  mostRecent(): Promise<WorkingCopyRecord | undefined>;
  clearAll(): Promise<void>;
}

/** The newest of `records`, by write time. */
export function newest(records: readonly WorkingCopyRecord[]): WorkingCopyRecord | undefined {
  return records.reduce<WorkingCopyRecord | undefined>((a, b) => (!a || b.updatedAt > a.updatedAt ? b : a), undefined);
}

/** An in-memory store, for tests and for browsers without IndexedDB. */
export class MemoryWorkingCopy implements WorkingCopyStore {
  readonly records = new Map<string, WorkingCopyRecord>();

  write(record: Omit<WorkingCopyRecord, 'revision'>, base: number | null): Promise<WriteOutcome> {
    const stored = this.records.get(record.id);
    const revision = nextRevision(stored, base);
    if (revision === null) return Promise.resolve({ ok: false, current: structuredClone(stored as WorkingCopyRecord) });
    this.records.set(record.id, structuredClone({ ...record, revision }));
    return Promise.resolve({ ok: true, revision });
  }

  get(id: string): Promise<WorkingCopyRecord | undefined> {
    const r = this.records.get(id);
    return Promise.resolve(r && structuredClone(r));
  }

  mostRecent(): Promise<WorkingCopyRecord | undefined> {
    return Promise.resolve(newest([...this.records.values()]));
  }

  clearAll(): Promise<void> {
    this.records.clear();
    return Promise.resolve();
  }
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

export class IndexedDbWorkingCopy implements WorkingCopyStore {
  private db: Promise<IDBDatabase> | null = null;

  constructor(private readonly name = WORKING_COPY_DB) {}

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(this.name, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    }).catch((e: unknown) => {
      this.db = null;
      throw e;
    });
    return this.db;
  }

  private async store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
    return (await this.open()).transaction(STORE, mode).objectStore(STORE);
  }

  /** The read and the write share one transaction, which no other tab's write can come between; it reports once committed. */
  async write(record: Omit<WorkingCopyRecord, 'revision'>, base: number | null): Promise<WriteOutcome> {
    const tx = (await this.open()).transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    return new Promise<WriteOutcome>((resolve, reject) => {
      let outcome: WriteOutcome | null = null;
      const read = store.get(record.id);
      read.onsuccess = () => {
        const stored = read.result as WorkingCopyRecord | undefined;
        const revision = nextRevision(stored, base);
        if (revision === null) {
          outcome = { ok: false, current: stored as WorkingCopyRecord };
          return;
        }
        outcome = { ok: true, revision };
        store.put({ ...record, revision });
      };
      tx.oncomplete = () => resolve(outcome as WriteOutcome);
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'));
    });
  }

  async get(id: string): Promise<WorkingCopyRecord | undefined> {
    return (await request((await this.store('readonly')).get(id))) as WorkingCopyRecord | undefined;
  }

  async mostRecent(): Promise<WorkingCopyRecord | undefined> {
    return newest((await request((await this.store('readonly')).getAll())) as WorkingCopyRecord[]);
  }

  async clearAll(): Promise<void> {
    await request((await this.store('readwrite')).clear());
  }
}

/** IndexedDB where the browser has it, otherwise memory (the copy then lasts the session). */
export function defaultWorkingCopy(): WorkingCopyStore {
  return typeof indexedDB === 'undefined' ? new MemoryWorkingCopy() : new IndexedDbWorkingCopy();
}
