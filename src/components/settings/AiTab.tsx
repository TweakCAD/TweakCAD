/** Settings › AI: the local MCP bridge connection. */
import { useCallback, useState } from 'react';
import { useAppSettings } from '../../hooks/useAppSettings';
import { setAppSettings } from '../../storage/appSettings';
import { T } from '../../app/theme/tokens';
import { kit } from './kit';

export function AiTab() {
  const settings = useAppSettings();
  const ai = settings.ai;

  // Port input uses a local draft string so the user can clear / re-type
  // without intermediate values being committed. Valid integers commit
  // immediately on change (no blur dance — commit-on-change is friendlier
  // for settings and avoids React-event-dispatch edge cases we hit when
  // bridging dispatched synthetic events through the SyntheticEvent
  // wrapper).
  const [portDraft, setPortDraft] = useState(String(ai.bridgePort));

  // Re-sync the draft if the store changes from outside (e.g. another
  // tab in the same browser, or a settings reset). Adjusted during render
  // for the same reason as the tab reset above — an effect would show the
  // stale port for one frame.
  const [lastBridgePort, setLastBridgePort] = useState(ai.bridgePort);
  if (ai.bridgePort !== lastBridgePort) {
    setLastBridgePort(ai.bridgePort);
    setPortDraft(String(ai.bridgePort));
  }

  const onPortChange = useCallback((raw: string) => {
    setPortDraft(raw);
    const n = Number(raw);
    if (Number.isInteger(n) && n > 0 && n < 65536) {
      setAppSettings({ ai: { bridgePort: n } });
    }
    // Invalid (e.g. mid-edit "" or "abc") → draft updates but the store
    // keeps the last valid value. No reset; the user can fix the typo
    // without losing focus.
  }, []);

  return (
    <div style={kit.tab}>
      <h3 style={kit.sectionTitle}>Local AI Bridge (MCP)</h3>
      <p style={kit.sectionLead}>
        Connect this CAD app to any <strong>MCP-capable AI assistant</strong> (Claude Desktop, Claude Code, Cursor,
        Codex, VS Code...) via a local bridge process. The assistant can then inspect and modify your project through
        the same commands the human UI uses.
      </p>

      {/* Toggle uses a sibling label (htmlFor) rather than a wrapping
          label so a programmatic click on the input doesn't bubble to
          a containing label and re-fire the label's activation behavior
          (which would toggle the checkbox a second time, undoing the
          first toggle). Clicking the label text still works via the
          for/id association. */}
      <div style={styles.toggleRow}>
        <input
          id="bridge-enabled"
          type="checkbox"
          checked={ai.bridgeEnabled}
          onChange={(e) => setAppSettings({ ai: { bridgeEnabled: e.target.checked } })}
          style={styles.checkbox}
        />
        <label htmlFor="bridge-enabled" style={styles.toggleLabel}>
          Enable AI bridge
        </label>
        <span style={styles.toggleHint}>When enabled, the app probes the WebSocket address below on startup.</span>
      </div>

      <div style={kit.fields}>
        <label style={kit.fieldLabel} htmlFor="bridge-host">
          Host
        </label>
        <input
          id="bridge-host"
          type="text"
          value={ai.bridgeHost}
          onChange={(e) => setAppSettings({ ai: { bridgeHost: e.target.value } })}
          disabled={!ai.bridgeEnabled}
          style={{ ...kit.input, ...(ai.bridgeEnabled ? {} : kit.inputDisabled) }}
        />

        <label style={kit.fieldLabel} htmlFor="bridge-port">
          Port
        </label>
        <input
          id="bridge-port"
          type="number"
          value={portDraft}
          onChange={(e) => onPortChange(e.target.value)}
          disabled={!ai.bridgeEnabled}
          min={1}
          max={65535}
          style={{ ...kit.input, ...(ai.bridgeEnabled ? {} : kit.inputDisabled) }}
        />
      </div>

      <div style={styles.helpBox}>
        <div style={styles.helpTitle}>Quick start</div>
        <ol style={styles.helpList}>
          <li>
            In a terminal, run:&nbsp;
            <code style={styles.code}>npx @tweakcad/mcp-bridge --port {ai.bridgePort}</code>
          </li>
          <li>Enable the toggle above.</li>
          <li>
            Register the bridge in your assistant's MCP server config (see the bridge's README for client-specific
            snippets: Claude Desktop, Cursor, VS Code, etc.).
          </li>
        </ol>
        <div style={styles.helpFootnote}>
          The bridge holds no state; it relays tool calls between the assistant and this tab. If the tab closes, the
          assistant will see a "no active session" error until you re-open the app.
        </div>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  toggleRow: {
    display: 'grid',
    gridTemplateColumns: 'auto auto 1fr',
    alignItems: 'center',
    gap: 8,
    padding: '8px 10px',
    background: T.surface2,
    border: `1px solid ${T.borderSubtle}`,
    borderRadius: 6,
    cursor: 'pointer',
  },
  checkbox: {
    width: 14,
    height: 14,
    cursor: 'pointer',
  },
  toggleLabel: {
    fontSize: 12,
    fontWeight: 500,
    color: T.textStrong,
  },
  toggleHint: {
    fontSize: 11,
    color: T.textMuted,
    justifySelf: 'end',
    textAlign: 'right',
  },
  helpBox: {
    padding: '10px 12px',
    background: T.surface2,
    border: `1px solid ${T.border}`,
    borderRadius: 6,
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  },
  helpTitle: {
    fontSize: 11,
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    color: T.textTertiary,
  },
  helpList: {
    margin: 0,
    paddingLeft: 18,
    fontSize: 12,
    color: T.text,
    lineHeight: 1.6,
  },
  code: {
    fontFamily: 'ui-monospace, monospace',
    fontSize: 11,
    background: T.surface4,
    padding: '1px 5px',
    borderRadius: 3,
    color: T.textStrong,
  },
  helpFootnote: {
    fontSize: 11,
    color: T.textTertiary,
    fontStyle: 'italic',
  },
};
