/** Settings › View and navigation: which mouse buttons move the view, and how zoom and orbit behave. */
import { useAppSettings } from '../../hooks/useAppSettings';
import { setAppSettings, type MousePreset, type OrbitPivot } from '../../storage/appSettings';
import { MOUSE_PRESETS } from '../../app/viewport/navigation';
import { T } from '../../app/theme/tokens';
import { Choice, Field, Fields, Section, Switch, kit } from './kit';

const PIVOTS: readonly { id: OrbitPivot; label: string }[] = [
  { id: 'center', label: 'View centre' },
  { id: 'pointer', label: 'Point under the pointer' },
];

export function NavigationTab() {
  const { navigation } = useAppSettings();
  const preset = MOUSE_PRESETS.find((p) => p.id === navigation.mouse) ?? MOUSE_PRESETS[0];
  return (
    <div style={kit.tab}>
      <Section title="Mouse">
        <Fields>
          <Field label="Buttons like" htmlFor="mouse-preset">
            <select
              id="mouse-preset"
              value={navigation.mouse}
              onChange={(e) => setAppSettings({ navigation: { mouse: e.target.value as MousePreset } })}
              style={kit.input}
            >
              {MOUSE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </Field>
          {preset && (
            <>
              <Field label="Orbit">
                <span style={styles.mapping}>{preset.orbit}</span>
              </Field>
              <Field label="Pan">
                <span style={styles.mapping}>{preset.pan}</span>
              </Field>
              <Field label="Zoom">
                <span style={styles.mapping}>{preset.zoom}</span>
              </Field>
            </>
          )}
          <Field label="Orbit around">
            <Choice
              label="Orbit around"
              value={navigation.orbitAround}
              options={PIVOTS}
              onChange={(orbitAround) => setAppSettings({ navigation: { orbitAround } })}
            />
          </Field>
        </Fields>
      </Section>
      <Section title="Zoom">
        <Switch
          id="zoom-to-pointer"
          label="Zoom toward the pointer"
          checked={navigation.zoomToPointer}
          onChange={(zoomToPointer) => setAppSettings({ navigation: { zoomToPointer } })}
        />
        <Switch
          id="invert-zoom"
          label="Invert the zoom direction"
          checked={navigation.invertZoom}
          onChange={(invertZoom) => setAppSettings({ navigation: { invertZoom } })}
        />
      </Section>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  mapping: {
    fontSize: 12,
    color: T.text,
  },
};
