import { useCallback, useSyncExternalStore, type DependencyList } from "react";

/**
 * `useSyncExternalStore` with memoized callbacks.
 *
 * Every hook here subscribes to a store the same way: a stable `subscribe`
 * that ignores the store's payload, and a stable snapshot getter, both
 * rebuilt only when `deps` change. The server snapshot is the client one —
 * query state is plain data, identical on both sides of hydration.
 */
export function useStore<T>(
  subscribe: (onChange: () => void) => () => void,
  getSnapshot: () => T,
  deps: DependencyList,
): T {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- caller supplies deps
  const stableSubscribe = useCallback((onChange: () => void) => subscribe(() => onChange()), deps);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- caller supplies deps
  const stableSnapshot = useCallback(getSnapshot, deps);
  return useSyncExternalStore(stableSubscribe, stableSnapshot, stableSnapshot);
}
