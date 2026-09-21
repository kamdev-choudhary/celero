import { CanceledError } from "../errors.js";
import type { CeleroResponse, ResolvedRequest } from "../types.js";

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

    if (!flight) {
      const controller = new AbortController();
      const created: Flight = {
        controller,
        refs: 0,
        promise: Promise.resolve().then(() => send(controller.signal)),
      };
      // Never let an unobserved rejection escape before a joiner attaches.
      created.promise.catch(() => undefined);
      void created.promise.finally(() => {
        if (this.#flights.get(key) === created) this.#flights.delete(key);
      });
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
      // The last caller to leave turns the lights off.
      if (flight.refs <= 0) flight.controller.abort();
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
