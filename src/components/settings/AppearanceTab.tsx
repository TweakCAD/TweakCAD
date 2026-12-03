/** Settings › Appearance: the theme, with a live preview of each. */
import { useAppSettings } from '../../hooks/useAppSettings';
import { setAppSettings, type DarkTheme, type ThemeChoice } from '../../storage/appSettings';
import { T } from '../../app/theme/tokens';
import { Field, Fields, Section, kit } from './kit';

const THEME_CHOICES: Array<{ id: ThemeChoice; label: string }> = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'graphite', label: 'Graphite' },
  { id: 'navy', label: 'Navy' },
];

const DARK_THEMES: Array<{ id: DarkTheme; label: string }> = [
  { id: 'graphite', label: 'Graphite' },
  { id: 'navy', label: 'Navy' },
];

export function AppearanceTab() {
  const { display } = useAppSettings();
  return (
    <div style={kit.tab}>
      <Section title="Theme">
        <div style={styles.themeGrid} role="radiogroup" aria-label="Theme">
          {THEME_CHOICES.map((choice) => (
            <ThemeCard
              key={choice.id}
              label={choice.label}
              selected={display.theme === choice.id}
              onSelect={() => setAppSettings({ display: { theme: choice.id } })}
            >
              {choice.id === 'system' ? (
                <div style={styles.previewSplit}>
                  <ThemePreview theme="light" />
                  <ThemePreview theme={display.systemDark} />
                </div>
              ) : (
                <ThemePreview theme={choice.id} />
              )}
            </ThemeCard>
          ))}
        </div>
        {display.theme === 'system' && (
          <Fields>
            <Field label="Dark theme" htmlFor="system-dark-theme">
              <select
                id="system-dark-theme"
                value={display.systemDark}
                onChange={(e) => setAppSettings({ display: { systemDark: e.target.value as DarkTheme } })}
                style={kit.input}
              >
                {DARK_THEMES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </Field>
          </Fields>
        )}
      </Section>
    </div>
  );
}

function ThemeCard({
  label,
  selected,
  onSelect,
  children,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      style={{
        ...styles.themeCard,
        borderColor: selected ? T.accent : T.border,
        boxShadow: selected ? `0 0 0 2px ${T.accentSoft}` : 'none',
      }}
    >
      {children}
      <span style={{ ...styles.themeLabel, color: selected ? T.accent : T.text }}>{label}</span>
    </button>
  );
}

/** A miniature of the editor drawn with a theme's own tokens: `data-theme` scopes them to it. */
function ThemePreview({ theme }: { theme: 'light' | 'graphite' | 'navy' }) {
  return (
    <div data-theme={theme} style={styles.preview}>
      <div style={styles.previewBar} />
      <div style={styles.previewBody}>
        <div style={styles.previewTree}>
          <div style={{ ...styles.previewLine, width: '70%' }} />
          <div style={{ ...styles.previewLine, width: '50%', background: T.accent }} />
          <div style={{ ...styles.previewLine, width: '60%' }} />
        </div>
        <div style={styles.previewView} />
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  themeGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
    gap: 10,
  },
  themeCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: 6,
    border: '1px solid',
    borderRadius: 8,
    background: T.surface,
    cursor: 'pointer',
    textAlign: 'left',
  },
  themeLabel: {
    fontSize: 12,
    fontWeight: 500,
    padding: '0 2px',
  },
  previewSplit: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    borderRadius: 4,
    overflow: 'hidden',
  },
  preview: {
    height: 64,
    display: 'flex',
    flexDirection: 'column',
    background: T.surface,
    border: `1px solid ${T.border}`,
    borderRadius: 4,
    overflow: 'hidden',
  },
  previewBar: {
    height: 10,
    background: T.surface3,
    borderBottom: `1px solid ${T.border}`,
  },
  previewBody: {
    flex: 1,
    display: 'flex',
  },
  previewTree: {
    width: '38%',
    padding: 5,
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    borderRight: `1px solid ${T.border}`,
  },
  previewLine: {
    height: 4,
    borderRadius: 2,
    background: T.textFaint,
  },
  previewView: {
    flex: 1,
    background: T.canvas,
  },
};
