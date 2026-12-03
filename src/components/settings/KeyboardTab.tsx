/** Settings › Keyboard: every shortcut, read from the definitions the keys run from. */
import { useMemo } from 'react';
import { shortcutGroups } from '../../app/shortcutList';
import { T } from '../../app/theme/tokens';
import { Section, kit } from './kit';

/** Whether the keyboard is a Mac's, where the shortcuts take Cmd for Ctrl. */
const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);

export function KeyboardTab() {
  const groups = useMemo(() => shortcutGroups(isMac()), []);
  return (
    <div style={kit.tab}>
      {groups.map((group) => (
        <Section key={group.title} title={group.title}>
          <table style={styles.table}>
            <tbody>
              {group.rows.map((row) => (
                <tr key={`${row.keys.join('+')} ${row.label}`}>
                  <td style={styles.keysCell}>
                    {row.keys.map((key, i) => (
                      <span key={key}>
                        {i > 0 && <span style={styles.plus}>+</span>}
                        <kbd style={styles.kbd}>{key}</kbd>
                      </span>
                    ))}
                  </td>
                  <td style={styles.labelCell}>{row.label}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      ))}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  table: {
    borderCollapse: 'collapse',
    width: '100%',
  },
  keysCell: {
    width: 150,
    padding: '4px 8px 4px 0',
    verticalAlign: 'top',
    whiteSpace: 'nowrap',
  },
  labelCell: {
    padding: '4px 0',
    fontSize: 12,
    color: T.text,
    borderBottom: `1px solid ${T.borderSubtle}`,
  },
  kbd: {
    display: 'inline-block',
    minWidth: 18,
    padding: '1px 6px',
    fontFamily: 'ui-monospace, monospace',
    fontSize: 11,
    textAlign: 'center',
    color: T.textStrong,
    background: T.surface3,
    border: `1px solid ${T.border}`,
    borderBottomWidth: 2,
    borderRadius: 4,
  },
  plus: {
    margin: '0 3px',
    fontSize: 11,
    color: T.textMuted,
  },
};
