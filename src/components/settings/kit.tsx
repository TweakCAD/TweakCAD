/**
 * What the Settings tabs are built from: a section with its title, a row
 * of label and control, a choice of one among a few, a switch, and the
 * shared styles. Every control writes straight to the app settings.
 */
import { T } from '../../app/theme/tokens';

export function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={kit.section}>
      <h3 style={kit.sectionTitle}>{title}</h3>
      {children}
    </section>
  );
}

/** Labelled rows: a column of labels beside a column of controls. */
export function Fields({ children }: { children: React.ReactNode }) {
  return <div style={kit.fields}>{children}</div>;
}

export function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: React.ReactNode }) {
  return (
    <>
      {htmlFor ? (
        <label style={kit.fieldLabel} htmlFor={htmlFor}>
          {label}
        </label>
      ) : (
        <span style={kit.fieldLabel}>{label}</span>
      )}
      <div style={kit.fieldControl}>{children}</div>
    </>
  );
}

/** One of a few options, as joined buttons; an option may show a colour swatch before its name. */
export function Choice<V extends string>({
  label,
  value,
  options,
  onChange,
}: {
  /** Names the group for assistive technology. */
  label: string;
  value: V;
  options: readonly { id: V; label: string; swatch?: string }[];
  onChange: (value: V) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} style={kit.choice}>
      {options.map((o, i) => {
        const selected = o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(o.id)}
            style={{
              ...kit.choiceButton,
              borderLeftWidth: i === 0 ? 1 : 0,
              borderRadius: `${i === 0 ? 4 : 0}px ${i === options.length - 1 ? 4 : 0}px ${
                i === options.length - 1 ? 4 : 0
              }px ${i === 0 ? 4 : 0}px`,
              background: selected ? T.accentSoft : T.surface,
              color: selected ? T.accent : T.text,
              fontWeight: selected ? 600 : 500,
            }}
          >
            {o.swatch && <span style={{ ...kit.swatch, background: o.swatch }} />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** A setting that is on or off. */
export function Switch({
  id,
  label,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  // A sibling label (htmlFor), not a wrapping one: a programmatic click on
  // the input then toggles it once, not twice.
  return (
    <div style={kit.switchRow}>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        style={kit.checkbox}
      />
      <label htmlFor={id} style={kit.switchLabel}>
        {label}
      </label>
    </div>
  );
}

export const kit: Record<string, React.CSSProperties> = {
  tab: {
    display: 'flex',
    flexDirection: 'column',
    gap: 18,
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
  },
  sectionTitle: {
    margin: 0,
    fontSize: 13,
    fontWeight: 600,
    color: T.textStrong,
  },
  sectionLead: {
    margin: 0,
    fontSize: 12,
    color: T.textSecondary,
    lineHeight: 1.5,
  },
  fields: {
    display: 'grid',
    gridTemplateColumns: '120px 1fr',
    gap: '10px 12px',
    alignItems: 'center',
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: 500,
    color: T.textSecondary,
  },
  fieldControl: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
  },
  input: {
    padding: '5px 8px',
    fontSize: 12,
    border: `1px solid ${T.borderStrong}`,
    borderRadius: 4,
    fontFamily: 'inherit',
    background: T.surface,
    color: T.textStrong,
  },
  inputDisabled: {
    background: T.surface3,
    color: T.textFaint,
    cursor: 'not-allowed',
  },
  choice: {
    display: 'inline-flex',
  },
  choiceButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    padding: '5px 12px',
    fontSize: 12,
    fontFamily: 'inherit',
    border: `1px solid ${T.borderStrong}`,
    cursor: 'pointer',
  },
  switchRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
  },
  checkbox: {
    width: 14,
    height: 14,
    margin: 0,
    cursor: 'pointer',
  },
  switchLabel: {
    fontSize: 12,
    fontWeight: 500,
    color: T.textStrong,
    cursor: 'pointer',
  },
  swatch: {
    width: 10,
    height: 10,
    borderRadius: '50%',
    border: `1px solid ${T.borderControl}`,
  },
  unit: {
    fontSize: 12,
    color: T.textMuted,
  },
};
