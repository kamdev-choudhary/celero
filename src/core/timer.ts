/**
 * Detaches a timer from the event loop where the runtime allows it.
 *
 * Without this a pending retry backoff or cache sweep keeps a Node process
 * alive after its work is done. Browsers have no `unref`, so this is a no-op
 * there.
 */
export function unref<T>(timer: T): T {
  (timer as { unref?: () => void }).unref?.();
  return timer;
}
