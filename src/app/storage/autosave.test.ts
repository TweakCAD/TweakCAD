import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Editor, seededIds } from '@tweakcad/editor';
import { newDocument } from '../document';
import { Autosave, TAB_CONFLICT_STATUS } from './autosave';
import { resolveBoot } from './boot';
import { CloudConflictError, CloudProjects } from './cloud';
import { FakeSite } from './fakeSite';
import { bootDocument, DocumentSession, TAB_CONFLICT_MESSAGE, type BootResult, type DiskApi } from './session';
import { MemoryWorkingCopy, cloudRecordId, nextRevision, type WorkingCopyRecord } from './workingCopy';

const ids = seededIds(63);
const name = () => 'Untitled';

/** A disk of named files; handles stand for paths. */
class FakeDisk implements DiskApi {
  readonly files = new Map<string, string>();
  openFileFromDisk() {
    return Promise.resolve(null);
  }
  writeToHandle(handle: FileSystemFileHandle, text: string) {
    this.files.set(handle.name, text);
    return Promise.resolve({ handle, filename: handle.name });
  }
  saveFileAs(text: string, suggested: string) {
    this.files.set(suggested, text);
    return Promise.resolve({ handle: { kind: 'file', name: suggested } as FileSystemFileHandle, filename: suggested });
  }
}

const nameOf = (editor: Editor) => (editor.document.metadata as { name: string }).name;
const nameIn = (record: WorkingCopyRecord | undefined) => record?.name;

/** A tab: what boot opens, and the editor, autosave and session on it, wired as `bootApp` wires them. */
function tabOn(store: MemoryWorkingCopy, boot: BootResult, o: { cloud?: CloudProjects; mints?: string[] } = {}) {
  const editor = new Editor(boot.doc);
  const mints = [...(o.mints ?? [])];
  const written: [string, number][] = [];
  const autosave = new Autosave(
    editor,
    store,
    boot.localId,
    boot.storage,
    {
      debounceMs: 10,
      mintId: () => mints.shift() ?? 'doc_minted',
      onWritten: (id, revision) => written.push([id, revision]),
      cloud: o.cloud ?? null,
      isConflict: (e) => e instanceof CloudConflictError,
    },
    boot.session.kind === 'cloud' ? boot.session.projectId : null,
    boot.revision,
  );
  const stop = autosave.attach();
  if (boot.unsent) autosave.changed(true);
  const disk = new FakeDisk();
  const session = new DocumentSession({
    editor,
    disk,
    autosave,
    ids,
    newName: name,
    storage: boot.session,
    ...(boot.edited ? { edited: true } : {}),
    cloud: o.cloud ?? null,
  });
  return { editor, autosave, session, disk, written, stop };
}

/** A tab opened on the address `?local=<id>`, or with no address. */
async function tab(store: MemoryWorkingCopy, localId: string | null, mint?: string) {
  const boot = await bootDocument({ workingCopy: store, localId, reset: false, ids, name });
  return tabOn(store, boot, mint ? { mints: [mint] } : {});
}

describe('nextRevision', () => {
  const record = (revision?: number): WorkingCopyRecord => ({
    id: 'doc_a',
    name: 'a',
    text: '',
    updatedAt: '',
    storage: { kind: 'unsaved' },
    ...(revision === undefined ? {} : { revision }),
  });

  it('advances the revision the write was based on, and refuses one another tab moved on from', () => {
    expect(nextRevision(undefined, null)).toBe(1);
    expect(nextRevision(record(3), 3)).toBe(4);
    expect(nextRevision(record(4), 3)).toBeNull();
    // A record the writer knew nothing of is another tab's.
    expect(nextRevision(record(1), null)).toBeNull();
    // A record written before revisions were kept is at revision 0.
    expect(nextRevision(record(), 0)).toBe(1);
    expect(nextRevision(record(), null)).toBeNull();
    // With the record gone there is nothing to write over.
    expect(nextRevision(undefined, 5)).toBe(6);
  });
});

describe('two tabs on one browser document', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Tab A makes a document and saves it; tab B opens its address. Both are at revision 1. */
  async function twoTabs() {
    const store = new MemoryWorkingCopy();
    const a = await tab(store, null, 'doc_1');
    a.editor.dispatch({ type: 'renameDocument', name: 'Box' });
    await vi.advanceTimersByTimeAsync(20);
    expect(store.records.get('doc_1')?.revision).toBe(1);
    const b = await tab(store, 'doc_1', 'doc_2');
    expect(nameOf(b.editor)).toBe('Box');
    return { store, a, b };
  }

  it("refuses the later tab's write: it stops saving and says so, and the record keeps the other tab's work", async () => {
    const { store, a, b } = await twoTabs();
    b.editor.dispatch({ type: 'renameDocument', name: 'Box + Fillet' });
    await vi.advanceTimersByTimeAsync(20);
    expect(store.records.get('doc_1')).toMatchObject({ name: 'Box + Fillet', revision: 2 });
    expect(b.written).toEqual([['doc_1', 2]]);

    a.editor.dispatch({ type: 'renameDocument', name: 'Box + Chamfer' });
    await vi.advanceTimersByTimeAsync(20);
    expect(a.autosave.getStatus()).toEqual({ kind: 'conflict', elsewhere: 'tab', message: TAB_CONFLICT_STATUS });
    expect(nameIn(store.records.get('doc_1'))).toBe('Box + Fillet');
    // Later edits and flushes write nothing until the user chooses.
    a.editor.dispatch({ type: 'renameDocument', name: 'Box + Chamfer 2' });
    await vi.advanceTimersByTimeAsync(20);
    await a.autosave.flushNow();
    expect(store.records.get('doc_1')).toMatchObject({ name: 'Box + Fillet', revision: 2 });
    expect(a.written).toEqual([['doc_1', 1]]);
    // A reload opens the work that was kept.
    const reopened = await tab(store, 'doc_1');
    expect(nameOf(reopened.editor)).toBe('Box + Fillet');
  });

  it("hears the other tab's write on the channel before its user edits", async () => {
    const { a, b } = await twoTabs();
    b.editor.dispatch({ type: 'renameDocument', name: 'Box + Fillet' });
    await vi.advanceTimersByTimeAsync(20);
    // Its own revision, an older one or another record's are no news.
    a.autosave.observe('doc_1', 1);
    a.autosave.observe('doc_9', 7);
    expect(a.autosave.stopped).toBe(false);
    a.autosave.observe('doc_1', 2);
    expect(a.autosave.getStatus()).toMatchObject({ kind: 'conflict', elsewhere: 'tab' });
    // Nothing of this tab's is waiting: opening the other version loses nothing.
    expect(a.autosave.unwritten).toBe(false);
  });

  it('checks the record when the tab shows again, and finds nothing when this tab wrote last', async () => {
    const { a, b } = await twoTabs();
    await a.autosave.check();
    expect(a.autosave.stopped).toBe(false);
    b.editor.dispatch({ type: 'renameDocument', name: 'Box + Fillet' });
    await vi.advanceTimersByTimeAsync(20);
    await b.autosave.check();
    expect(b.autosave.getStatus().kind).toBe('saved');
    await a.autosave.check();
    expect(a.autosave.stopped).toBe(true);
    expect(a.autosave.getStatus()).toMatchObject({ kind: 'conflict', elsewhere: 'tab' });
  });

  it("opens the other tab's version in place of this one, which then saves on top of it", async () => {
    const { store, a, b } = await twoTabs();
    b.editor.dispatch({ type: 'renameDocument', name: 'Box + Fillet' });
    await vi.advanceTimersByTimeAsync(20);
    a.editor.dispatch({ type: 'renameDocument', name: 'Box + Chamfer' });
    await vi.advanceTimersByTimeAsync(20);
    expect(a.autosave.stopped).toBe(true);
    // The chamfer was never written: opening the other version drops it, which the banner asks about first.
    expect(a.autosave.unwritten).toBe(true);

    expect(await a.session.openOtherVersion()).toEqual({ ok: true });
    expect(a.autosave.unwritten).toBe(false);
    expect(nameOf(a.editor)).toBe('Box + Fillet');
    expect(a.autosave.getStatus().kind).toBe('idle');
    expect(a.autosave.recordId).toBe('doc_1');
    // Opening it wrote nothing; the next edit is written over the other tab's revision.
    expect(store.records.get('doc_1')?.revision).toBe(2);
    a.editor.dispatch({ type: 'renameDocument', name: 'Box + Fillet + Chamfer' });
    await vi.advanceTimersByTimeAsync(20);
    expect(store.records.get('doc_1')).toMatchObject({ name: 'Box + Fillet + Chamfer', revision: 3 });
    // And now the other tab is the one behind.
    b.editor.dispatch({ type: 'renameDocument', name: 'late' });
    await vi.advanceTimersByTimeAsync(20);
    expect(b.autosave.getStatus()).toMatchObject({ kind: 'conflict', elsewhere: 'tab' });
    expect(nameIn(store.records.get('doc_1'))).toBe('Box + Fillet + Chamfer');
  });

  it("opens the other tab's version from one read of the record, so a write landing after that read is refused, not replaced", async () => {
    const { store, a, b } = await twoTabs();
    b.editor.dispatch({ type: 'renameDocument', name: 'Box + Fillet' });
    await vi.advanceTimersByTimeAsync(20);
    a.editor.dispatch({ type: 'renameDocument', name: 'Box + Chamfer' });
    await vi.advanceTimersByTimeAsync(20);
    expect(a.autosave.stopped).toBe(true);
    // Tab B writes again just after tab A reads the record to open it.
    const get = store.get.bind(store);
    vi.spyOn(store, 'get').mockImplementationOnce(async (id) => {
      const read = await get(id);
      b.editor.dispatch({ type: 'renameDocument', name: 'Box + Fillet 2' });
      await b.autosave.flushNow();
      return read;
    });
    expect(await a.session.openOtherVersion()).toEqual({ ok: true });
    expect(nameOf(a.editor)).toBe('Box + Fillet');
    expect(store.records.get('doc_1')).toMatchObject({ name: 'Box + Fillet 2', revision: 3 });
    // Tab A holds revision 2's text at revision 2, so its next write is refused.
    a.editor.dispatch({ type: 'renameDocument', name: 'Box + Fillet + A' });
    await vi.advanceTimersByTimeAsync(20);
    expect(a.autosave.getStatus()).toMatchObject({ kind: 'conflict', elsewhere: 'tab' });
    expect(nameIn(store.records.get('doc_1'))).toBe('Box + Fillet 2');
  });

  it("keeps this tab's version as a separate document, leaving the other tab's record as it was", async () => {
    const { store, a, b } = await twoTabs();
    b.editor.dispatch({ type: 'renameDocument', name: 'Box + Fillet' });
    await vi.advanceTimersByTimeAsync(20);
    a.editor.dispatch({ type: 'renameDocument', name: 'Box + Chamfer' });
    await vi.advanceTimersByTimeAsync(20);

    expect(await a.session.keepAsCopy()).toEqual({ ok: true });
    // The copy's record is the one minted for it.
    const copyId = a.autosave.recordId;
    expect(copyId).toBe('doc_minted');
    expect(store.records.get('doc_minted')).toMatchObject({
      name: 'Box + Chamfer',
      revision: 1,
      storage: { kind: 'unsaved' },
    });
    expect(store.records.get('doc_1')).toMatchObject({ name: 'Box + Fillet', revision: 2 });
    expect(a.session.storage).toEqual({ kind: 'unsaved' });
    expect(a.autosave.getStatus().kind).toBe('saved');
    // Both tabs go on saving, each to its own record.
    b.editor.dispatch({ type: 'renameDocument', name: 'Box + Fillet 2' });
    a.editor.dispatch({ type: 'renameDocument', name: 'Box + Chamfer 2' });
    await vi.advanceTimersByTimeAsync(20);
    expect(nameIn(store.records.get('doc_1'))).toBe('Box + Fillet 2');
    expect(nameIn(store.records.get('doc_minted'))).toBe('Box + Chamfer 2');
  });

  it("writes Save to a file from the tab behind, and still leaves the record to the other tab's work", async () => {
    const { store, a, b } = await twoTabs();
    b.editor.dispatch({ type: 'renameDocument', name: 'Box + Fillet' });
    await vi.advanceTimersByTimeAsync(20);
    a.editor.dispatch({ type: 'renameDocument', name: 'Box + Chamfer' });
    await vi.advanceTimersByTimeAsync(20);
    expect(await a.session.save()).toEqual({ ok: true });
    expect([...a.disk.files.values()]).toEqual([a.editor.save()]);
    await a.autosave.flushNow();
    expect(store.records.get('doc_1')).toMatchObject({
      name: 'Box + Fillet',
      revision: 2,
      storage: { kind: 'unsaved' },
    });
    expect(a.autosave.getStatus()).toMatchObject({ kind: 'conflict', elsewhere: 'tab' });
  });

  it('opens and saves a record written before revisions were kept, and two tabs on it still cannot both write', async () => {
    const store = new MemoryWorkingCopy();
    store.records.set('doc_old', {
      id: 'doc_old',
      name: 'Old',
      text: new Editor(newDocument({ ids, name: 'Old' })).save(),
      updatedAt: '2026-11-06T10:00:00.000Z',
      storage: { kind: 'unsaved' },
    });
    const a = await tab(store, 'doc_old');
    const b = await tab(store, 'doc_old');
    expect(nameOf(a.editor)).toBe('Old');
    a.editor.dispatch({ type: 'renameDocument', name: 'Old, edited in A' });
    await vi.advanceTimersByTimeAsync(20);
    expect(store.records.get('doc_old')).toMatchObject({ name: 'Old, edited in A', revision: 1 });
    b.editor.dispatch({ type: 'renameDocument', name: 'Old, edited in B' });
    await vi.advanceTimersByTimeAsync(20);
    expect(b.autosave.getStatus()).toMatchObject({ kind: 'conflict', elsewhere: 'tab' });
    expect(nameIn(store.records.get('doc_old'))).toBe('Old, edited in A');
  });

  it("writes a browser document's last edit when the tab goes away, without waiting for the delay", async () => {
    const { store, a } = await twoTabs();
    expect(a.autosave.pending).toBe(false);
    a.editor.dispatch({ type: 'renameDocument', name: 'Box + Fillet' });
    // Leaving now asks first: the edit is not in the record yet.
    expect(a.autosave.pending).toBe(true);
    // Hidden or closed straight after the edit: no timer runs.
    await a.session.endOfSession();
    expect(a.autosave.pending).toBe(false);
    expect(store.records.get('doc_1')).toMatchObject({ name: 'Box + Fillet', revision: 2 });
    const reopened = await tab(store, 'doc_1');
    expect(nameOf(reopened.editor)).toBe('Box + Fillet');
  });

  it('writes nothing over a newer version from another tab when a tab behind goes away', async () => {
    const { store, a, b } = await twoTabs();
    b.editor.dispatch({ type: 'renameDocument', name: 'Box + Fillet' });
    await b.session.endOfSession();
    a.editor.dispatch({ type: 'renameDocument', name: 'Box + Chamfer' });
    await a.session.endOfSession();
    expect(store.records.get('doc_1')).toMatchObject({ name: 'Box + Fillet', revision: 2 });
    expect(a.autosave.getStatus()).toMatchObject({ kind: 'conflict', elsewhere: 'tab' });
    // The refused edit is still not written anywhere, so leaving still asks first.
    expect(a.autosave.pending).toBe(true);
  });

  it('reopens the record a closed tab left, with no address, and saves on from it', async () => {
    const { store, a } = await twoTabs();
    a.stop();
    const c = await tab(store, null);
    expect(c.autosave.recordId).toBe('doc_1');
    c.editor.dispatch({ type: 'renameDocument', name: 'Recovered' });
    await vi.advanceTimersByTimeAsync(20);
    expect(c.autosave.getStatus().kind).toBe('saved');
    expect(store.records.get('doc_1')).toMatchObject({ name: 'Recovered', revision: 2 });
  });
});

describe('two tabs on one cloud project', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function cloudTab(api: FakeSite, store: MemoryWorkingCopy, projectId: string) {
    const cloud = new CloudProjects(api);
    const outcome = await resolveBoot({
      workingCopy: store,
      localId: null,
      projectId,
      reset: false,
      ids,
      name,
      saas: { reachable: true, signedIn: true },
      offlineChosen: false,
      cloud,
    });
    if (outcome.kind !== 'document') throw new Error(outcome.kind);
    return { ...tabOn(store, outcome.boot, { cloud }), cloud };
  }

  it("stops the tab behind at this browser's copy, before the cloud, and opens the cloud's version on request", async () => {
    const api = new FakeSite();
    const store = new MemoryWorkingCopy();
    const { id } = await new CloudProjects(api).create('Plate');
    const a = await cloudTab(api, store, id);
    a.editor.dispatch({ type: 'renameDocument', name: 'Plate A' });
    await vi.advanceTimersByTimeAsync(20);
    // Written before the cloud, then again to say the cloud has it.
    expect(store.records.get(cloudRecordId(id))).toMatchObject({ revision: 2, cloud: { etag: 'e1', holds: true } });

    const b = await cloudTab(api, store, id);
    expect(nameOf(b.editor)).toBe('Plate A');
    b.editor.dispatch({ type: 'renameDocument', name: 'Plate B' });
    await vi.advanceTimersByTimeAsync(20);
    expect(b.autosave.getStatus().kind).toBe('saved');

    const sent = vi.spyOn(a.cloud, 'save');
    a.editor.dispatch({ type: 'renameDocument', name: 'Plate A2' });
    await vi.advanceTimersByTimeAsync(20);
    expect(a.autosave.getStatus()).toMatchObject({ kind: 'conflict', elsewhere: 'tab' });
    expect(sent).not.toHaveBeenCalled();
    expect(await a.session.save()).toEqual({ ok: false, message: TAB_CONFLICT_MESSAGE });

    expect(await a.session.openOtherVersion()).toEqual({ ok: true });
    expect(nameOf(a.editor)).toBe('Plate B');
    a.editor.dispatch({ type: 'renameDocument', name: 'Plate B + A' });
    await vi.advanceTimersByTimeAsync(20);
    expect(a.autosave.getStatus().kind).toBe('saved');
    expect(loadName(api.projects.get(id)!.text)).toBe('Plate B + A');
  });

  /** Tabs A and B on a project the cloud holds as "Plate A"; tab B then saves "Plate B offline" with the cloud out of reach, and is closed. */
  async function offlineTab() {
    const api = new FakeSite();
    const store = new MemoryWorkingCopy();
    const { id } = await new CloudProjects(api).create('Plate');
    const a = await cloudTab(api, store, id);
    a.editor.dispatch({ type: 'renameDocument', name: 'Plate A' });
    await vi.advanceTimersByTimeAsync(20);
    const b = await cloudTab(api, store, id);
    api.offline = 1;
    b.editor.dispatch({ type: 'renameDocument', name: 'Plate B offline' });
    await vi.advanceTimersByTimeAsync(20);
    expect(b.autosave.getStatus().kind).toBe('offline');
    expect(store.records.get(cloudRecordId(id))).toMatchObject({
      name: 'Plate B offline',
      cloud: { etag: 'e1', holds: false },
    });
    b.stop();
    expect(loadName(api.projects.get(id)!.text)).toBe('Plate A');
    return { api, store, id, a };
  }

  it('opens the work a closed tab kept while the cloud was out of reach, which only the record holds, and sends it on', async () => {
    const { api, store, id, a } = await offlineTab();
    a.editor.dispatch({ type: 'renameDocument', name: 'Plate A2' });
    await vi.advanceTimersByTimeAsync(20);
    expect(a.autosave.getStatus()).toMatchObject({ kind: 'conflict', elsewhere: 'tab' });

    expect(await a.session.openOtherVersion()).toEqual({ ok: true });
    expect(nameOf(a.editor)).toBe('Plate B offline');
    await vi.advanceTimersByTimeAsync(20);
    expect(a.autosave.getStatus().kind).not.toBe('conflict');
    expect(loadName(api.projects.get(id)!.text)).toBe('Plate B offline');
    expect(store.records.get(cloudRecordId(id))).toMatchObject({ name: 'Plate B offline', cloud: { holds: true } });
    a.editor.dispatch({ type: 'renameDocument', name: 'Plate B + A' });
    await vi.advanceTimersByTimeAsync(20);
    expect(loadName(api.projects.get(id)!.text)).toBe('Plate B + A');
  });

  it('sends that work as a change to the version it builds on, and stops at the cloud when the project moved on since', async () => {
    const { api, store, id, a } = await offlineTab();
    const device = new CloudProjects(api);
    const there = await device.open(id);
    await device.save(id, { ...there.doc!, metadata: { ...there.doc!.metadata, name: 'Plate elsewhere' } });
    a.editor.dispatch({ type: 'renameDocument', name: 'Plate A2' });
    await vi.advanceTimersByTimeAsync(20);

    expect(await a.session.openOtherVersion()).toEqual({ ok: true });
    expect(nameOf(a.editor)).toBe('Plate B offline');
    await vi.advanceTimersByTimeAsync(20);
    expect(a.autosave.getStatus()).toMatchObject({ kind: 'conflict', elsewhere: 'cloud' });
    expect(loadName(api.projects.get(id)!.text)).toBe('Plate elsewhere');
    expect(store.records.get(cloudRecordId(id))).toMatchObject({ name: 'Plate B offline', cloud: { holds: false } });
  });

  it('reopens the project on that work, not on the older version the cloud has, and sends it on', async () => {
    const { api, store, id, a } = await offlineTab();
    a.stop();
    const c = await cloudTab(api, store, id);
    expect(nameOf(c.editor)).toBe('Plate B offline');
    await vi.advanceTimersByTimeAsync(20);
    expect(loadName(api.projects.get(id)!.text)).toBe('Plate B offline');
    expect(store.records.get(cloudRecordId(id))).toMatchObject({ cloud: { holds: true } });
  });

  /** Tab A on a project; another device saves "Plate elsewhere", so the cloud refuses tab A's "Plate A2", which only the record holds. */
  async function cloudRefused() {
    const api = new FakeSite();
    const store = new MemoryWorkingCopy();
    const { id } = await new CloudProjects(api).create('Plate');
    const a = await cloudTab(api, store, id);
    a.editor.dispatch({ type: 'renameDocument', name: 'Plate A' });
    await vi.advanceTimersByTimeAsync(20);
    const device = new CloudProjects(api);
    const there = await device.open(id);
    await device.save(id, { ...there.doc!, metadata: { ...there.doc!.metadata, name: 'Plate elsewhere' } });
    a.editor.dispatch({ type: 'renameDocument', name: 'Plate A2' });
    await vi.advanceTimersByTimeAsync(20);
    expect(a.autosave.getStatus()).toMatchObject({ kind: 'conflict', elsewhere: 'cloud' });
    expect(store.records.get(cloudRecordId(id))).toMatchObject({ name: 'Plate A2', cloud: { holds: false } });
    return { api, store, id, a };
  }

  /** The project opened again in a new tab: the cloud's version, which saves with no conflict. */
  async function reopensOnTheCloud(api: FakeSite, store: MemoryWorkingCopy, id: string) {
    const c = await cloudTab(api, store, id);
    expect(nameOf(c.editor)).toBe('Plate elsewhere');
    c.editor.dispatch({ type: 'renameDocument', name: 'Plate elsewhere + C' });
    await vi.advanceTimersByTimeAsync(20);
    expect(c.autosave.getStatus().kind).toBe('saved');
    expect(loadName(api.projects.get(id)!.text)).toBe('Plate elsewhere + C');
  }

  it("writes the cloud's version to the record once it is opened over the refused work, so a reopen opens it too", async () => {
    const { api, store, id, a } = await cloudRefused();
    expect(await a.session.openOtherVersion()).toEqual({ ok: true });
    expect(nameOf(a.editor)).toBe('Plate elsewhere');
    expect(store.records.get(cloudRecordId(id))).toMatchObject({
      name: 'Plate elsewhere',
      cloud: { etag: 'e2', holds: true },
    });
    expect(a.autosave.stopped).toBe(false);
    a.stop();
    await reopensOnTheCloud(api, store, id);
  });

  it("writes the cloud's version to the record once the refused work is kept as a copy, so a reopen opens it", async () => {
    const { api, store, id, a } = await cloudRefused();
    expect(await a.session.keepAsCopy()).toEqual({ ok: true });
    expect(store.records.get('doc_minted')).toMatchObject({ name: 'Plate A2', storage: { kind: 'unsaved' } });
    expect(store.records.get('doc_minted')?.cloud).toBeUndefined();
    expect(store.records.get(cloudRecordId(id))).toMatchObject({
      name: 'Plate elsewhere',
      cloud: { etag: 'e2', holds: true },
    });
    a.stop();
    await reopensOnTheCloud(api, store, id);
  });

  it('leaves the record to another tab that wrote it while the choice was made', async () => {
    const { store, id, a } = await cloudRefused();
    const open = a.cloud.open.bind(a.cloud);
    vi.spyOn(a.cloud, 'open').mockImplementationOnce(async (projectId) => {
      const opened = await open(projectId);
      const record = store.records.get(cloudRecordId(id))!;
      store.records.set(record.id, { ...record, name: 'Plate B', revision: record.revision! + 1 });
      return opened;
    });
    expect(await a.session.openOtherVersion()).toEqual({ ok: true });
    expect(store.records.get(cloudRecordId(id))).toMatchObject({ name: 'Plate B', cloud: { holds: false } });
    expect(a.autosave.getStatus()).toMatchObject({ kind: 'conflict', elsewhere: 'tab' });
  });

  it("reads the record's revision before the project, so a write landing while the project opens is refused, not replaced", async () => {
    const api = new FakeSite();
    const store = new MemoryWorkingCopy();
    const { id } = await new CloudProjects(api).create('Plate');
    const a = await cloudTab(api, store, id);
    a.editor.dispatch({ type: 'renameDocument', name: 'Plate A' });
    await vi.advanceTimersByTimeAsync(20);
    const b = await cloudTab(api, store, id);
    b.editor.dispatch({ type: 'renameDocument', name: 'Plate B' });
    await vi.advanceTimersByTimeAsync(20);
    a.editor.dispatch({ type: 'renameDocument', name: 'Plate A2' });
    await vi.advanceTimersByTimeAsync(20);
    expect(a.autosave.stopped).toBe(true);
    // Tab B saves again once tab A has the project's document, before it takes the record's revision.
    const open = a.cloud.open.bind(a.cloud);
    vi.spyOn(a.cloud, 'open').mockImplementationOnce(async (projectId) => {
      const opened = await open(projectId);
      b.editor.dispatch({ type: 'renameDocument', name: 'Plate B2' });
      await b.autosave.flushNow();
      return opened;
    });
    expect(await a.session.openOtherVersion()).toEqual({ ok: true });
    expect(nameOf(a.editor)).toBe('Plate B');
    a.editor.dispatch({ type: 'renameDocument', name: 'Plate B + A' });
    await vi.advanceTimersByTimeAsync(20);
    expect(a.autosave.getStatus()).toMatchObject({ kind: 'conflict', elsewhere: 'tab' });
    expect(loadName(api.projects.get(id)!.text)).toBe('Plate B2');
    expect(nameIn(store.records.get(cloudRecordId(id)))).toBe('Plate B2');
  });
});

function loadName(text: string | null | undefined): string | undefined {
  if (!text) return undefined;
  return (JSON.parse(text) as { metadata?: { name?: string } }).metadata?.name;
}
