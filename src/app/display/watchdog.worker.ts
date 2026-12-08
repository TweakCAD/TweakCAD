/**
 * The watchdog's worker: answers each `{ id, ms }` with `id` once `ms` have
 * passed. A worker's timers keep time while the page is hidden; the page's
 * own are throttled then.
 */
const timers = new Map<number, ReturnType<typeof setTimeout>>();

self.onmessage = (e: MessageEvent<{ id: number; ms?: number; cancel?: true }>) => {
  const { id, ms, cancel } = e.data;
  const was = timers.get(id);
  if (was !== undefined) clearTimeout(was);
  timers.delete(id);
  if (cancel) return;
  timers.set(
    id,
    setTimeout(() => {
      timers.delete(id);
      self.postMessage(id);
    }, ms ?? 0),
  );
};
