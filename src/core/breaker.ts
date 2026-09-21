import { CircuitOpenError, isHttpError } from "../errors.js";
import type { BreakerOptions, CircuitState, ResolvedRequest } from "../types.js";

/**
 * Default failure test.
 *
 * A 4xx means the caller sent something wrong; the server is fine, so it must
 * not count against the circuit. Only 5xx, timeouts and transport failures do.
 */
export function defaultIsFailure(error: unknown): boolean {
  if (isHttpError(error)) return error.status >= 500;
  return true;
}

/** Groups requests by origin, so one bad host cannot trip another. */
export function defaultBreakerKey(request: ResolvedRequest): string {
  try {
    return new URL(request.url).origin;
  } catch {
    return request.url;
  }
}

interface Circuit {
  state: CircuitState;
  failures: number;
  successes: number;
  /** Epoch ms at which an open circuit may be probed. */
  openedUntil: number;
}

/**
 * A per-origin circuit breaker.
 *
 * Retries alone make an outage worse: every client multiplies its load against
 * a service that is already failing. The breaker is what stops that — after
 * enough consecutive failures it fails fast for a cooldown, then lets a single
 * probe through before closing again.
 */
export class CircuitBreaker {
  readonly #circuits = new Map<string, Circuit>();
  readonly #failureThreshold: number;
  readonly #successThreshold: number;
  readonly #resetTimeout: number;
  readonly #onStateChange: BreakerOptions["onStateChange"];

  constructor(options: BreakerOptions = {}) {
    this.#failureThreshold = Math.max(1, options.failureThreshold ?? 5);
    this.#successThreshold = Math.max(1, options.successThreshold ?? 1);
    this.#resetTimeout = Math.max(0, options.resetTimeout ?? 30_000);
    this.#onStateChange = options.onStateChange;
  }

  /** Current state of a circuit, for tests, metrics and health endpoints. */
  stateOf(key: string): CircuitState {
    return this.#circuitFor(key).state;
  }

  /** Forces every circuit closed. */
  reset(): void {
    this.#circuits.clear();
  }

  #circuitFor(key: string): Circuit {
    let circuit = this.#circuits.get(key);
    if (!circuit) {
      circuit = { state: "closed", failures: 0, successes: 0, openedUntil: 0 };
      this.#circuits.set(key, circuit);
    }
    return circuit;
  }

  #transition(circuit: Circuit, state: CircuitState, key: string): void {
    if (circuit.state === state) return;
    circuit.state = state;
    this.#onStateChange?.(state, key);
  }

  /**
   * Throws {@link CircuitOpenError} when the request must not be attempted.
   *
   * An open circuit whose cooldown has elapsed moves to half-open and lets this
   * one request through as a probe.
   */
  assertClosed(key: string, request?: ResolvedRequest, now = Date.now()): void {
    const circuit = this.#circuitFor(key);
    if (circuit.state !== "open") return;

    if (now >= circuit.openedUntil) {
      circuit.successes = 0;
      this.#transition(circuit, "half-open", key);
      return;
    }

    throw new CircuitOpenError(key, circuit.openedUntil - now, request);
  }

  recordSuccess(key: string): void {
    const circuit = this.#circuitFor(key);
    circuit.failures = 0;

    if (circuit.state === "half-open") {
      circuit.successes += 1;
      if (circuit.successes >= this.#successThreshold) {
        circuit.successes = 0;
        this.#transition(circuit, "closed", key);
      }
      return;
    }

    this.#transition(circuit, "closed", key);
  }

  recordFailure(key: string, now = Date.now()): void {
    const circuit = this.#circuitFor(key);

    // A failed probe re-opens immediately; there is no point counting to the
    // threshold again when we already know the service is unhealthy.
    if (circuit.state === "half-open") {
      circuit.openedUntil = now + this.#resetTimeout;
      this.#transition(circuit, "open", key);
      return;
    }

    circuit.failures += 1;
    if (circuit.failures >= this.#failureThreshold) {
      circuit.openedUntil = now + this.#resetTimeout;
      this.#transition(circuit, "open", key);
    }
  }
}
