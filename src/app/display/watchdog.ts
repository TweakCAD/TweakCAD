/**
 * Timers for deadlines that must hold while the page is hidden. The browser
 * throttles a hidden page's own timers (to a second, and after a while to a
 * minute), so a deadline kept by one can come tens of seconds late. The
 * watchdog keeps its deadlines in a worker of its own, whose timers are not
 * throttled with the page, and whose message reaches the page on time.
 */

/** Calls `fn` once `ms` have passed; the function returned cancels it. */
export type After = (ms: number, fn: () => void) => () => void;

/** The page's own timer: on time while the page shows. */
export const pageTimer: After = (ms, fn) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};

/** The part of a worker the watchdog uses. */
export interface WatchdogPort {
  postMessage(message: { id: number; ms?: number; cancel?: true }): void;
  onmessage: ((e: MessageEvent<number>) => void) | null;
}

/** A timer kept by a watchdog worker that `spawn` starts, at the first deadline. */
export function watchdogTimer(
  spawn: () => WatchdogPort = () =>
    new Worker(new URL('./watchdog.worker.ts', import.meta.url), { type: 'module' }) as unknown as WatchdogPort,
): After {
  let port: WatchdogPort | null = null;
  let next = 0;
  const due = new Map<number, () => void>();
  return (ms, fn) => {
    if (!port) {
      port = spawn();
      port.onmessage = (e) => {
        const call = due.get(e.data);
        due.delete(e.data);
        call?.();
      };
    }
    const id = ++next;
    due.set(id, fn);
    port.postMessage({ id, ms });
    return () => {
      if (!due.delete(id)) return;
      port?.postMessage({ id, cancel: true });
    };
  };
}
