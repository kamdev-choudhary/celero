import { Listeners } from "./notify.js";
import type { NetworkMode } from "./types.js";

/**
 * Tracks window focus and network availability.
 *
 * Both degrade to "always focused, always online" off the browser, so server
 * and test environments behave predictably instead of never refetching.
 */
class EventManager {
  readonly #listeners = new Listeners();
  #value: boolean;
  #cleanup: (() => void) | undefined;
  #setup: (notify: () => void) => (() => void) | undefined;

  constructor(initial: boolean, setup: (notify: () => void) => (() => void) | undefined) {
    this.#value = initial;
    this.#setup = setup;
  }

  get value(): boolean {
    return this.#value;
  }

  /** Overrides the detected value. Useful in tests and non-browser hosts. */
  set(value: boolean): void {
    if (this.#value === value) return;
    this.#value = value;
    this.#listeners.emit();
  }

  subscribe(listener: () => void): () => void {
    const remove = this.#listeners.add(listener);

    // Attach the DOM listeners lazily, only while something cares.
    if (this.#listeners.size === 1) {
      this.#cleanup = this.#setup(() => this.#listeners.emit());
    }

    return () => {
      remove();
      if (this.#listeners.size === 0) {
        this.#cleanup?.();
        this.#cleanup = undefined;
      }
    };
  }
}

export const focusManager = new EventManager(true, (notify) => {
  if (typeof document === "undefined" || typeof window === "undefined") return undefined;

  const onVisible = () => {
    if (document.visibilityState === "visible") notify();
  };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("focus", onVisible);

  return () => {
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("focus", onVisible);
  };
});

export const onlineManager = new EventManager(
  // `!== false`, not a plain read: Node has a `navigator` with no
  // `onLine` at all, and `undefined` must mean online, not offline.
  typeof navigator === "undefined" ? true : navigator.onLine !== false,
  (notify) => {
    if (typeof window === "undefined") return undefined;

    const onOnline = () => {
      onlineManager.set(true);
      notify();
    };
    const onOffline = () => onlineManager.set(false);

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);

    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  },
);

/**
 * True when a request in this network mode has to wait for connectivity.
 *
 * Shared by queries, which pause, and mutations, which queue — so the two can
 * never disagree about what "offline" means.
 */
export function mustWaitForNetwork(networkMode: NetworkMode | undefined): boolean {
  return (networkMode ?? "online") === "online" && !onlineManager.value;
}

/**
 * True when a *retry* in this network mode has to wait for connectivity.
 *
 * Wider than {@link mustWaitForNetwork}: `"offlineFirst"` always makes its
 * first attempt — a service worker or HTTP cache may answer it — but once that
 * fails while offline, retrying is as pointless as it is in `"online"` mode.
 */
export function mustPauseRetries(networkMode: NetworkMode | undefined): boolean {
  return networkMode !== "always" && !onlineManager.value;
}

/**
 * Resolves once the network is believed reachable.
 *
 * Rejects with the signal's reason if it aborts first, so a paused fetch or
 * mutation stays cancelable while it waits.
 */
export function waitForOnline(signal?: AbortSignal): Promise<void> {
  if (onlineManager.value) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(signal.reason);

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      unsubscribe();
      reject(signal?.reason);
    };
    const unsubscribe = onlineManager.subscribe(() => {
      if (!onlineManager.value) return;
      unsubscribe();
      signal?.removeEventListener("abort", onAbort);
      resolve();
    });
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * True when the document is focused, or when there is no document.
 *
 * @deprecated Read `focusManager.value` instead. This is the same value behind
 * a second name, and the manager is what you need anyway to subscribe or to
 * override the flag in a test.
 */
export function isFocused(): boolean {
  return focusManager.value;
}

/**
 * True when the network is believed to be reachable.
 *
 * @deprecated Read `onlineManager.value` instead — see {@link isFocused}.
 */
export function isOnline(): boolean {
  return onlineManager.value;
}
