/**
 * The strip shown while this tab's writes are refused because another tab
 * or device saved the document since: what happened, and the two ways on.
 * Opening the other version replaces this tab's; keeping this one makes it
 * a separate document, saved in this browser only.
 */
import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { T } from '../theme/tokens';
import type { Autosave } from './autosave';
import type { DocumentSession, FileOutcome } from './session';

interface ConflictBannerProps {
  autosave: Autosave;
  session: DocumentSession;
  /** Asks before changes of this tab's that the other version lacks are dropped; false keeps them. */
  mayReplace: (elsewhere: 'tab' | 'cloud') => Promise<boolean>;
}

export function ConflictBanner({ autosave, session, mayReplace }: ConflictBannerProps) {
  const [status, setStatus] = useState(autosave.getStatus());
  useEffect(() => autosave.onStatus(setStatus), [autosave]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (status.kind !== 'conflict') return null;
  const tab = status.elsewhere === 'tab';
  const run = (choose: () => Promise<FileOutcome>) => {
    setBusy(true);
    setError(null);
    choose()
      .then((outcome) => {
        if (outcome.ok === false) setError(outcome.message);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };
  // The cloud refused this tab's changes, so its version never has them; another tab's lacks only those not yet written.
  const drops = !tab || autosave.unwritten;
  const openOther = () =>
    run(async () =>
      !drops || (await mayReplace(status.elsewhere)) ? session.openOtherVersion() : { ok: 'cancelled' as const },
    );
  return (
    <div style={styles.bar} role="alert" aria-label="Saved elsewhere">
      <AlertTriangle size={14} color={T.dangerStrong} style={{ flexShrink: 0 }} />
      <span style={styles.text}>
        {tab
          ? status.message
          : 'This project changed somewhere else since you opened it, so the cloud refused the changes made in this tab.'}
      </span>
      {error && <span style={styles.error}>{error}</span>}
      <div style={{ flex: 1 }} />
      <button
        type="button"
        style={{ ...styles.primary, opacity: busy ? 0.6 : 1 }}
        disabled={busy}
        onClick={openOther}
        title={tab ? "Show the other tab's version in place of this one" : 'Show the version the cloud has now'}
      >
        {tab ? 'Open the other version' : 'Open the current version'}
      </button>
      <button
        type="button"
        style={styles.secondary}
        disabled={busy}
        onClick={() => run(() => session.keepAsCopy())}
        title="Keep this tab's version as a separate document, saved in this browser"
      >
        Keep this as a copy
      </button>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  bar: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '6px 12px',
    background: T.dangerSoft,
    borderBottom: `1px solid ${T.danger}`,
    color: T.text,
    fontSize: 12,
  },
  text: { overflow: 'hidden', textOverflow: 'ellipsis' },
  error: { color: T.dangerStrong, marginLeft: 8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  primary: {
    height: 26,
    padding: '0 14px',
    border: 'none',
    borderRadius: 5,
    background: T.accentBright,
    color: T.onAccent,
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  secondary: {
    height: 26,
    padding: '0 12px',
    border: `1px solid ${T.borderStrong}`,
    borderRadius: 5,
    background: T.surface,
    color: T.textSecondary,
    fontSize: 12,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
};
