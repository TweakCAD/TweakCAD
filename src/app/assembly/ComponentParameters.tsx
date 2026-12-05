/**
 * The public parameters of a component as one insertion sets them, shared
 * by Edit Component and the Derive panel: a choice per configuration (its
 * row, or the component's own), a table of the other public parameters
 * (the insertion's expression, what it resolves to, the description), and
 * Defaults, which clears them all.
 */
import { RotateCcw } from 'lucide-react';
import { Section, Select } from '../modeling/panelKit';
import { defaults, isOverridden, type ParameterFields, type Resolved } from './parameterFields';
import type { PublicParameter } from './library';
import { T } from '../theme/tokens';

const OWN_ROW = '';

const unquoted = (text: string): string => /^\s*"(.*)"\s*$/.exec(text)?.[1] ?? text;

/** A configuration's label: "Size" for the catalogue's `size`, its name among several, else "Configuration". */
function configurationLabel(name: string, count: number): string {
  if (name === 'size') return 'Size';
  return count > 1 ? name : 'Configuration';
}

export function ComponentParameters({
  fields,
  resolved,
  autoFocus = false,
  onChange,
  onEnter,
}: {
  fields: ParameterFields;
  /** What each public parameter comes to under the fields, by id. */
  resolved: Record<string, Resolved>;
  /** The first parameter's field takes the focus as the panel opens. */
  autoFocus?: boolean;
  onChange: (patch: Pick<ParameterFields, 'values' | 'rows'>) => void;
  onEnter: () => void;
}) {
  const { params, configurations, values, rows } = fields;
  return (
    <>
      {configurations.map((c) => (
        <Select
          key={c.input.id}
          label={configurationLabel(c.input.name, configurations.length)}
          value={rows[c.input.id] ?? OWN_ROW}
          options={[
            { id: OWN_ROW, label: c.own ? `Component's own (${c.own})` : "Component's own" },
            ...c.options.map((o) => ({ id: o, label: o })),
          ]}
          onChange={(row) => onChange({ values, rows: { ...rows, [c.input.id]: row === OWN_ROW ? null : row } })}
        />
      ))}
      {params.length > 0 && (
        <Section label="Parameters">
          <table style={styles.table}>
            <thead>
              <tr>
                <th style={styles.th}>Name</th>
                <th style={styles.th}>Value / Expression</th>
                <th style={styles.th}>= Resolved</th>
                <th style={styles.th}>Description</th>
              </tr>
            </thead>
            <tbody>
              {params.map((p, i) => {
                const r = resolved[p.id];
                return (
                  <tr key={p.id}>
                    <td style={styles.td}>
                      <span style={styles.paramName}>
                        {p.name}
                        {isOverridden(fields, p) && <span style={styles.overrideDot} title="Set for this insertion" />}
                      </span>
                    </td>
                    <td style={styles.td}>
                      <ValueField
                        p={p}
                        value={values[p.id] ?? ''}
                        shown={r?.ok ? r.text : p.text}
                        autoFocus={autoFocus && i === 0}
                        onChange={(text) => onChange({ values: { ...values, [p.id]: text }, rows })}
                        onEnter={onEnter}
                      />
                    </td>
                    <td style={{ ...styles.td, ...styles.resolved }}>
                      {!r ? (
                        '—'
                      ) : r.ok ? (
                        r.text
                      ) : (
                        <span style={styles.resolvedError} title={r.message}>
                          {r.message}
                        </span>
                      )}
                    </td>
                    <td style={{ ...styles.td, ...styles.description }} title={p.description}>
                      {p.description}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Section>
      )}
      {(params.length > 0 || configurations.length > 0) && (
        <div style={styles.resetRow}>
          <button
            type="button"
            style={styles.reset}
            onClick={() => onChange(defaults(fields))}
            title="Use the component's own values"
          >
            <RotateCcw size={11} /> Defaults
          </button>
        </div>
      )}
    </>
  );
}

/**
 * A public parameter's field: a choice's options, otherwise an expression
 * with the unit beside it. Empty where the insertion sets nothing, showing
 * greyed what the component gives (`shown`) under the chosen rows.
 */
function ValueField({
  p,
  value,
  shown,
  autoFocus,
  onChange,
  onEnter,
}: {
  p: PublicParameter;
  value: string;
  shown: string;
  autoFocus: boolean;
  onChange: (text: string) => void;
  onEnter: () => void;
}) {
  if (p.kind === 'choice' && p.options.length > 0) {
    return (
      <select
        aria-label={p.name}
        value={value === '' ? '' : unquoted(value)}
        onChange={(e) => onChange(e.target.value === '' ? '' : JSON.stringify(e.target.value))}
        style={styles.select}
      >
        <option value="">{`Component's own (${unquoted(shown)})`}</option>
        {p.options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  }
  return (
    <span style={styles.valueCell}>
      <input
        type="text"
        aria-label={p.name}
        value={value}
        placeholder={shown}
        autoFocus={autoFocus}
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onEnter();
          }
        }}
        style={styles.input}
      />
      {p.unit && <span style={styles.unit}>{p.unit}</span>}
    </span>
  );
}

const styles: Record<string, React.CSSProperties> = {
  table: { width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' },
  th: {
    textAlign: 'left',
    fontSize: 10,
    fontWeight: 600,
    color: T.textFaint,
    textTransform: 'uppercase',
    letterSpacing: 0.3,
    padding: '2px 4px',
  },
  td: {
    padding: '3px 4px',
    fontSize: 12,
    verticalAlign: 'middle',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  paramName: { display: 'inline-flex', alignItems: 'center', gap: 4, color: T.text },
  overrideDot: {
    width: 6,
    height: 6,
    borderRadius: '50%',
    background: T.accent,
    display: 'inline-block',
    flexShrink: 0,
  },
  valueCell: { display: 'flex', alignItems: 'center', gap: 4 },
  input: {
    flex: 1,
    minWidth: 0,
    height: 24,
    padding: '0 6px',
    border: `1px solid ${T.borderStrong}`,
    borderRadius: 4,
    fontSize: 12,
    fontFamily: 'monospace',
    color: T.text,
    outline: 'none',
  },
  select: {
    width: '100%',
    height: 24,
    border: `1px solid ${T.borderStrong}`,
    borderRadius: 4,
    fontSize: 12,
    background: T.surface,
  },
  unit: { fontSize: 11, color: T.textFaint },
  resolved: { fontFamily: 'monospace', fontSize: 11, color: T.textTertiary },
  resolvedError: { color: T.danger },
  description: { fontSize: 11, color: T.textMuted },
  resetRow: { display: 'flex', justifyContent: 'flex-end', padding: '0 12px 6px' },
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
};
