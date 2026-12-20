/**
 * A placement as typed: a translation (mm) and a rotation (deg) about the
 * X, Y and Z axes the scene shows (about X, then the turned Y, then the
 * turned Z), each axis a field, and a reset to the origin.
 */
import { Section } from '../modeling/panelKit';
import { ORIGIN, type PlacementEdit } from './componentEdit';
import { T } from '../theme/tokens';

/** Translation and rotation, X/Y/Z each, and a reset to the origin. `derive`: a translation may be an expression. */
export function PlacementSection({
  placement,
  derive = false,
  onChange,
  onEnter,
  onLeave,
}: {
  placement: PlacementEdit;
  derive?: boolean;
  onChange: (p: PlacementEdit) => void;
  onEnter: () => void;
  /** Focus leaves a field (Tab, a click elsewhere): where the panel writes as it goes, it writes then. */
  onLeave?: () => void;
}) {
  const set = (key: keyof PlacementEdit, i: number, text: string) => {
    const next = [...placement[key]] as PlacementEdit[typeof key];
    next[i] = text;
    onChange({ ...placement, [key]: next });
  };
  const row = (key: keyof PlacementEdit, label: string, unit: string) => (
    <div style={styles.placementRow}>
      <span style={styles.placementLabel}>{label}</span>
      {(['X', 'Y', 'Z'] as const).map((axis, i) => {
        const text = placement[key][i] as string;
        const invalid =
          key === 'position' && derive ? text.trim() === '' : !Number.isFinite(text.trim() === '' ? NaN : Number(text));
        return (
          <label key={axis} style={styles.placementField}>
            <span style={styles.axis}>{axis}</span>
            <input
              type="text"
              aria-label={`${label} ${axis}`}
              value={text}
              spellCheck={false}
              onChange={(e) => set(key, i, e.target.value)}
              onBlur={onLeave}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onEnter();
                }
              }}
              style={{ ...styles.placementInput, border: `1px solid ${invalid ? T.danger : T.borderStrong}` }}
            />
          </label>
        );
      })}
      <span style={styles.unit}>{unit}</span>
    </div>
  );
  return (
    <Section label="Placement">
      {row('position', 'Translation', 'mm')}
      {row('rotation', 'Rotation', '°')}
      <div style={styles.placementActions}>
        <button type="button" style={styles.reset} onClick={() => onChange(ORIGIN)}>
          Reset to origin
        </button>
      </div>
    </Section>
  );
}

const styles: Record<string, React.CSSProperties> = {
  unit: { fontSize: 11, color: T.textFaint, width: 18, flexShrink: 0 },
  reset: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    height: 24,
    padding: '0 8px',
    border: `1px solid ${T.border}`,
    borderRadius: 4,
    background: T.surface2,
    color: T.textSecondary,
    fontSize: 11,
    cursor: 'pointer',
  },
  placementRow: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 },
  placementLabel: { fontSize: 11, color: T.textSecondary, width: 70, flexShrink: 0 },
  placementField: { display: 'flex', alignItems: 'center', gap: 3, flex: 1, minWidth: 0 },
  axis: { fontSize: 10, color: T.textFaint, fontWeight: 600 },
  placementInput: {
    flex: 1,
    minWidth: 0,
    height: 24,
    padding: '0 5px',
    border: `1px solid ${T.borderStrong}`,
    borderRadius: 4,
    fontSize: 12,
    fontFamily: 'monospace',
    textAlign: 'right',
    outline: 'none',
  },
  placementActions: { display: 'flex', justifyContent: 'flex-end', marginTop: 2 },
};
