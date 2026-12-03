/** Settings › Grid: whether the ground grid shows, and how far it and the sketch grid reach. */
import { useState } from 'react';
import { useAppSettings } from '../../hooks/useAppSettings';
import { GRID_SIZE_RANGE, setAppSettings } from '../../storage/appSettings';
import { Field, Fields, Section, Switch, kit } from './kit';

/** The sizes offered by name, in millimetres; any other in range is typed. */
const SIZES = [100, 200, 500, 1000, 2000] as const;
const CUSTOM = 'custom';

export function GridTab() {
  const { grid } = useAppSettings();
  const preset = (SIZES as readonly number[]).includes(grid.size);
  // Custom shows the size field; it stays open while a size typed into it happens to match a named one.
  const [custom, setCustom] = useState(!preset);
  const [draft, setDraft] = useState(String(grid.size));
  const [lastSize, setLastSize] = useState(grid.size);
  if (grid.size !== lastSize) {
    setLastSize(grid.size);
    setDraft(String(grid.size));
  }
  const showCustom = custom || !preset;

  const typed = (raw: string) => {
    setDraft(raw);
    const n = Number(raw);
    if (Number.isInteger(n) && n >= GRID_SIZE_RANGE.min && n <= GRID_SIZE_RANGE.max)
      setAppSettings({ grid: { size: n } });
  };

  return (
    <div style={kit.tab}>
      <Section title="Ground grid">
        <Switch
          id="grid-visible"
          label="Show the ground grid"
          checked={grid.visible}
          onChange={(visible) => setAppSettings({ grid: { visible } })}
        />
        <Fields>
          <Field label="Grid size" htmlFor="grid-size">
            <select
              id="grid-size"
              value={showCustom ? CUSTOM : String(grid.size)}
              onChange={(e) => {
                if (e.target.value === CUSTOM) return setCustom(true);
                setCustom(false);
                setAppSettings({ grid: { size: Number(e.target.value) } });
              }}
              style={kit.input}
            >
              {SIZES.map((size) => (
                <option key={size} value={size}>
                  {size} mm
                </option>
              ))}
              <option value={CUSTOM}>Custom</option>
            </select>
            {showCustom && (
              <>
                <input
                  type="number"
                  aria-label="Custom grid size"
                  min={GRID_SIZE_RANGE.min}
                  max={GRID_SIZE_RANGE.max}
                  step={10}
                  value={draft}
                  onChange={(e) => typed(e.target.value)}
                  style={{ ...kit.input, width: 80 }}
                />
                <span style={kit.unit}>mm</span>
              </>
            )}
          </Field>
        </Fields>
      </Section>
    </div>
  );
}
