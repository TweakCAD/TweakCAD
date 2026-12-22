/**
 * The labels of the sketch's dimensions as HTML over the viewport, placed
 * every frame through `project` (part coordinates to pixels in the
 * overlay), so they follow the camera. Clicking a label edits its value's
 * expression; Enter writes it through the session, and so does clicking
 * away from changed text; Escape leaves it. Text the session refuses stays
 * in the open label with the reason, whichever way it was written. Which
 * label is open is the session's, so a dimension just placed opens by itself.
 * Labels take clicks with the Select tool only; with any other tool a click
 * lands on the geometry under them. The wheel always goes on to the view.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type WheelEvent,
} from 'react';
import { fieldText } from './dimensions';
import type { SketchLabel } from './host';
import type { SketchSession } from './session';
import { T, tint } from '../app/theme/tokens';
import { H } from '../app/theme/hues';

/** Where a part-coordinate point shows in the overlay, or null when it is behind the camera. */
export type Projection = (at: [number, number, number]) => { x: number; y: number } | null;

export interface DimensionLabelsProps {
  session: SketchSession;
  project: Projection;
  /** A wheel turned over a label, for the view to zoom. */
  onWheel?: (e: WheelEvent) => void;
}

export function DimensionLabels({ session, project, onWheel }: DimensionLabelsProps) {
  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState);
  const picking = state.tool === null || state.tool === 'select';
  const labels = state.open ? session.labels() : [];
  const nodes = useRef(new Map<string, HTMLDivElement>());
  const latest = useRef({ labels, project });
  useLayoutEffect(() => {
    latest.current = { labels, project };
  });

  // Follow the camera every frame.
  useLayoutEffect(() => {
    let frame = 0;
    const place = () => {
      for (const label of latest.current.labels) {
        const node = nodes.current.get(label.id);
        if (!node) continue;
        const at = latest.current.project(label.at);
        node.style.display = at ? '' : 'none';
        if (at) node.style.transform = `translate(${at.x}px, ${at.y}px) translate(-50%, -50%)`;
      }
      frame = requestAnimationFrame(place);
    };
    place();
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <div style={styles.overlay} data-dimension-labels>
      {labels.map((label) => (
        <div
          key={label.id}
          ref={(node) => {
            if (node) nodes.current.set(label.id, node);
            else nodes.current.delete(label.id);
          }}
          style={label.placing ? styles.placingAnchor : styles.anchor}
        >
          {state.editing === label.id ? (
            <LabelEditor label={label} session={session} onClose={() => session.clearEditing()} />
          ) : (
            <button
              type="button"
              {...(label.text.startsWith('(') ? { title: 'Driven dimension (reported, not enforced)' } : {})}
              style={{
                ...styles.label,
                ...(label.text.startsWith('(') ? styles.labelDriven : {}),
                ...(state.hover === label.id ? styles.labelHovered : {}),
                ...(state.selection.includes(label.id) ? styles.labelSelected : {}),
                pointerEvents: picking ? 'auto' : 'none',
              }}
              onWheel={onWheel}
              onPointerEnter={() => session.highlight(label.id)}
              onPointerLeave={() => {
                if (session.getState().hover === label.id) session.highlight(null);
              }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                session.select([label.id]);
                if (!label.text.startsWith('(')) session.editDimension(label.id);
              }}
            >
              {label.text}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/** A box's left and right edges on screen. */
export interface Span {
  left: number;
  right: number;
}

/**
 * How far to move a dimension's error box sideways so it lies within the
 * view and clear of the palette beside it, the palette given when it is level
 * with the box: left, never past the view's left edge, when the box runs
 * under the palette or off the view's right edge.
 */
export function errorShift(box: Span, view: Span, palette: Span | null): number {
  const right = Math.min(view.right, palette ? palette.left : Infinity) - 4;
  return box.right > right ? Math.max(view.left - box.left, right - box.right) : 0;
}

/**
 * What leaving a dimension's open label does with its text, as clicking
 * away does: text as it opened closes the label; changed text is written as
 * Enter writes it, and closes it once written. Refused, the label stays open
 * with the text and why, so nothing typed is dropped unsaid.
 */
export function leaveLabel(
  session: Pick<SketchSession, 'setDimension'>,
  id: string,
  text: string,
  opened: string,
): { close: true } | { close: false; error: string } {
  if (text.trim() === opened.trim()) return { close: true };
  const result = session.setDimension(id, text);
  return result.ok ? { close: true } : { close: false, error: result.error.message };
}

function LabelEditor({ label, session, onClose }: { label: SketchLabel; session: SketchSession; onClose: () => void }) {
  const [opened] = useState(() => fieldText(label.expression, label.unit));
  const [text, setText] = useState(opened);
  const [error, setError] = useState<string | null>(null);
  // Closed by Enter or Escape: the blur that follows has nothing to write.
  const done = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const errorBox = useRef<HTMLDivElement>(null);

  // The error box stays readable: moved left out from under the palette and back inside the view.
  useLayoutEffect(() => {
    const box = errorBox.current;
    if (!box) return;
    box.style.transform = '';
    const at = box.getBoundingClientRect();
    const view = box.closest('[data-dimension-labels]')?.getBoundingClientRect();
    const palette = document.querySelector('[data-sketch-palette]')?.getBoundingClientRect();
    const level = palette && palette.top < at.bottom && palette.bottom > at.top ? palette : null;
    const shift = errorShift(at, view ?? { left: 0, right: window.innerWidth }, level);
    if (shift !== 0) box.style.transform = `translateX(${shift}px)`;
  }, [error]);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const commit = () => {
    const result = session.setDimension(label.id, text);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    done.current = true;
    onClose();
  };
  const close = () => {
    done.current = true;
    onClose();
  };
  // Clicking away writes changed text; refused, the label stays open with it and the reason.
  const leave = () => {
    if (done.current) return;
    const left = leaveLabel(session, label.id, text, opened);
    if (left.close) close();
    else setError(left.error);
  };

  return (
    <div
      style={{ ...styles.inputWrap, ...(error ? styles.inputWrapRefused : {}) }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <input
        ref={input}
        type="text"
        value={text}
        spellCheck={false}
        aria-label="Dimension value"
        aria-invalid={error !== null}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') commit();
          else if (e.key === 'Escape') close();
        }}
        onBlur={leave}
        style={styles.input}
      />
      <span style={styles.unit}>{label.unit}</span>
      {error && (
        <div ref={errorBox} style={styles.error} role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  overlay: { position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 6, overflow: 'hidden' },
  anchor: { position: 'absolute', top: 0, left: 0, pointerEvents: 'auto' },
  placingAnchor: { position: 'absolute', top: 0, left: 0, pointerEvents: 'none' },
  label: {
    padding: '2px 6px',
    background: tint(T.surface, 92),
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: T.borderStrong,
    borderRadius: 3,
    fontSize: 11,
    fontFamily: 'ui-monospace, monospace',
    color: T.textStrong,
    boxShadow: `0 1px 3px ${T.shadowWeak}`,
    whiteSpace: 'nowrap',
    userSelect: 'none',
    cursor: 'text',
  },
  labelDriven: {
    color: T.textFaint,
    fontStyle: 'italic',
    background: tint(T.surface3, 85),
    borderColor: T.border,
    cursor: 'default',
  },
  labelHovered: { borderColor: H.red },
  labelSelected: { borderColor: T.warning, background: T.warningSoft },
  inputWrap: {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    background: T.surface,
    border: `1.5px solid ${T.accentBright}`,
    borderRadius: 4,
    boxShadow: `0 4px 12px ${T.shadow}`,
    padding: '2px 4px',
  },
  input: {
    width: 110,
    padding: '2px 4px',
    border: 'none',
    outline: 'none',
    fontSize: 12,
    fontFamily: 'ui-monospace, monospace',
    background: 'transparent',
    color: T.textStrong,
  },
  inputWrapRefused: { border: `1.5px solid ${T.danger}` },
  unit: { fontSize: 10, color: T.textTertiary, paddingRight: 4 },
  // Below the field, out of its row, so it never covers what was typed.
  error: {
    position: 'absolute',
    top: 'calc(100% + 3px)',
    left: 0,
    width: 180,
    fontSize: 10,
    color: T.dangerStrong,
    background: T.surface,
    border: `1px solid ${T.danger}`,
    borderRadius: 4,
    boxShadow: `0 4px 12px ${T.shadow}`,
    padding: '3px 6px',
    whiteSpace: 'normal',
  },
};
