/**
 * App-level Settings dialog.
 *
 * Native `<dialog>` modal (same pattern as ParametersDialog) with a
 * vertical tab nav on the left and a content pane on the right. Tabs, each
 * in `settings/`: Appearance (the theme), Display (how bodies are drawn),
 * View and navigation (the mouse), Grid, Keyboard (every shortcut) and AI
 * (the local MCP bridge connection). Another tab is one entry in TABS.
 *
 * Writes go straight to the localStorage-backed appSettings store via
 * `setAppSettings`. No Apply/Revert button — the MCP bridge settings
 * are observable in-place (toggling the checkbox flips the bridge-
 * client's connection state on the next render) so debounced
 * commit-on-blur feels right; an explicit Apply would add ceremony
 * without payoff. Future tabs with risky settings (e.g. "wipe local
 * storage") can opt into a confirm step.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Grid3x3, Keyboard, Mouse, Palette, Sparkles, X } from 'lucide-react';
import { T } from '../app/theme/tokens';
import { AiTab } from './settings/AiTab';
import { AppearanceTab } from './settings/AppearanceTab';
import { DisplayTab } from './settings/DisplayTab';
import { GridTab } from './settings/GridTab';
import { KeyboardTab } from './settings/KeyboardTab';
import { NavigationTab } from './settings/NavigationTab';

type TabId = 'appearance' | 'display' | 'navigation' | 'grid' | 'keyboard' | 'ai';

const TABS: Array<{ id: TabId; label: string; icon: React.ReactNode; content: () => React.ReactNode }> = [
  { id: 'appearance', label: 'Appearance', icon: <Palette size={14} />, content: () => <AppearanceTab /> },
  { id: 'display', label: 'Display', icon: <Box size={14} />, content: () => <DisplayTab /> },
  { id: 'navigation', label: 'View and navigation', icon: <Mouse size={14} />, content: () => <NavigationTab /> },
  { id: 'grid', label: 'Grid', icon: <Grid3x3 size={14} />, content: () => <GridTab /> },
  { id: 'keyboard', label: 'Keyboard', icon: <Keyboard size={14} />, content: () => <KeyboardTab /> },
  { id: 'ai', label: 'AI', icon: <Sparkles size={14} />, content: () => <AiTab /> },
];

// ---- Dialog component ----

type DialogProps = {
  open: boolean;
  onClose: () => void;
};

export function SettingsDialog({ open, onClose }: DialogProps) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>('appearance');

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  // Reset to the first tab when re-opening, so the dialog always opens on
  // the same pane.
  //
  // Adjusted during render rather than in an effect: an effect would paint
  // the stale tab first and then immediately re-render with the right one.
  // This is react.dev's "adjusting state when a prop changes" pattern —
  // React discards the in-progress render and retries with the new state
  // before touching the DOM, so there's no visible intermediate frame.
  const [lastOpen, setLastOpen] = useState(open);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) setActiveTab('appearance');
  }

  const onDialogClick = useCallback(
    (e: React.MouseEvent<HTMLDialogElement>) => {
      // Click on the backdrop (the dialog element itself, not its
      // children) closes the modal — matches the rest of the app.
      if (e.target === e.currentTarget) onClose();
    },
    [onClose],
  );

  const onDialogCancel = useCallback(
    (e: React.SyntheticEvent<HTMLDialogElement>) => {
      e.preventDefault();
      onClose();
    },
    [onClose],
  );

  return (
    <dialog ref={ref} onClick={onDialogClick} onCancel={onDialogCancel} style={styles.dialog}>
      <div style={styles.body}>
        <div style={styles.header}>
          <h2 style={styles.title}>Settings</h2>
          <button type="button" onClick={onClose} style={styles.closeBtn} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div style={styles.layout}>
          {/* Tab nav */}
          <nav style={styles.tabNav} aria-label="Settings sections">
            {TABS.map((tab) => (
              <TabButton
                key={tab.id}
                label={tab.label}
                icon={tab.icon}
                active={activeTab === tab.id}
                onClick={() => setActiveTab(tab.id)}
              />
            ))}
          </nav>

          {/* Content pane */}
          <div style={styles.pane}>{TABS.find((tab) => tab.id === activeTab)?.content()}</div>
        </div>
      </div>
    </dialog>
  );
}

// ---- Imperative hook (matches useParametersEditor pattern) ----

export function useSettingsDialog(): { open: () => void; element: React.ReactElement } {
  const [isOpen, setIsOpen] = useState(false);
  const open = useCallback(() => setIsOpen(true), []);
  const onClose = useCallback(() => setIsOpen(false), []);
  const element = <SettingsDialog open={isOpen} onClose={onClose} />;
  return { open, element };
}

// ---- Sub-components ----

function TabButton({
  label,
  icon,
  active,
  onClick,
}: {
  label: string;
  icon: React.ReactNode;
  active: boolean;
  onClick: () => void;
}) {
  const [hover, setHover] = useState(false);
  const bg = active ? T.accentSoft : hover ? T.surface4 : 'transparent';
  const color = active ? T.accent : T.textSecondary;
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{ ...styles.tabBtn, background: bg, color }}
    >
      <span style={styles.tabBtnIcon}>{icon}</span>
      <span>{label}</span>
    </button>
  );
}

// ---- Styles ----

const styles: Record<string, React.CSSProperties> = {
  dialog: {
    inset: 0,
    margin: 'auto',
    width: 'min(96vw, 720px)',
    // One size for every tab; a long tab scrolls inside its pane.
    height: 'min(85vh, 560px)',
    padding: 0,
    border: 'none',
    borderRadius: 10,
    boxShadow: `0 20px 50px ${T.shadowStrong}`,
    background: T.surface,
    color: T.text,
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  },
  body: {
    padding: '16px 18px 18px 18px',
    boxSizing: 'border-box',
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    minHeight: 0,
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    margin: 0,
    fontSize: 15,
    fontWeight: 600,
    color: T.textStrong,
  },
  closeBtn: {
    width: 26,
    height: 26,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'transparent',
    border: 'none',
    color: T.textTertiary,
    cursor: 'pointer',
    borderRadius: 4,
  },
  layout: {
    display: 'flex',
    gap: 14,
    flex: 1,
    minHeight: 0,
  },
  tabNav: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    minWidth: 130,
    borderRight: `1px solid ${T.borderSubtle}`,
    paddingRight: 8,
  },
  tabBtn: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '6px 10px',
    border: '1px solid transparent',
    borderRadius: 4,
    cursor: 'pointer',
    fontFamily: 'inherit',
    fontSize: 12,
    fontWeight: 500,
    textAlign: 'left',
  },
  tabBtnIcon: {
    display: 'inline-flex',
    alignItems: 'center',
  },
  pane: {
    flex: 1,
    minWidth: 0,
    overflow: 'auto',
  },
};
