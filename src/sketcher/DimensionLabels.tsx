/**
 * The labels of the sketch's dimensions as HTML over the viewport, placed
 * every frame through `project` (part coordinates to pixels in the
 * overlay), so they follow the camera. Clicking a label edits its value's
 * expression; Enter writes it through the session, Escape leaves it. Which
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
    <div style={styles.overlay}>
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

function LabelEditor({ label, session, onClose }: { label: SketchLabel; session: SketchSession; onClose: () => void }) {
  const [text, setText] = useState(() => fieldText(label.expression, label.unit));
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const commit = () => {
    const result = session.setDimension(label.id, text);
    if (result.ok) onClose();
    else setError(result.error.message);
  };

  return (
    <div style={styles.inputWrap} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <input
        ref={input}
        type="text"
        value={text}
        spellCheck={false}
        aria-label="Dimension value"
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') commit();
          else if (e.key === 'Escape') onClose();
        }}
        onBlur={onClose}
        style={styles.input}
      />
      <span style={styles.unit}>{label.unit}</span>
      {error && (
        <div style={styles.error} role="alert">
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
    display: 'flex',
    flexWrap: 'wrap',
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
  unit: { fontSize: 10, color: T.textTertiary, paddingRight: 4 },
  error: {
    flexBasis: '100%',
    fontSize: 10,
    color: T.dangerStrong,
    padding: '2px 4px',
    maxWidth: 180,
    whiteSpace: 'normal',
  },
};
