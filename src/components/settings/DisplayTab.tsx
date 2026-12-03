/** Settings › Display: how bodies are drawn in the 3D view. */
import { useAppSettings } from '../../hooks/useAppSettings';
import { setAppSettings, type DefaultBodyColor, type EdgeStyle, type Shading } from '../../storage/appSettings';
import { DEFAULT_BODY_COLORS } from '../../app/viewport/style';
import { Choice, Field, Fields, Section, kit } from './kit';

const SHADINGS: readonly { id: Shading; label: string }[] = [
  { id: 'metal', label: 'Metal' },
  { id: 'simple', label: 'Simple' },
];

const css = (color: number) => `#${color.toString(16).padStart(6, '0')}`;

const BODY_COLORS: readonly { id: DefaultBodyColor; label: string; swatch: string }[] = [
  { id: 'steel', label: 'Steel', swatch: css(DEFAULT_BODY_COLORS.steel.scene) },
  { id: 'blue', label: 'Blue', swatch: css(DEFAULT_BODY_COLORS.blue.scene) },
];

const EDGES: readonly { id: EdgeStyle; label: string }[] = [
  { id: 'dark', label: 'Dark' },
  { id: 'follow', label: 'Follow body' },
];

export function DisplayTab() {
  const { display } = useAppSettings();
  return (
    <div style={kit.tab}>
      <Section title="Bodies">
        <Fields>
          <Field label="Shading">
            <Choice
              label="Shading"
              value={display.shading}
              options={SHADINGS}
              onChange={(shading) => setAppSettings({ display: { shading } })}
            />
          </Field>
          {display.shading === 'metal' && (
            <Field label="Shade falloff" htmlFor="shade-falloff">
              <input
                id="shade-falloff"
                type="range"
                min={0}
                max={100}
                step={1}
                value={display.falloff}
                onChange={(e) => setAppSettings({ display: { falloff: Number(e.target.value) } })}
                style={styles.slider}
              />
              <span style={styles.sliderValue}>{display.falloff}</span>
            </Field>
          )}
          <Field label="Default colour">
            <Choice
              label="Default colour"
              value={display.bodyColor}
              options={BODY_COLORS}
              onChange={(bodyColor) => setAppSettings({ display: { bodyColor } })}
            />
          </Field>
          <Field label="Edges">
            <Choice
              label="Edges"
              value={display.edges}
              options={EDGES}
              onChange={(edges) => setAppSettings({ display: { edges } })}
            />
          </Field>
        </Fields>
      </Section>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  slider: {
    flex: 1,
    maxWidth: 220,
  },
  sliderValue: {
    ...kit.unit,
    minWidth: 24,
    textAlign: 'right',
    fontVariantNumeric: 'tabular-nums',
  },
};
