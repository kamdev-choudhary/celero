import { withRetry } from "./retry.js";
import type { MutationOptions, MutationState } from "./types.js";

/**
 * A single mutation, with optimistic-update support.
 *
 * The `onMutate` → `onError` pairing is the contract that makes optimistic
 * updates safe: whatever `onMutate` returns is handed back to `onError`, so a
 * rollback always has the exact prior value to restore.
 */
export class Mutation<TData = unknown, TError = unknown, TVariables = unknown, TContext = unknown> {
  state: MutationState<TData, TError, TVariables> = {
    status: "idle",
    data: undefined,
    error: undefined,
    variables: undefined,
    submittedAt: 0,
    isPending: false,
  };

  readonly #options: MutationOptions<TData, TError, TVariables, TContext>;
  readonly #listeners = new Set<(state: MutationState<TData, TError, TVariables>) => void>();
  #controller: AbortController | undefined;

  constructor(options: MutationOptions<TData, TError, TVariables, TContext>) {
    this.#options = options;
  }

  subscribe(listener: (state: MutationState<TData, TError, TVariables>) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #setState(patch: Partial<MutationState<TData, TError, TVariables>>): void {
    this.state = { ...this.state, ...patch };
    this.state.isPending = this.state.status === "pending";
    for (const listener of this.#listeners) listener(this.state);
  }

  /** Aborts an in-flight mutation. */
  cancel(): void {
    this.#controller?.abort();
  }

  /** Resets back to idle, discarding the last result. */
  reset(): void {
    this.#setState({
      status: "idle",
      data: undefined,
      error: undefined,
      variables: undefined,
      submittedAt: 0,
    });
  }

  async mutate(variables: TVariables): Promise<TData> {
    const controller = new AbortController();
    this.#controller = controller;

    this.#setState({
      status: "pending",
      variables,
      error: undefined,
      submittedAt: Date.now(),
    });

    let context: TContext | undefined;
    try {
      context = await this.#options.onMutate?.(variables);
    } catch (error) {
      this.#setState({ status: "error", error: error as TError });
      throw error;
    }

    try {
      const data = await withRetry<TData, TError>(
        () => this.#options.mutationFn(variables, { signal: controller.signal }),
        this.#options,
        // Writes are not safe to replay, so they do not retry by default.
        0,
        controller.signal,
      );

      this.#setState({ status: "success", data, error: undefined });
      await this.#options.onSuccess?.(data, variables, context);
      await this.#options.onSettled?.(data, undefined, variables, context);
      return data;
    } catch (error) {
      this.#setState({ status: "error", error: error as TError });
      // `onError` receives the context from `onMutate`, which is what a
      // rollback needs to restore the previous value.
      await this.#options.onError?.(error as TError, variables, context);
      await this.#options.onSettled?.(undefined, error as TError, variables, context);
      throw error;
    }
  }
}
