import type { Interceptor, InterceptorManager } from "./types.js";

/**
 * An ordered registry of interceptor handlers.
 *
 * Ejected slots are nulled rather than spliced out so previously issued ids
 * keep pointing at the same handler for the life of the client.
 */
export class InterceptorRegistry<V> implements InterceptorManager<V> {
  #handlers: Array<Interceptor<V> | null> = [];

  use(
    onFulfilled?: (value: V) => V | Promise<V>,
    onRejected?: (error: unknown) => unknown,
  ): number {
    this.#handlers.push({ onFulfilled, onRejected });
    return this.#handlers.length - 1;
  }

  eject(id: number): void {
    if (id >= 0 && id < this.#handlers.length) this.#handlers[id] = null;
  }

  clear(): void {
    this.#handlers = [];
  }

  /** Registered handlers in registration order, holes removed. */
  list(): Array<Interceptor<V>> {
    return this.#handlers.filter((handler): handler is Interceptor<V> => handler !== null);
  }

  /** Copies the current handlers into a new registry, for `client.extend()`. */
  fork(): InterceptorRegistry<V> {
    const forked = new InterceptorRegistry<V>();
    for (const handler of this.list()) forked.use(handler.onFulfilled, handler.onRejected);
    return forked;
  }
}
