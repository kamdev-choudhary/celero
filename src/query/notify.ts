type Callback = () => void;

/**
 * Coalesces notifications so a burst of cache writes produces one render pass.
 *
 * Invalidating twenty queries at once would otherwise notify every observer
 * twenty times. Batching flushes them together on the microtask queue, which
 * is also what lets a framework binding schedule a single update.
 */
class NotifyManager {
  #queue: Callback[] = [];
  #depth = 0;
  #scheduled = false;
  #schedule: (flush: Callback) => void = (flush) => queueMicrotask(flush);

  /** Replaces the scheduler, for a framework that batches its own updates. */
  setScheduler(schedule: (flush: Callback) => void): void {
    this.#schedule = schedule;
  }

  /** Runs `fn`, holding notifications until it returns. */
  batch<T>(fn: () => T): T {
    this.#depth += 1;
    try {
      return fn();
    } finally {
      this.#depth -= 1;
      if (this.#depth === 0) this.flush();
    }
  }

  /** Queues a notification, or runs it now when nothing is batching. */
  schedule(callback: Callback): void {
    if (this.#depth > 0) {
      this.#queue.push(callback);
      return;
    }

    this.#queue.push(callback);
    if (this.#scheduled) return;
    this.#scheduled = true;
    this.#schedule(() => this.flush());
  }

  /** Delivers everything queued so far. */
  flush(): void {
    const queue = this.#queue;
    this.#queue = [];
    this.#scheduled = false;
    for (const callback of queue) callback();
  }
}

export const notifyManager = new NotifyManager();

/**
 * A set of listeners with the subscribe/emit plumbing every store here needs.
 *
 * `emit` delivers synchronously; `schedule` goes through {@link notifyManager}
 * so it coalesces with the rest of a batch.
 */
export class Listeners<TArgs extends unknown[] = []> {
  readonly #set = new Set<(...args: TArgs) => void>();

  get size(): number {
    return this.#set.size;
  }

  /** Adds a listener and returns the function that removes it. */
  add(listener: (...args: TArgs) => void): () => void {
    this.#set.add(listener);
    return () => {
      this.#set.delete(listener);
    };
  }

  emit(...args: TArgs): void {
    for (const listener of this.#set) listener(...args);
  }

  schedule(...args: TArgs): void {
    for (const listener of this.#set) notifyManager.schedule(() => listener(...args));
  }

  clear(): void {
    this.#set.clear();
  }
}
