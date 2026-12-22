/**
 * How a tab hears that another tab of this browser wrote its working-copy
 * record, before its user does more work: each write is told on a
 * BroadcastChannel, and the record is read again when the tab comes back
 * into view, for a write it did not hear of. Hearing is only a warning; the
 * write's own check (`WorkingCopyStore.write`) is what keeps a tab from
 * writing over another's work.
 */
import type { Autosave } from './autosave';

/** The channel the tabs of this browser tell their writes on. */
export const WORKING_COPY_CHANNEL = 'tweakcad-documents-v2';

interface Written {
  id: string;
  revision: number;
}

function isWritten(data: unknown): data is Written {
  const d = data as Partial<Written> | null;
  return typeof d?.id === 'string' && typeof d.revision === 'number';
}

export interface OtherTabs {
  /** Tells the other tabs that this one wrote revision `revision` of record `id`. */
  tell(id: string, revision: number): void;
  /** Has `autosave` hear the other tabs' writes and check the record when the tab shows again; returns the stop function. */
  attach(autosave: Autosave): () => void;
}

export function otherTabs(): OtherTabs {
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(WORKING_COPY_CHANNEL);
  return {
    tell(id, revision) {
      channel?.postMessage({ id, revision } satisfies Written);
    },
    attach(autosave) {
      const heard = (e: MessageEvent) => {
        if (isWritten(e.data)) autosave.observe(e.data.id, e.data.revision);
      };
      const shown = () => {
        if (document.visibilityState === 'visible') void autosave.check();
      };
      const focused = () => void autosave.check();
      channel?.addEventListener('message', heard);
      document.addEventListener('visibilitychange', shown);
      window.addEventListener('focus', focused);
      return () => {
        channel?.removeEventListener('message', heard);
        channel?.close();
        document.removeEventListener('visibilitychange', shown);
        window.removeEventListener('focus', focused);
      };
    },
  };
}
