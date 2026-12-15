/**
 * A development-only handle on `window.__TWEAKCAD__`, for driving the app
 * from the browser console or an automated browser: open a document from
 * text, read the saved text and the display, wait for rebuilds, and export
 * as the Export menu does, without the browser's Save dialog.
 */
import type { Display, ExportFormat, Key } from '@tweakcad/worker/src/v2/service/types';
import type { ExportIncludes } from './services';
import type { AppServices } from './services';
import type { SelectionItem } from './selection';
import type { FileOutcome } from './storage/session';
import type { Viewport } from './viewport/Viewport';

export interface DevHandle {
  services: AppServices;
  /** Opens a `.cadjson` text as if it were picked from disk. */
  openText(text: string, filename?: string): FileOutcome;
  /** The document as Save writes it. */
  save(): string;
  display(): Display | null;
  /** Resolves once the newest document is shown. */
  idle(): Promise<void>;
  viewport(): Viewport | null;
  /** What a click at a client point would select. */
  pickAt(clientX: number, clientY: number): SelectionItem | null;
  /**
   * The shown model as the Export menu writes it, through the same path
   * (`exportShown`), as bytes, or as base64 with `base64`. `bodies` names
   * the shown bodies to write, by key or by their name in the browser
   * ("Body 2"); all shown bodies by default. `include` is the assembly
   * choice the Export menu asks for.
   */
  export(format: ExportFormat, options?: DevExportOptions): Promise<Uint8Array | string>;
  undo(): boolean;
  redo(): boolean;
}

export interface DevExportOptions {
  bodies?: readonly (Key | string)[];
  include?: ExportIncludes;
  base64?: boolean;
}

/** The keys of the shown bodies `bodies` names, by key or by name; throws naming one that is not shown. */
function bodyKeys(display: Display | null, bodies: readonly (Key | string)[]): Key[] {
  const shown = (display?.definitions ?? []).flatMap((d) => d.bodies);
  return bodies.map((b) => {
    const found = shown.find((s) => (typeof b === 'number' ? s.key === b : s.name === b));
    if (!found) throw new Error(`${String(b)} is not a shown body`);
    return found.key;
  });
}

/** Bytes as base64. */
function base64Of(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

declare global {
  interface Window {
    __TWEAKCAD__?: DevHandle;
  }
}

export function installDevHandle(services: AppServices, viewport: () => Viewport | null): () => void {
  const handle: DevHandle = {
    services,
    openText: (text, filename) => services.session.openText(text, filename ? { filename, handle: null } : undefined),
    save: () => services.editor.save(),
    display: () => services.display.getState().display,
    idle: () => services.whenShown(),
    viewport,
    pickAt: (x, y) => viewport()?.pickAt(x, y) ?? null,
    export: async (format, options = {}) => {
      await services.whenShown();
      const keys = options.bodies ? bodyKeys(services.display.getState().display, options.bodies) : undefined;
      const bytes = await services.exportShown(format, options.include, keys);
      return options.base64 ? base64Of(bytes) : bytes;
    },
    undo: () => services.editor.undo(),
    redo: () => services.editor.redo(),
  };
  window.__TWEAKCAD__ = handle;
  return () => {
    if (window.__TWEAKCAD__ === handle) delete window.__TWEAKCAD__;
  };
}
