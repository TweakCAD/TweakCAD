/**
 * Persistent app-level user preferences.
 *
 * NOT a document concern — these settings are per-machine, not part of
 * a `.cadjson`. Persisted to localStorage so they survive reloads.
 *
 * Sections: `ai` (the local MCP bridge: toggle, host, port), `display`
 * (the theme and how bodies are drawn), `grid` (the ground and sketch grid)
 * and `navigation` (how the mouse moves the view). Every field has a check;
 * a stored or patched value that fails it keeps the value before (the
 * default, when read from storage), so a reader never sees one out of range.
 *
 * Readers:
 *  - `SettingsDialog` (mutates via inputs)
 *  - the MCP bridge WebSocket client (whether to connect, and where)
 *  - `app/theme/theme.ts` (which theme to apply), and the snippet in
 *    index.html that applies it before the app loads
 *  - `app/viewport/look.ts` (how the viewport draws) and the viewport's
 *    mouse controls
 */

export type AppSettings = {
  ai: {
    /** When true, the web app attempts to connect to the local MCP bridge over WS. */
    bridgeEnabled: boolean;
    /** WebSocket host the bridge listens on. Default 'localhost'. */
    bridgeHost: string;
    /** WebSocket port the bridge listens on. Default 7788 (matches the bridge CLI default). */
    bridgePort: number;
  };
  display: {
    /** The theme: one by name, or `system` to follow the computer's light or dark setting. */
    theme: ThemeChoice;
    /** The dark theme `system` uses when the computer is set to dark. */
    systemDark: DarkTheme;
    /** How bodies are shaded. */
    shading: Shading;
    /** How far faces darken as they turn from the viewer under metal shading, 0 to 100. */
    falloff: number;
    /** The colour of a body no attribute colours. */
    bodyColor: DefaultBodyColor;
    /** Body edges: always dark, or light on dark bodies. */
    edges: EdgeStyle;
  };
  grid: {
    /** How far the ground grid reaches, and the sketch grid at least, in millimetres. */
    size: number;
    /** Whether the ground grid shows while modelling. */
    visible: boolean;
  };
  navigation: {
    /** Which mouse buttons orbit, pan and zoom. */
    mouse: MousePreset;
    /** Rolling the wheel forward zooms out instead of in. */
    invertZoom: boolean;
    /** The wheel zooms toward the point under the pointer, not the view's centre. */
    zoomToPointer: boolean;
    /** What the view orbits about: the view's centre, or the point under the pointer when the drag starts. */
    orbitAround: OrbitPivot;
  };
};

export type ThemeChoice = 'system' | 'light' | 'graphite' | 'navy';
export type DarkTheme = 'graphite' | 'navy';
/** `metal`: shaded from a picture of a lit metal ball (a matcap). `simple`: lit by the scene's lights. */
export type Shading = 'metal' | 'simple';
export type DefaultBodyColor = 'steel' | 'blue';
/** `dark`: every body's edges are dark. `follow`: edges turn light on dark bodies. */
export type EdgeStyle = 'dark' | 'follow';
export type MousePreset = 'tweakcad' | 'fusion' | 'solidworks' | 'onshape';
export type OrbitPivot = 'center' | 'pointer';

/** The smallest and largest grid size, in millimetres. */
export const GRID_SIZE_RANGE = { min: 10, max: 2000 } as const;

const DEFAULTS: AppSettings = {
  ai: {
    bridgeEnabled: false,
    bridgeHost: 'localhost',
    bridgePort: 7788,
  },
  display: {
    theme: 'system',
    systemDark: 'graphite',
    shading: 'metal',
    falloff: 10,
    bodyColor: 'steel',
    edges: 'dark',
  },
  grid: {
    size: 200,
    visible: true,
  },
  navigation: {
    mouse: 'tweakcad',
    invertZoom: false,
    zoomToPointer: true,
    orbitAround: 'center',
  },
};

type Check = (v: unknown) => boolean;
const oneOf =
  (...values: string[]): Check =>
  (v) =>
    typeof v === 'string' && values.includes(v);
const integerIn =
  (min: number, max: number): Check =>
  (v) =>
    typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const flag: Check = (v) => typeof v === 'boolean';
const text: Check = (v) => typeof v === 'string';

/** What each field accepts. */
const CHECKS: { [S in keyof AppSettings]: { [K in keyof AppSettings[S]]: Check } } = {
  ai: { bridgeEnabled: flag, bridgeHost: text, bridgePort: integerIn(1, 65535) },
  display: {
    theme: oneOf('system', 'light', 'graphite', 'navy'),
    systemDark: oneOf('graphite', 'navy'),
    shading: oneOf('metal', 'simple'),
    falloff: integerIn(0, 100),
    bodyColor: oneOf('steel', 'blue'),
    edges: oneOf('dark', 'follow'),
  },
  grid: { size: integerIn(GRID_SIZE_RANGE.min, GRID_SIZE_RANGE.max), visible: flag },
  navigation: {
    mouse: oneOf('tweakcad', 'fusion', 'solidworks', 'onshape'),
    invertZoom: flag,
    zoomToPointer: flag,
    orbitAround: oneOf('center', 'pointer'),
  },
};

const SECTIONS = Object.keys(DEFAULTS) as (keyof AppSettings)[];

/** A fresh copy of the defaults. */
export function defaultAppSettings(): AppSettings {
  return structuredClone(DEFAULTS);
}

/**
 * `base` with what `patch` sets, field by field; a field missing from the
 * patch, or one its check refuses, keeps `base`'s value.
 */
export function mergeAppSettings(base: AppSettings, patch: unknown): AppSettings {
  const out = structuredClone(base);
  if (!patch || typeof patch !== 'object') return out;
  for (const section of SECTIONS) {
    const given = (patch as Record<string, unknown>)[section];
    if (!given || typeof given !== 'object') continue;
    const target = out[section] as Record<string, unknown>;
    const checks = CHECKS[section] as Record<string, Check>;
    for (const [field, check] of Object.entries(checks)) {
      const value = (given as Record<string, unknown>)[field];
      if (value !== undefined && check(value)) target[field] = value;
    }
  }
  return out;
}

const STORAGE_KEY = 'tweakcad-settings/v1';

let cached: AppSettings | null = null;
const listeners = new Set<(s: AppSettings) => void>();

/**
 * Read the current settings. Returns the cached object; callers must not
 * mutate it.
 */
export function getAppSettings(): Readonly<AppSettings> {
  if (cached) return cached;
  cached = loadFromStorage();
  return cached;
}

/**
 * Patch one or more fields. Pass a partial; missing fields are unchanged,
 * so `setAppSettings({ ai: { bridgePort: 9000 } })` doesn't clobber
 * `ai.bridgeHost`. Triggers all subscribers and writes to localStorage.
 */
export function setAppSettings(patch: DeepPartial<AppSettings>): void {
  const next = mergeAppSettings(getAppSettings(), patch);
  cached = next;
  saveToStorage(next);
  for (const fn of listeners) fn(next);
}

/**
 * Subscribe to settings changes. Returns an unsubscribe function.
 * Safe to call from useSyncExternalStore.
 */
export function subscribeAppSettings(fn: (s: AppSettings) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// --- internals -----------------------------------------------------------

type DeepPartial<T> = T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;

function loadFromStorage(): AppSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    // Fields missing or refused on disk fall back to the defaults.
    return mergeAppSettings(DEFAULTS, raw ? JSON.parse(raw) : null);
  } catch {
    // Storage unavailable or JSON corrupt — use defaults; don't crash.
    return defaultAppSettings();
  }
}

function saveToStorage(s: AppSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // Quota exceeded or storage disabled — silently ignore. The
    // in-memory cache still holds the value for this session.
  }
}
