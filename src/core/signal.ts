import { unref } from "./timer.js";

/** Reason attached to an abort raised by Celero's own timeout. */
export const TIMEOUT_REASON = Symbol.for("celero.timeout");

/** A composed abort signal plus the bookkeeping needed to tear it down. */
export interface AbortHandle {
  /** Signal to hand to `fetch`, or `undefined` when nothing can abort. */
  signal: AbortSignal | undefined;
  /** True once this request's own timeout fired. */
  readonly timedOut: boolean;
  /** Clears the timer and detaches listeners. Always call it. */
  dispose(): void;
}

const NOOP_HANDLE: AbortHandle = {
  signal: undefined,
  timedOut: false,
  dispose() {},
};

/**
 * Composes the caller's signal with a per-attempt timeout.
 *
 * Owning the controller — rather than using `AbortSignal.timeout` directly —
 * is what lets the pipeline tell "the user canceled" apart from "we timed out",
 * and those two cases need very different errors and retry behaviour.
 */
export function createAbortHandle(
  timeout: number,
  external: AbortSignal | null | undefined,
): AbortHandle {
  if (timeout <= 0 && !external) return NOOP_HANDLE;

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(external?.reason);
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  if (timeout > 0) {
    // Never hold a Node process open purely for a pending request timeout.
    timer = unref(
      setTimeout(() => {
        timedOut = true;
        controller.abort(TIMEOUT_REASON);
      }, timeout),
    );
  }

  if (external) {
    if (external.aborted) onExternalAbort();
    else external.addEventListener("abort", onExternalAbort, { once: true });
  }

  return {
    signal: controller.signal,
    get timedOut() {
      return timedOut;
    },
    dispose() {
      if (timer !== undefined) clearTimeout(timer);
      external?.removeEventListener("abort", onExternalAbort);
    },
  };
}

/**
 * True when a thrown value is an abort rather than a transport failure.
 *
 * Checked by name, not `instanceof DOMException`: undici, polyfills and
 * test doubles all throw abort errors that are not `DOMException`s.
 */
export function isAbortError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name = (error as { name?: unknown }).name;
  return name === "AbortError" || name === "TimeoutError";
}

/** Sleeps, rejecting early if the signal aborts so retries stay cancelable. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }

    const timer = unref(setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms));

    function onAbort() {
      clearTimeout(timer);
      reject(signal?.reason);
    }

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
