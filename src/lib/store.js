import { useCallback, useSyncExternalStore } from 'react';

/**
 * Minimal external store. Engine code (which runs outside React at frame
 * rate) writes here; components subscribe to the slices they render, so a
 * telemetry update no longer re-renders the whole app.
 */
export const createStore = (initialState) => {
  let state = initialState;
  const listeners = new Set();

  const getState = () => state;

  /** Shallow-merge `partial`; listeners fire only if a value actually changed. */
  const setState = (partial) => {
    const next = typeof partial === 'function' ? partial(state) : partial;
    let changed = false;
    for (const key of Object.keys(next)) {
      if (!Object.is(state[key], next[key])) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    state = { ...state, ...next };
    listeners.forEach((listener) => listener());
  };

  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  return { getState, setState, subscribe };
};

/** Subscribe to `selector(state)`. The selector must return a stable value. */
export const useStore = (store, selector) => {
  const getSnapshot = useCallback(() => selector(store.getState()), [store, selector]);
  return useSyncExternalStore(store.subscribe, getSnapshot);
};
