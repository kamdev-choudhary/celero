import { mustWaitForNetwork } from "./focus.js";
import { Listeners } from "./notify.js";
import { withRetry } from "./retry.js";
import type { MutationOptions, MutationState } from "./types.js";

/**
 * A single mutation, with optimistic-update support.
 *
 * The `onMutate` → `onError` pairing is the contract that makes optimistic
 * updates safe: whatever `onMutate` returns is handed back to `onError`, so a
 * rollback always has the exact prior value to restore.
 */
export class Mutation<
  TData = unknown,
  TError = unknown,
  TVariables = unknown,
  TContext = unknown,
> {
  state: MutationState<TData, TError, TVariables> = {
    status: "idle",
    data: undefined,
    error: undefined,
    variables: undefined,
    submittedAt: 0,
    isIdle: true,
    isPending: false,
    isSuccess: false,
    isError: false,
    isPaused: false,
  };

  readonly #options: MutationOptions<TData, TError, TVariables, TContext>;
  readonly #listeners = new Listeners<
    [MutationState<TData, TError, TVariables>]
  >();
  #controller: AbortController | undefined;
  /**
   * Set while this mutation waits for the network.
   *
   * The original caller's settlers are kept so their promise resolves when the
   * mutation is finally replayed, instead of hanging for the page's lifetime.
   */
  #paused:
    | {
        variables: TVariables;
        resolve: (value: TData) => void;
        reject: (error: unknown) => void;
      }
    | undefined;

  constructor(options: MutationOptions<TData, TError, TVariables, TContext>) {
    this.#options = options;
  }

  subscribe(
    listener: (state: MutationState<TData, TError, TVariables>) => void,
  ): () => void {
    return this.#listeners.add(listener);
  }

  #setState(patch: Partial<MutationState<TData, TError, TVariables>>): void {
    this.state = { ...this.state, ...patch };
    const state = this.state;
    state.isIdle = state.status === "idle";
    state.isPending = state.status === "pending";
    state.isSuccess = state.status === "success";
    state.isError = state.status === "error";
    state.isPaused = this.#paused !== undefined;
    this.#listeners.emit(state);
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

  /** True while this mutation is queued waiting for connectivity. */
  get isPaused(): boolean {
    return this.#paused !== undefined;
  }

  /**
   * Replays a mutation that was paused while offline.
   *
   * Runs unconditionally rather than re-checking connectivity: going back
   * through the pause path would queue a second set of settlers and leave this
   * promise — and the original caller's — pending for the page's lifetime.
   */
  async resume(): Promise<TData> {
    const paused = this.#paused;
    if (!paused) throw new Error("This mutation is not paused");
    this.#paused = undefined;

    try {
      const data = await this.#execute(paused.variables);
      paused.resolve(data);
      return data;
    } catch (error) {
      paused.reject(error);
      throw error;
    }
  }

  async mutate(variables: TVariables): Promise<TData> {
    // Sending a write we know cannot arrive just burns the retry budget and
    // reports a failure the user can do nothing about. Queue it instead.
    if (mustWaitForNetwork(this.#options.networkMode)) {
      return new Promise<TData>((resolve, reject) => {
        this.#paused = { variables, resolve, reject };
        this.#setState({
          status: "pending",
          variables,
          submittedAt: Date.now(),
        });
      });
    }

    return this.#execute(variables);
  }

  /** Runs the mutation for real. Always settles. */
  async #execute(variables: TVariables): Promise<TData> {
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
        () =>
          this.#options.mutationFn(variables, { signal: controller.signal }),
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
      await this.#options.onSettled?.(
        undefined,
        error as TError,
        variables,
        context,
      );
      throw error;
    }
  }
}
