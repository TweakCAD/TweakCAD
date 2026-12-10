/**
 * The card at the top of the viewport while a sketch tool takes options or
 * clicks: what the tool asks for next, and its fields (polygon sides, the
 * fillet radius). Offset has a dialog: its direction (one side, two sides,
 * symmetric), its distances, Flip, and OK and Cancel; the curve clicked is
 * previewed with its copies until OK. Mirror has a panel with two rows,
 * Curves and Line: the armed one takes the next click, and either row arms
 * it (Line once curves are picked). The text tool has its own panel with a
 * header and close button, its string (focused as it opens), font and height;
 * Escape there closes it back to Select and Enter leaves the field. Editing
 * existing text, the font list shows its own font (by name when the tool does
 * not offer it), and a font picked there is written once it loads. A field
 * takes effect as it is typed, when it reads as a positive number. Keys stop
 * here, so typing never reaches the sketch's shortcuts.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { ArrowLeftRight, FlipHorizontal2, Type } from 'lucide-react';
import { PanelHeader } from '../components/PanelHeader.tsx';
import { enqueueToast } from '../components/toastStore.ts';
import type { LengthSetting, SketchSession, SketchSessionState, ToolSettings } from './session';
import { SKETCH_FONTS, loadSketchFont, type SketchFontId } from './text';
import { T } from '../app/theme/tokens';

export interface ToolOptionsProps {
  session: SketchSession;
}

/** A field's text as a positive number, or null. */
export function positiveNumber(text: string): number | null {
  const t = text.trim().replace(',', '.');
  if (!/^[+]?(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : null;
}

type Field = { key: 'sides' | 'offset' | 'offset2' | 'fillet'; label: string; unit: string; integer?: boolean };

const FIELDS: Partial<Record<string, Field>> = {
  polygon: { key: 'sides', label: 'Sides', unit: '', integer: true },
  polygonCircumscribed: { key: 'sides', label: 'Sides', unit: '', integer: true },
  polygonEdge: { key: 'sides', label: 'Sides', unit: '', integer: true },
  fillet: { key: 'fillet', label: 'Radius', unit: 'mm' },
};

const DIRECTIONS: { id: ToolSettings['offsetDirection']; label: string }[] = [
  { id: 'one', label: 'One side' },
  { id: 'two', label: 'Two sides' },
  { id: 'symmetric', label: 'Symmetric' },
];

export function ToolOptions({ session }: ToolOptionsProps) {
  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState);
  const field = state.tool ? FIELDS[state.tool] : undefined;
  const text = state.tool === 'text';
  if (!state.open || (!state.prompt && !field && !text && state.tool !== 'offset')) return null;
  if (text) return <TextPanel session={session} state={state} />;
  if (state.tool === 'offset') return <OffsetPanel session={session} state={state} />;
  if (state.mirror) return <MirrorPanel session={session} state={state} mirror={state.mirror} />;
  // The prompt and message are words over the view: clicks and the wheel go through them to it; only a field takes them.
  return (
    <div
      style={{ ...styles.wrap, pointerEvents: 'none' }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div style={styles.card}>
        {state.prompt && <div style={styles.prompt}>{state.prompt}</div>}
        {state.message && (
          <div style={styles.message} role="alert">
            {state.message}
          </div>
        )}
        {field && <NumberField key={state.tool} session={session} state={state} field={field} />}
      </div>
    </div>
  );
}

function TextPanel({ session, state }: { session: SketchSession; state: SketchSessionState }) {
  const close = () => session.setTool('select');
  return (
    <div
      style={styles.wrap}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') close();
        else if (e.key === 'Enter') (e.target as HTMLElement).blur();
      }}
    >
      <div style={styles.panel} data-testid="sketch-text-panel">
        <PanelHeader title="Text" icon={<Type size={13} color={T.accent} />} onClose={close} />
        <div style={styles.body}>
          {state.prompt && <div style={styles.prompt}>{state.prompt}</div>}
          {state.message && (
            <div style={styles.message} role="alert">
              {state.message}
            </div>
          )}
          <TextFields key={state.text.editing ?? 'new'} session={session} state={state} />
        </div>
      </div>
    </div>
  );
}

function OffsetPanel({ session, state }: { session: SketchSession; state: SketchSessionState }) {
  const close = () => session.setTool('select');
  const direction = state.settings.offsetDirection;
  const picked = state.offsetCurve !== null;
  return (
    <div
      style={styles.wrap}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') close();
        else if (e.key === 'Enter') {
          (e.target as HTMLElement).blur();
          if (picked) session.confirmOffset();
        }
      }}
    >
      <div style={styles.panel} data-testid="sketch-offset-panel">
        <PanelHeader title="Offset" icon={<ArrowLeftRight size={13} color={T.accent} />} onClose={close} />
        <div style={styles.body}>
          {state.prompt && <div style={styles.prompt}>{state.prompt}</div>}
          {state.message && (
            <div style={styles.message} role="alert">
              {state.message}
            </div>
          )}
          <label style={styles.row}>
            <span style={styles.label}>Direction</span>
            <select
              aria-label="Direction"
              style={{ ...styles.input, ...styles.wide }}
              value={direction}
              onChange={(e) =>
                session.setSettings({ offsetDirection: e.target.value as ToolSettings['offsetDirection'] })
              }
            >
              {DIRECTIONS.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
          <NumberField
            session={session}
            state={state}
            field={{ key: 'offset', label: direction === 'two' ? 'Distance 1' : 'Distance', unit: 'mm' }}
          />
          {direction === 'two' && (
            <NumberField session={session} state={state} field={{ key: 'offset2', label: 'Distance 2', unit: 'mm' }} />
          )}
          <div style={styles.buttons}>
            <button
              type="button"
              style={{ ...styles.button, ...(picked ? {} : styles.off) }}
              disabled={!picked}
              onClick={() => session.flipOffset()}
            >
              Flip
            </button>
            <span style={{ flex: 1 }} />
            <button
              type="button"
              style={{ ...styles.button, ...styles.primary, ...(picked ? {} : styles.off) }}
              disabled={!picked}
              onClick={() => session.confirmOffset()}
            >
              OK
            </button>
            <button type="button" style={styles.button} onClick={close}>
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function MirrorPanel({
  session,
  state,
  mirror,
}: {
  session: SketchSession;
  state: SketchSessionState;
  mirror: NonNullable<SketchSessionState['mirror']>;
}) {
  const close = () => session.setTool('select');
  const field = (armed: boolean, enabled: boolean): CSSProperties => ({
    ...styles.input,
    ...styles.wide,
    textAlign: 'left',
    cursor: enabled ? 'pointer' : 'default',
    color: armed ? T.accent : T.textSecondary,
    borderColor: armed ? T.accentBright : T.borderStrong,
    background: armed ? T.accentFaint : T.surface,
    ...(enabled ? {} : styles.off),
  });
  const curves = mirror.curves === 0 ? 'Click curves' : `${mirror.curves} selected`;
  return (
    <div
      style={styles.wrap}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') close();
      }}
    >
      <div style={styles.panel} data-testid="sketch-mirror-panel">
        <PanelHeader title="Mirror" icon={<FlipHorizontal2 size={13} color={T.accent} />} onClose={close} />
        <div style={styles.body}>
          {state.prompt && <div style={styles.prompt}>{state.prompt}</div>}
          {state.message && (
            <div style={styles.message} role="alert">
              {state.message}
            </div>
          )}
          <div style={styles.row}>
            <span style={styles.label}>Curves</span>
            <button
              type="button"
              aria-pressed={mirror.armed === 'curves'}
              style={field(mirror.armed === 'curves', true)}
              onClick={() => session.armMirror('curves')}
            >
              {curves}
            </button>
          </div>
          <div style={styles.row}>
            <span style={styles.label}>Line</span>
            <button
              type="button"
              aria-pressed={mirror.armed === 'line'}
              disabled={mirror.curves === 0}
              style={field(mirror.armed === 'line', mirror.curves > 0)}
              onClick={() => session.armMirror('line')}
            >
              Click a line or axis
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** A length field's text as shown: a plain length without its unit, the field showing that. */
function shownLength(text: string): string {
  return /^[\d.]+ mm$/.test(text) ? text.slice(0, -3) : text;
}

function NumberField({ session, state, field }: { session: SketchSession; state: SketchSessionState; field: Field }) {
  if (field.key !== 'sides') return <LengthInput session={session} state={state} field={field} length={field.key} />;
  return <SidesField session={session} state={state} field={field} />;
}

/**
 * A length the tool takes: a number, or an expression over the parameters
 * and named values as a dimension's field takes. What does not bind shows red
 * with the reason, and the tool refuses its clicks until the field is fixed.
 */
function LengthInput({
  session,
  state,
  field,
  length,
}: {
  session: SketchSession;
  state: SketchSessionState;
  field: Field;
  length: LengthSetting;
}) {
  const now = state.lengths[length];
  const [value, setValue] = useState('error' in now ? '' : shownLength(now.text));
  const error = 'error' in now ? now.error : null;
  return (
    <label style={{ ...styles.row, pointerEvents: 'auto' }}>
      <span style={styles.label}>{field.label}</span>
      <input
        aria-label={field.label}
        aria-invalid={error !== null}
        title={error ?? undefined}
        style={{ ...styles.input, borderColor: error === null ? T.accentBright : T.danger }}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          session.setLength(length, e.target.value);
        }}
      />
      {field.unit && <span style={styles.unit}>{field.unit}</span>}
    </label>
  );
}

function SidesField({ session, state, field }: { session: SketchSession; state: SketchSessionState; field: Field }) {
  const [value, setValue] = useState(String(state.settings[field.key]));
  const parsed = positiveNumber(value);
  const valid = parsed !== null && (!field.integer || (Number.isInteger(parsed) && parsed >= 3));
  return (
    <label style={{ ...styles.row, pointerEvents: 'auto' }}>
      <span style={styles.label}>{field.label}</span>
      <input
        aria-label={field.label}
        style={{ ...styles.input, borderColor: valid ? T.accentBright : T.danger }}
        value={value}
        inputMode="decimal"
        onChange={(e) => {
          setValue(e.target.value);
          const n = positiveNumber(e.target.value);
          if (n !== null && (!field.integer || (Number.isInteger(n) && n >= 3)))
            session.setSettings({ [field.key]: n });
        }}
        onBlur={() => setValue(String(session.getState().settings[field.key]))}
      />
      {field.unit && <span style={styles.unit}>{field.unit}</span>}
    </label>
  );
}

function TextFields({ session, state }: { session: SketchSession; state: SketchSessionState }) {
  const options = state.text;
  const [height, setHeight] = useState(String(options.size));
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  // Loads the chosen font; a stale load (the font changed again first) is dropped.
  useEffect(() => {
    let cancelled = false;
    session.setTextFont(null);
    loadSketchFont(options.font).then(
      (font) => {
        if (!cancelled) session.setTextFont(font);
      },
      (e: unknown) => {
        if (!cancelled)
          enqueueToast({
            tone: 'warning',
            title: 'Font not loaded',
            message: e instanceof Error ? e.message : String(e),
          });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [session, options.font]);

  const commit = () => {
    if (options.editing) session.updateText();
  };
  return (
    <>
      <label style={styles.row}>
        <span style={styles.label}>Text</span>
        <input
          ref={input}
          aria-label="Text"
          style={{ ...styles.input, ...styles.wide }}
          value={options.string}
          spellCheck={false}
          onChange={(e) => session.setTextOptions({ string: e.target.value })}
          onBlur={commit}
        />
      </label>
      <label style={styles.row}>
        <span style={styles.label}>Font</span>
        <select
          aria-label="Font"
          style={{ ...styles.input, ...styles.wide }}
          value={options.heldFont === null ? options.font : ''}
          onChange={(e) => {
            if (e.target.value !== '') session.setTextOptions({ font: e.target.value as SketchFontId });
          }}
        >
          {options.heldFont !== null && <option value="">{options.heldFont}</option>}
          {SKETCH_FONTS.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </select>
      </label>
      <label style={styles.row}>
        <span style={styles.label}>Height</span>
        <input
          aria-label="Height"
          style={{ ...styles.input, borderColor: positiveNumber(height) !== null ? T.borderStrong : T.danger }}
          value={height}
          inputMode="decimal"
          onChange={(e) => {
            setHeight(e.target.value);
            const n = positiveNumber(e.target.value);
            if (n !== null) session.setTextOptions({ size: n });
          }}
          onBlur={commit}
        />
        <span style={styles.unit}>mm</span>
      </label>
    </>
  );
}

const styles: Record<string, CSSProperties> = {
  wrap: {
    position: 'absolute',
    top: 12,
    left: '50%',
    transform: 'translateX(-50%)',
    zIndex: 50,
    pointerEvents: 'auto',
  },
  card: {
    background: T.surface,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: T.borderStrong,
    borderRadius: 10,
    boxShadow: `0 4px 20px ${T.shadow}`,
    padding: '8px 12px',
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    fontSize: 12,
    color: T.text,
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  },
  panel: {
    background: T.surface,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: T.borderStrong,
    borderRadius: 10,
    boxShadow: `0 4px 20px ${T.shadow}`,
    width: 280,
    overflow: 'hidden',
    fontSize: 12,
    color: T.text,
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  },
  body: { display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px' },
  wide: { flex: 1, minWidth: 0, width: 'auto' },
  prompt: { fontSize: 12, color: T.textSecondary },
  message: { fontSize: 11, color: T.dangerStrong, maxWidth: 260 },
  row: { display: 'flex', alignItems: 'center', gap: 8 },
  label: { width: 52, fontSize: 12, color: T.textTertiary },
  input: {
    width: 70,
    height: 26,
    padding: '0 8px',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: T.borderStrong,
    borderRadius: 5,
    fontSize: 13,
    color: T.textStrong,
    background: T.surface,
    outline: 'none',
  },
  unit: { fontSize: 12, color: T.textMuted },
  buttons: { display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 },
  button: {
    height: 26,
    padding: '0 12px',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: T.borderStrong,
    borderRadius: 5,
    background: T.surface,
    color: T.text,
    fontSize: 12,
    cursor: 'pointer',
  },
  primary: { background: T.accent, borderColor: T.accent, color: T.onAccent },
  off: { opacity: 0.45, cursor: 'default' },
};
