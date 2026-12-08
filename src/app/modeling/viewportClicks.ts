/**
 * A panel's own clicks in the viewport: a left click (a press and release
 * that barely moved) goes to the panel with what lies under it, instead of
 * selecting. Drags still orbit, and hovering still highlights.
 *
 * Keys name entities of one evaluation. A click made while a newer
 * evaluation is on its way (just after an edit, or while a preview
 * rebuilds) waits until it is shown and picks again at the same point, so
 * the panel never asks the service about a key of a display it has left
 * behind. While it waits the viewport shows the progress cursor, and a
 * newer click takes its place: only the last click made counts. A panel
 * whose click reads nothing but the display shown (a profile click, which
 * makes its profile from the region rows and boundaries shown) takes it on
 * that display at once, however long the preview builds.
 */
import type { SelectionItem } from '../selection';
import type { AppServices } from '../services';
import type { Viewport, ViewportPointer } from '../viewport/Viewport';

/** Pixels the pointer may move between press and release for a click. */
const CLICK_PIXELS = 3;

/** What a click needs to wait for the newest display. */
export type NewestDisplay = Pick<AppServices, 'scheduler' | 'whenShown'>;

/** The click each viewport is waiting to pick, and the cursor its canvas had before. */
const waiting = new WeakMap<Viewport, { click: object; cursor: string }>();

/** Drops the click `viewport` is waiting to pick, if any, and gives its canvas its cursor back. */
export function dropWaitingClick(viewport: Viewport): void {
  const was = waiting.get(viewport);
  if (!was) return;
  waiting.delete(viewport);
  const canvas = viewport.getCanvas?.();
  if (canvas) canvas.style.cursor = was.cursor;
}

/**
 * Calls `onClick` with what lies under `e`, once the newest display is
 * shown; a click made before then takes the place of one still waiting.
 * `onTheShown` takes it on the display shown now.
 */
export function clickWhenShown(
  services: NewestDisplay,
  viewport: Viewport,
  e: ViewportPointer,
  onClick: (item: SelectionItem | null, e: ViewportPointer) => void,
  onTheShown = false,
): void {
  const before = waiting.get(viewport);
  if (!services.scheduler.busy || onTheShown) {
    dropWaitingClick(viewport);
    onClick(viewport.pickAt(e.clientX, e.clientY), e);
    return;
  }
  const click = {};
  const canvas = viewport.getCanvas?.();
  waiting.set(viewport, { click, cursor: before?.cursor ?? canvas?.style.cursor ?? '' });
  if (canvas) canvas.style.cursor = 'progress';
  void services.whenShown().then(() => {
    if (waiting.get(viewport)?.click !== click) return;
    dropWaitingClick(viewport);
    onClick(viewport.pickAt(e.clientX, e.clientY), e);
  });
}

/**
 * Takes the viewport's left clicks for `onClick`. With `gizmo`, a press
 * on one of its handles (it is dragging by then) and the drag that
 * follows are the gizmo's: they neither orbit nor click. `onMove` is told
 * where the pointer moves while no button is pressed. `onTheShown` says
 * whether a click is taken on the display shown, without waiting for a
 * newer one.
 */
export function takeClicks(
  services: NewestDisplay,
  viewport: Viewport,
  onClick: (item: SelectionItem | null, e: ViewportPointer) => void,
  gizmo?: () => boolean,
  onMove?: (e: ViewportPointer) => void,
  onTheShown?: () => boolean,
): () => void {
  let down: { x: number; y: number } | null = null;
  let dragging = false;
  const handler = (e: ViewportPointer): boolean => {
    // An item chosen from the Select Other list is a click on it, made on the display shown.
    if (e.type === 'choose') {
      dropWaitingClick(viewport);
      onClick(e.item ?? null, e);
      return true;
    }
    if (e.type === 'move') {
      if (dragging) viewport.requestRender();
      else if (!down) onMove?.(e);
      return dragging;
    }
    if (e.button !== 0) return false;
    if (e.type === 'down') {
      dragging = gizmo?.() ?? false;
      down = { x: e.clientX, y: e.clientY };
      return dragging;
    }
    if (dragging) {
      dragging = false;
      down = null;
      return true;
    }
    const from = down;
    down = null;
    if (!from || Math.hypot(e.clientX - from.x, e.clientY - from.y) > CLICK_PIXELS) return false;
    clickWhenShown(services, viewport, e, onClick, onTheShown?.() ?? false);
    return true;
  };
  viewport.setPointerHandler(handler);
  return () => {
    dropWaitingClick(viewport);
    viewport.setPointerHandler(null);
  };
}
