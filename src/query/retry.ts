import { sleep } from "../core/signal.js";
import { mustPauseRetries, waitForOnline } from "./focus.js";
import type { NetworkMode } from "./types.js";

/** The reason an aborted signal carries, with a usable fallback. */
function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}

/** The retry knobs shared by queries and mutations. */
export interface RetryPolicy<TError = unknown> {
  /** Attempts after the first. `false` disables retrying. */
  retry?: number | false | ((failureCount: number, error: TError) => boolean);
  /** Backoff in ms, or a function of the attempt. */
  retryDelay?: number | ((failureCount: number, error: TError) => number);
}

/** Decides whether a failed attempt should be tried again. */
export function shouldRetry<TError>(
  policy: RetryPolicy<TError>,
  fallbackAttempts: number,
  failureCount: number,
  error: TError,
): boolean {
  const retry = policy.retry ?? fallbackAttempts;
  if (retry === false) return false;
  if (typeof retry === "number") return failureCount <= retry;
  return retry(failureCount, error);
}

/** Exponential backoff from 1s, capped at 30s, unless overridden. */
export function retryDelay<TError>(
  policy: RetryPolicy<TError>,
  failureCount: number,
  error: TError,
): number {
  const delay = policy.retryDelay;
  if (typeof delay === "number") return delay;
  if (typeof delay === "function") return delay(failureCount, error);
  return Math.min(1000 * 2 ** (failureCount - 1), 30_000);
}

/** Connectivity handling for {@link withRetry}. */
export interface RetryNetworkOptions {
  /**
   * Retries pause while offline unless this is `"always"`. Defaults to
   * `"online"`.
   */
  networkMode?: NetworkMode;
  /** Called when a retry starts waiting for the network. */
  onPause?: () => void;
  /** Called when the network returns and the retry goes ahead. */
  onContinue?: () => void;
}

/**
 * Runs an operation, retrying per the policy.
 *
 * Shared by queries (which default to 3 attempts) and mutations (which default
 * to none, because a write is not safe to replay).
 */
export async function withRetry<T, TError = unknown>(
  run: () => T | Promise<T>,
  policy: RetryPolicy<TError>,
  fallbackAttempts: number,
  signal: AbortSignal,
  onFailure?: (failureCount: number, error: TError) => void,
  network: RetryNetworkOptions = {},
): Promise<T> {
  let failureCount = 0;

  for (;;) {
    // Check before running, not only after. A caller that cancels between
    // scheduling and execution hands `run` an already-aborted signal, and an
    // `abort` listener registered at that point never fires — so waiting on one
    // would hang forever.
    if (signal.aborted) throw abortReason(signal);

    try {
      return await run();
    } catch (error) {
      if (signal.aborted) throw error;

      failureCount += 1;
      onFailure?.(failureCount, error as TError);

      if (!shouldRetry(policy, fallbackAttempts, failureCount, error as TError)) throw error;
      await sleep(retryDelay(policy, failureCount, error as TError), signal);

      // A retry that cannot reach the network would only burn the budget and
      // report a failure the user can do nothing about. Wait for it instead;
      // the signal still cancels the wait.
      if (mustPauseRetries(network.networkMode)) {
        network.onPause?.();
        await waitForOnline(signal);
        network.onContinue?.();
      }
    }
  }
}
