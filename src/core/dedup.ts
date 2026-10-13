import { CanceledError } from "../errors.js";
import type { CeleroResponse, ResolvedRequest } from "../types.js";
import { unref } from "./timer.js";

interface Flight {
  promise: Promise<CeleroResponse>;
  controller: AbortController;
  /** How many callers are still waiting on this request. */
  refs: number;
}

/**
 * Coalesces identical in-flight requests into a single network call.
 *
 * Joiners are reference-counted: one caller aborting rejects only that caller,
 * and the shared request is aborted only once every joiner has abandoned it.
 * Without that, a single unmounting component would cancel a request its
 * siblings were still waiting on.
 */
export class Deduper {
  readonly #flights = new Map<string, Flight>();

  /** Number of requests currently in flight. Exposed for tests and metrics. */
  get size(): number {
    return this.#flights.size;
  }

  run(
    key: string,
    request: ResolvedRequest,
    signal: AbortSignal | null | undefined,
    send: (signal: AbortSignal) => Promise<CeleroResponse>,
  ): Promise<CeleroResponse> {
    let flight = this.#flights.get(key);

    // A flight whose shared request was already aborted cannot be joined; the
    // next caller starts a fresh one.
    if (flight?.controller.signal.aborted) {
      this.#flights.delete(key);
      flight = undefined;
    }

    if (!flight) {
      const controller = new AbortController();
      const created: Flight = {
        controller,
        refs: 0,
        promise: Promise.resolve().then(() => send(controller.signal)),
      };
      // `finally` returns a fresh promise that rejects too, so the catch has to
      // come after it. Without this an unjoined failure is an unhandled
      // rejection, which crashes a Node process under --unhandled-rejections.
      created.promise
        .finally(() => {
          if (this.#flights.get(key) === created) this.#flights.delete(key);
        })
        .catch(() => undefined);
      this.#flights.set(key, created);
      flight = created;
    }

    return this.#join(flight, request, signal);
  }

  #join(
    flight: Flight,
    request: ResolvedRequest,
    signal: AbortSignal | null | undefined,
  ): Promise<CeleroResponse> {
    flight.refs += 1;

    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      flight.refs -= 1;
      if (flight.refs <= 0) {
        // Deferred by a tick: a caller that detaches and immediately re-joins
        // must not lose the shared flight.
        unref(
          setTimeout(() => {
            if (flight.refs <= 0) flight.controller.abort();
          }, 0),
        );
      }
    };

    if (!signal) return flight.promise.finally(release);

    if (signal.aborted) {
      release();
      return Promise.reject(new CanceledError(request, signal.reason));
    }

    return new Promise<CeleroResponse>((resolve, reject) => {
      const onAbort = () => {
        release();
        reject(new CanceledError(request, signal.reason));
      };
      signal.addEventListener("abort", onAbort, { once: true });

      flight.promise.then(
        (response) => {
          signal.removeEventListener("abort", onAbort);
          release();
          resolve(response);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", onAbort);
          release();
          reject(error);
        },
      );
    });
  }
}
