/**
 * Which theme the editor shows, and keeping <html data-theme> on it. The
 * choice is the `display` section of the app settings; `system` follows the
 * computer's light or dark setting, using the chosen dark theme at night.
 * index.html applies the same rule before the app loads, so the first frame
 * has the right colours.
 */
import { getAppSettings, subscribeAppSettings, type AppSettings } from '../../storage/appSettings';

export type Theme = 'light' | 'graphite' | 'navy';

const THEMES: readonly string[] = ['light', 'graphite', 'navy'];

/** The theme a display setting shows, given whether the computer prefers dark. */
export function resolveTheme(display: AppSettings['display'], prefersDark: boolean): Theme {
  const dark: Theme = THEMES.includes(display.systemDark) ? display.systemDark : 'graphite';
  if (display.theme === 'system') return prefersDark ? dark : 'light';
  return THEMES.includes(display.theme) ? (display.theme as Theme) : 'light';
}

const DARK_QUERY = '(prefers-color-scheme: dark)';

/** The theme showing now. */
export function currentTheme(): Theme {
  const prefersDark = typeof matchMedia === 'function' && matchMedia(DARK_QUERY).matches;
  return resolveTheme(getAppSettings().display, prefersDark);
}

const listeners = new Set<(theme: Theme) => void>();

/** Calls `fn` with the theme each time it changes. Returns an unsubscribe function. */
export function subscribeTheme(fn: (theme: Theme) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Puts the current theme on <html> now and whenever the setting or the
 * computer's preference changes. Returns a function that stops following.
 */
export function followTheme(root: HTMLElement = document.documentElement): () => void {
  let shown: Theme | null = null;
  const apply = () => {
    const theme = currentTheme();
    if (theme === shown) return;
    shown = theme;
    root.dataset.theme = theme;
    for (const fn of listeners) fn(theme);
  };
  apply();
  const stopSettings = subscribeAppSettings(apply);
  const query = typeof matchMedia === 'function' ? matchMedia(DARK_QUERY) : null;
  query?.addEventListener('change', apply);
  return () => {
    stopSettings();
    query?.removeEventListener('change', apply);
  };
}
