/**
 * LoftDialog - Inline panel overlay on the viewport for the loft operation.
 *
 * Multi-profile picker: profiles are click-selected across visible sketches
 * (parent renders one SketchViewer in picker mode per visible sketch). The
 * dialog itself just shows the ordered list and the boolean toggles.
 */

import { useEffect, useCallback, useState } from 'react';
import { X } from 'lucide-react';
// Reuse the existing Pattern icon as a placeholder until a proper Loft glyph
// lands in cadIcons.tsx — same pattern as Revolve reused the existing icon.
import { PatternIcon } from '../icons/cadIcons.tsx';
import { PanelHeader } from './PanelHeader.tsx';
import { T } from '../app/theme/tokens';
import { H } from '../app/theme/hues';

// ---- Types ----

export type LoftOperation = 'newBody' | 'join' | 'cut';

/** Per-row info shown in the picked-profiles list. */
export interface LoftDialogProfileEntry {
  /** Stable key for React + remove-by-key. */
  key: string;
  /** "Sketch 1: rect_base" — human-readable. */
  label: string;
}

/** A body the user can pick as the target for join / cut. */
export interface LoftAvailableBody {
  /** Stringified BodyId. */
  id: string;
  /** Display label, e.g. "Body 1 (Extrude 1)". */
  label: string;
}

export interface LoftDialogResult {
  operation: LoftOperation;
  ruled: boolean;
  closed: boolean;
  /** Picked target body for join / cut. Undefined means no pick. */
  targetBodyId?: string;
}

interface LoftDialogProps {
  /** Ordered profiles in click order; rendered as a removable list. */
  profiles: LoftDialogProfileEntry[];
  /** Remove a profile by its key (raised from a row's X button). */
  onRemoveProfile: (key: string) => void;
  /** Bodies currently in the part — populates the target-body picker. */
  availableBodies?: LoftAvailableBody[] | undefined;
  /** Initial values when editing an existing loft (currently unused; for parity with ExtrudeDialog). */
  initialValues?: { operation?: LoftOperation; ruled?: boolean; closed?: boolean } | undefined;
  onConfirm: (result: LoftDialogResult) => void;
  onCancel: () => void;
}

const MIN_PROFILES = 2;

// ---- Component ----

export function LoftDialog({
  profiles,
  onRemoveProfile,
  availableBodies,
  initialValues,
  onConfirm,
  onCancel,
}: LoftDialogProps) {
  const [operation, setOperation] = useState<LoftOperation>(initialValues?.operation ?? 'newBody');
  const [ruled, setRuled] = useState<boolean>(initialValues?.ruled ?? false);
  const [closed, setClosed] = useState<boolean>(initialValues?.closed ?? false);
  const [targetBodyId, setTargetBodyId] = useState('');
  const showTargetBodyPicker = operation !== 'newBody' && (availableBodies?.length ?? 0) > 0;

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onCancel]);

  const handleConfirm = useCallback(() => {
    if (profiles.length < MIN_PROFILES) return;
    onConfirm({
      operation,
      ruled,
      closed,
      ...(showTargetBodyPicker && targetBodyId ? { targetBodyId } : {}),
    });
  }, [profiles.length, operation, ruled, closed, showTargetBodyPicker, targetBodyId, onConfirm]);

  const canConfirm = profiles.length >= MIN_PROFILES;

  return (
    <div style={styles.overlay}>
      <div style={styles.panel}>
        <PanelHeader
          title="Loft"
          icon={<PatternIcon size={14} color={H.yellow} />}
          onClose={onCancel}
          closeTitle="Cancel (Esc)"
        />

        <div style={styles.section}>
          <div style={styles.sectionLabel}>
            Profiles {canConfirm ? `(${profiles.length})` : `(need ${MIN_PROFILES - profiles.length} more)`}
          </div>
          <div style={styles.profileList}>
            {profiles.length === 0 && <div style={styles.emptyHint}>Click profiles in the viewport in order...</div>}
            {profiles.map((p, idx) => (
              <div key={p.key} style={styles.profileRow}>
                <span style={styles.profileIndex}>{idx + 1}</span>
                <span style={styles.profileLabel}>{p.label}</span>
                <button
                  type="button"
                  style={styles.profileRemove}
                  onClick={() => onRemoveProfile(p.key)}
                  title="Remove from loft"
                  onMouseEnter={(e) => {
                    (e.currentTarget as HTMLButtonElement).style.color = T.danger;
                  }}
                  onMouseLeave={(e) => {
                    (e.currentTarget as HTMLButtonElement).style.color = T.textMuted;
                  }}
                >
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
        </div>

        <div style={styles.row}>
          <label style={styles.checkboxRow}>
            <input type="checkbox" checked={ruled} onChange={(e) => setRuled(e.target.checked)} />
            <span style={styles.checkboxLabel}>Ruled (straight segments)</span>
          </label>
        </div>

        <div style={styles.row}>
          <label style={styles.checkboxRow}>
            <input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} />
            <span style={styles.checkboxLabel}>Closed loop</span>
          </label>
        </div>

        <div style={styles.row}>
          <span style={styles.label}>Op</span>
          <div style={styles.toggleGroup}>
            <ToggleButton active={operation === 'newBody'} onClick={() => setOperation('newBody')} label="New" />
            <ToggleButton active={operation === 'join'} onClick={() => setOperation('join')} label="Join" />
            <ToggleButton active={operation === 'cut'} onClick={() => setOperation('cut')} label="Cut" />
          </div>
        </div>

        {showTargetBodyPicker && (
          <div style={styles.row}>
            <span style={styles.label}>Target</span>
            <select value={targetBodyId} onChange={(e) => setTargetBodyId(e.target.value)} style={styles.select}>
              <option value="">Auto</option>
              {availableBodies!.map((body) => (
                <option key={body.id} value={body.id}>
                  {body.label}
                </option>
              ))}
            </select>
          </div>
        )}

        <div style={styles.actions}>
          <button
            style={styles.cancelBtn}
            onClick={onCancel}
            onMouseEnter={(e) => {
              (e.currentTarget as HTMLButtonElement).style.background = T.surface4;
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLButtonElement).style.background = T.surface3;
            }}
          >
            Cancel
          </button>
          <button
            style={{
              ...styles.okBtn,
              opacity: canConfirm ? 1 : 0.5,
              cursor: canConfirm ? 'pointer' : 'not-allowed',
            }}
            onClick={handleConfirm}
            disabled={!canConfirm}
            onMouseEnter={(e) => {
              if (canConfirm) (e.currentTarget as HTMLButtonElement).style.background = H.yellowDeep;
            }}
            onMouseLeave={(e) => {
              if (canConfirm) (e.currentTarget as HTMLButtonElement).style.background = H.yellow;
            }}
            title={canConfirm ? 'Build loft' : `Pick at least ${MIN_PROFILES} profiles to enable`}
          >
            OK
          </button>
        </div>
      </div>
    </div>
  );
}

// ---- Sub-components ----

function ToggleButton({ active, onClick, label }: { active: boolean; onClick: () => void; label: string }) {
  return (
    <button
      style={{
        ...styles.toggleBtn,
        background: active ? T.warningSoft : T.surface2,
        color: active ? H.yellowDeep : T.textTertiary,
        borderColor: active ? H.yellowLight : T.border,
        fontWeight: active ? 600 : 400,
      }}
      onClick={onClick}
      title={label}
      onMouseEnter={(e) => {
        if (!active) (e.currentTarget as HTMLButtonElement).style.background = T.surface4;
      }}
      onMouseLeave={(e) => {
        (e.currentTarget as HTMLButtonElement).style.background = active ? T.warningSoft : T.surface2;
      }}
    >
      {label}
    </button>
  );
}

// ---- Styles ----

const styles: Record<string, React.CSSProperties> = {
  overlay: {
    position: 'absolute',
    top: 12,
    right: 12,
    zIndex: 50,
    pointerEvents: 'auto',
  },
  panel: {
    background: T.surface,
    border: `1px solid ${T.borderStrong}`,
    borderRadius: 10,
    boxShadow: `0 4px 20px ${T.shadow}`,
    width: 300,
    padding: 0,
    overflow: 'hidden',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '10px 12px',
    borderBottom: `1px solid ${T.borderSubtle}`,
    background: T.surface2,
  },
  headerTitle: {
    flex: 1,
    fontSize: 13,
    fontWeight: 600,
    color: T.text,
  },
  closeBtn: {
    width: 24,
    height: 24,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    border: 'none',
    background: 'transparent',
    borderRadius: 4,
    color: T.textMuted,
    cursor: 'pointer',
    padding: 0,
    transition: 'background 0.1s',
  },
  section: {
    padding: '10px 12px',
    borderBottom: `1px solid ${T.borderSubtle}`,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: 600,
    color: T.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.3,
    marginBottom: 6,
  },
  profileList: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    maxHeight: 140,
    overflowY: 'auto',
  },
  emptyHint: {
    fontSize: 11,
    color: T.textDisabled,
    fontStyle: 'italic',
    padding: '4px 0',
  },
  profileRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '4px 6px',
    background: T.surface2,
    border: `1px solid ${T.borderSubtle}`,
    borderRadius: 4,
  },
  profileIndex: {
    width: 16,
    height: 16,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: T.warningSoft,
    color: H.yellowDeep,
    borderRadius: 4,
    fontSize: 10,
    fontWeight: 700,
    flexShrink: 0,
  },
  profileLabel: {
    flex: 1,
    fontSize: 12,
    color: T.text,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  profileRemove: {
    width: 18,
    height: 18,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    border: 'none',
    background: 'transparent',
    color: T.textMuted,
    cursor: 'pointer',
    borderRadius: 3,
    padding: 0,
    transition: 'color 0.1s',
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '6px 12px',
    gap: 8,
  },
  select: {
    flex: 1,
    height: 28,
    padding: '0 6px',
    border: `1px solid ${T.borderStrong}`,
    borderRadius: 5,
    fontSize: 12,
    background: T.surface,
    color: T.text,
    outline: 'none',
    cursor: 'pointer',
  },
  label: {
    fontSize: 11,
    fontWeight: 600,
    color: T.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.3,
    flexShrink: 0,
    minWidth: 56,
  },
  checkboxRow: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
    cursor: 'pointer',
    fontSize: 12,
    color: T.text,
    width: '100%',
  },
  checkboxLabel: {
    fontSize: 12,
    color: T.text,
  },
  toggleGroup: {
    display: 'flex',
    gap: 2,
    flex: 1,
    justifyContent: 'flex-end',
  },
  toggleBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    height: 26,
    padding: '0 10px',
    border: `1px solid ${T.border}`,
    borderRadius: 4,
    cursor: 'pointer',
    fontSize: 11,
    fontWeight: 400,
    color: T.textTertiary,
    background: T.surface2,
    transition: 'background 0.1s, color 0.1s',
    whiteSpace: 'nowrap',
  },
  actions: {
    display: 'flex',
    gap: 8,
    padding: '8px 12px 12px',
    justifyContent: 'flex-end',
    borderTop: `1px solid ${T.borderSubtle}`,
  },
  cancelBtn: {
    height: 30,
    padding: '0 14px',
    border: `1px solid ${T.borderStrong}`,
    borderRadius: 5,
    background: T.surface3,
    color: T.textSecondary,
    cursor: 'pointer',
    fontSize: 12,
    fontWeight: 500,
    transition: 'background 0.1s',
  },
  okBtn: {
    height: 30,
    padding: '0 20px',
    border: 'none',
    borderRadius: 5,
    background: H.yellow,
    color: T.onAccent,
    fontSize: 12,
    fontWeight: 600,
    transition: 'background 0.1s, opacity 0.1s',
  },
};
