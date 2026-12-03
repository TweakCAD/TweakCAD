/**
 * ConsolePanel - Bottom collapsible console.
 *
 * Features:
 *   - Collapsible via header click
 *   - Log levels: info, warn, error, success
 *   - Timestamped entries
 *   - Clear button
 *   - Auto-scroll to bottom on new messages
 */

import { useRef, useEffect } from 'react';
import { ChevronUp, ChevronDown, Trash2, Terminal, AlertTriangle, AlertCircle, CheckCircle, Info } from 'lucide-react';
import { T } from '../app/theme/tokens';

export type LogLevel = 'info' | 'warn' | 'error' | 'success';

export interface ConsoleEntry {
  id: string;
  level: LogLevel;
  message: string;
  timestamp: number;
  source: string | undefined;
}

// ---- Helpers ----

function formatTime(ts: number): string {
  const d = new Date(ts);
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  const s = String(d.getSeconds()).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

const levelConfig: Record<LogLevel, { color: string; bg: string; icon: React.ReactNode }> = {
  info: { color: T.textTertiary, bg: 'transparent', icon: <Info size={12} /> },
  warn: { color: T.warningText, bg: T.warningSoft, icon: <AlertTriangle size={12} /> },
  error: { color: T.danger, bg: T.dangerSoft, icon: <AlertCircle size={12} /> },
  success: { color: T.success, bg: T.successSoft, icon: <CheckCircle size={12} /> },
};

// ---- Types ----

interface ConsolePanelProps {
  entries: ConsoleEntry[];
  collapsed: boolean;
  onToggle: () => void;
  onClear: () => void;
}

// ---- Component ----

export function ConsolePanel({ entries, collapsed, onToggle, onClear }: ConsolePanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);

  // Auto-scroll on new entries
  useEffect(() => {
    if (!collapsed && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [entries.length, collapsed]);

  const errorCount = entries.filter((e) => e.level === 'error').length;
  const warnCount = entries.filter((e) => e.level === 'warn').length;

  return (
    <div
      style={{
        ...styles.root,
        height: collapsed ? 28 : 160,
      }}
    >
      {/* Header bar */}
      <button
        style={styles.header}
        onClick={onToggle}
        onMouseEnter={(e) => {
          (e.currentTarget as HTMLButtonElement).style.background = T.surface4;
        }}
        onMouseLeave={(e) => {
          (e.currentTarget as HTMLButtonElement).style.background = T.surface4;
        }}
      >
        <Terminal size={12} style={{ color: T.textMuted }} />
        <span style={styles.headerTitle}>Console</span>

        {/* Status badges */}
        {errorCount > 0 && (
          <span style={{ ...styles.statusBadge, color: T.danger, background: T.dangerSoft }}>
            {errorCount} error{errorCount > 1 ? 's' : ''}
          </span>
        )}
        {warnCount > 0 && (
          <span style={{ ...styles.statusBadge, color: T.warningText, background: T.warningSoft }}>
            {warnCount} warning{warnCount > 1 ? 's' : ''}
          </span>
        )}

        <span style={{ flex: 1 }} />

        {!collapsed && (
          <span
            style={styles.clearBtn}
            onClick={(e) => {
              e.stopPropagation();
              onClear();
            }}
            title="Clear console"
            role="button"
            tabIndex={0}
            onMouseEnter={(e) => {
              (e.currentTarget as HTMLSpanElement).style.color = T.danger;
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLSpanElement).style.color = T.textFaint;
            }}
          >
            <Trash2 size={12} />
          </span>
        )}

        <span style={styles.collapseIcon}>{collapsed ? <ChevronUp size={12} /> : <ChevronDown size={12} />}</span>
      </button>

      {/* Log entries */}
      {!collapsed && (
        <div ref={scrollRef} style={styles.logArea}>
          {entries.length === 0 && <div style={styles.emptyText}>No console output</div>}

          {entries.map((entry) => {
            const cfg = levelConfig[entry.level];
            return (
              <div
                key={entry.id}
                style={{
                  ...styles.logEntry,
                  background: cfg.bg,
                }}
              >
                <span style={{ ...styles.logIcon, color: cfg.color }}>{cfg.icon}</span>
                <span style={styles.logTime}>{formatTime(entry.timestamp)}</span>
                {entry.source && <span style={styles.logSource}>[{entry.source}]</span>}
                <span style={{ ...styles.logMessage, color: cfg.color }}>{entry.message}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---- Styles ----

const styles: Record<string, React.CSSProperties> = {
  root: {
    display: 'flex',
    flexDirection: 'column',
    background: T.surface2,
    borderTop: `1px solid ${T.borderStrong}`,
    transition: 'height 0.15s ease',
    overflow: 'hidden',
    flexShrink: 0,
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    height: 28,
    padding: '0 10px',
    border: 'none',
    background: T.surface4,
    cursor: 'pointer',
    fontSize: 11,
    fontWeight: 600,
    color: T.textTertiary,
    textAlign: 'left',
    width: '100%',
    flexShrink: 0,
    transition: 'background 0.1s',
  },
  headerTitle: {
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    fontSize: 10,
    color: T.textMuted,
  },
  statusBadge: {
    fontSize: 9,
    fontWeight: 600,
    padding: '1px 6px',
    borderRadius: 8,
  },
  clearBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 20,
    height: 20,
    color: T.textFaint,
    cursor: 'pointer',
    borderRadius: 3,
    transition: 'color 0.1s',
  },
  collapseIcon: {
    display: 'inline-flex',
    alignItems: 'center',
    color: T.textDisabled,
  },
  logArea: {
    flex: 1,
    overflow: 'auto',
    padding: '2px 0',
    fontFamily: '"JetBrains Mono", "Fira Code", "Cascadia Code", monospace',
    fontSize: 11,
  },
  logEntry: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 6,
    padding: '2px 10px',
    minHeight: 20,
    lineHeight: '18px',
  },
  logIcon: {
    display: 'inline-flex',
    alignItems: 'center',
    flexShrink: 0,
    marginTop: 3,
  },
  logTime: {
    fontSize: 10,
    color: T.textDisabled,
    flexShrink: 0,
    marginTop: 1,
  },
  logSource: {
    fontSize: 10,
    color: T.textFaint,
    flexShrink: 0,
    marginTop: 1,
  },
  logMessage: {
    flex: 1,
    wordBreak: 'break-word',
  },
  emptyText: {
    padding: '12px',
    color: T.textDisabled,
    fontStyle: 'italic',
    textAlign: 'center',
    fontSize: 11,
  },
};
