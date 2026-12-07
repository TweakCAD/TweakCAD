/**
 * Select Other: the list a left press held still opens at the pointer, of
 * everything under it the current pick filter takes, hidden or not, nearest
 * first. Hovering a row (or moving to it with the arrow keys) highlights
 * what it names in the view; a click or Enter chooses it, as a click on it
 * would. Escape, a press outside the list or the wheel closes it.
 */
import { useEffect, useRef, useState } from 'react';
import type { SelectionItem } from '../selection';
import { useKeptInWindow } from '../menuPlacement';
import { closeOnEscape } from '../../components/escape';
import { T } from '../theme/tokens';

export interface SelectOtherRow {
  item: SelectionItem;
  label: string;
}

/** The row the arrow keys move to from `active`, wrapping round; -1 for none. */
export function steppedRow(active: number, count: number, key: string): number {
  if (count === 0) return -1;
  if (key === 'ArrowDown') return active < 0 ? 0 : (active + 1) % count;
  if (key === 'ArrowUp') return active < 0 ? count - 1 : (active - 1 + count) % count;
  return active;
}

export function SelectOther({
  rows,
  at,
  onHover,
  onChoose,
  onClose,
}: {
  rows: readonly SelectOtherRow[];
  /** Where the press was held, in client pixels. */
  at: { x: number; y: number };
  onHover: (item: SelectionItem | null) => void;
  onChoose: (item: SelectionItem) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(-1);
  useKeptInWindow(ref, at);
  const latest = useRef({ rows, active, onHover, onChoose, onClose });
  useEffect(() => {
    latest.current = { rows, active, onHover, onChoose, onClose };
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { rows, active, onHover, onChoose, onClose } = latest.current;
      closeOnEscape(e, onClose);
      if (e.defaultPrevented) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = steppedRow(active, rows.length, e.key);
        setActive(next);
        onHover(rows[next]?.item ?? null);
      } else if (e.key === 'Enter' && active >= 0) {
        e.preventDefault();
        const row = rows[active];
        if (row) onChoose(row.item);
      }
    };
    const onPress = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) latest.current.onClose();
    };
    const onWheel = () => latest.current.onClose();
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPress, true);
    window.addEventListener('wheel', onWheel, { passive: true });
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onPress, true);
      window.removeEventListener('wheel', onWheel);
    };
  }, []);

  return (
    <div ref={ref} role="listbox" aria-label="Select Other" style={{ ...styles.list, left: at.x, top: at.y }}>
      {rows.length === 0 ? (
        <div style={styles.empty}>Nothing to pick here</div>
      ) : (
        rows.map((row, i) => (
          <div
            key={i}
            role="option"
            aria-selected={i === active}
            style={{ ...styles.row, ...(i === active ? styles.activeRow : {}) }}
            onMouseEnter={() => {
              setActive(i);
              onHover(row.item);
            }}
            onMouseLeave={() => onHover(null)}
            onClick={() => onChoose(row.item)}
          >
            {row.label}
          </div>
        ))
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  list: {
    position: 'fixed',
    zIndex: 50,
    minWidth: 160,
    maxWidth: 280,
    padding: 4,
    background: T.surface,
    border: `1px solid ${T.border}`,
    borderRadius: 6,
    boxShadow: T.shadow,
    fontSize: 12,
    color: T.text,
    userSelect: 'none',
  },
  row: {
    padding: '4px 8px',
    borderRadius: 4,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  activeRow: { background: T.accentSoft },
  empty: { padding: '4px 8px', color: T.textMuted },
};
