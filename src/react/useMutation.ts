import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { QueryClient } from "../query/client.js";
import type { MutationOptions, MutationState } from "../query/types.js";
import { useQueryClient } from "./context.js";

/** What `useMutation` returns. */
export interface UseMutationResult<TData = unknown, TError = unknown, TVariables = unknown>
  extends MutationState<TData, TError, TVariables> {
  /** Runs the mutation. Rejections are captured in state, not thrown. */
  mutate: (variables: TVariables) => void;
  /** Runs the mutation and resolves or rejects, for `await` at the call site. */
  mutateAsync: (variables: TVariables) => Promise<TData>;
  /** Aborts an in-flight mutation. */
  cancel: () => void;
  /** Returns to idle, discarding the last result. */
  reset: () => void;
}

export type UseMutationOptions<
  TData = unknown,
  TError = unknown,
  TVariables = unknown,
  TContext = unknown,
> = MutationOptions<TData, TError, TVariables, TContext> & { client?: QueryClient };

/**
 * Creates a mutation bound to a component.
 *
 * `mutate` is fire-and-forget — a rejection lands in `error` rather than
 * becoming an unhandled promise, which is almost always what an event handler
 * wants. Use `mutateAsync` when you need to await the result.
 *
 * @example
 * ```tsx
 * const { mutate, isPending, error } = useMutation({
 *   mutationFn: (patch) => api.patch(`/users/${id}`, patch).then((r) => r.data),
 *   onSettled: () => queryClient.invalidateQueries({ queryKey: ["users", id] }),
 * });
 * ```
 */
export function useMutation<
  TData = unknown,
  TError = unknown,
  TVariables = void,
  TContext = unknown,
>(
  options: UseMutationOptions<TData, TError, TVariables, TContext>,
): UseMutationResult<TData, TError, TVariables> {
  const client = useQueryClient(options.client);

  // Keep the callbacks current without rebuilding the mutation on every render.
  // Written after commit rather than during render: mutating a ref while
  // rendering is unsafe under concurrent rendering, and every caller of these
  // callbacks — an event handler or the mutation itself — runs post-commit.
  const latestOptions = useRef(options);
  useEffect(() => {
    latestOptions.current = options;
  });

  // `client.mutation` only stores these callbacks; `latestOptions.current` is
  // read when one is invoked, which is always after commit, never during this
  // render — which the rule cannot see.
  // eslint-disable-next-line react-hooks/refs
  const [mutation] = useState(() =>
    client.mutation<TData, TError, TVariables, TContext>({
      ...options,
      mutationFn: (variables, context) =>
        latestOptions.current.mutationFn(variables, context),
      onMutate: (variables) => latestOptions.current.onMutate?.(variables) as TContext,
      onSuccess: (data, variables, context) =>
        latestOptions.current.onSuccess?.(data, variables, context),
      onError: (error, variables, context) =>
        latestOptions.current.onError?.(error, variables, context),
      onSettled: (data, error, variables, context) =>
        latestOptions.current.onSettled?.(data, error, variables, context),
    }),
  );

  const subscribe = useCallback(
    (onStoreChange: () => void) => mutation.subscribe(() => onStoreChange()),
    [mutation],
  );
  const getSnapshot = useCallback(() => mutation.getState(), [mutation]);

  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const mutateAsync = useCallback(
    (variables: TVariables) => mutation.mutate(variables),
    [mutation],
  );

  const mutate = useCallback(
    (variables: TVariables) => {
      // Swallowed deliberately: the rejection is already reflected in `error`,
      // and an event handler should not produce an unhandled rejection.
      void mutation.mutate(variables).catch(() => undefined);
    },
    [mutation],
  );

  // Release the mutation from the client, not merely cancel it.
  useEffect(() => () => mutation.dispose(), [mutation]);

  return {
    ...state,
    mutate,
    mutateAsync,
    cancel: () => mutation.cancel(),
    reset: () => mutation.reset(),
  };
}
