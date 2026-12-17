import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';

import { syncEngine } from './syncEngine';
import type { SyncSpec } from './types';

/**
 * The one line a provider adds to sync a store:
 *
 *   useStoreSync(SYNC.events, events, setEvents, { hydrated: ready });
 *
 * Attaches once hydrated, tells the engine on every state change, detaches on
 * unmount. The engine reads state through a ref, so the provider's own
 * setState stays the only writer of its state — inbound merges arrive through
 * the same `setState`, and the engine's snapshot is updated first so the
 * provider's persist effect does not push them back up.
 */
export function useStoreSync<T extends { id: string }>(
  spec: SyncSpec<T>,
  state: T[],
  setState: Dispatch<SetStateAction<T[]>>,
  opts: {
    hydrated: boolean;
    onRemoteUpsert?: (record: T, previous?: T) => void;
    onRemoteDelete?: (record: T) => void;
  },
): void {
  const stateRef = useRef(state);
  const hooksRef = useRef(opts);
  // A provider's first state is its empty state: [] or its seeded defaults.
  const emptyRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
    hooksRef.current = opts;
  });

  useEffect(() => {
    if (!opts.hydrated) return;
    return syncEngine.attach(spec, {
      get: () => stateRef.current,
      apply: (fn) => {
        // The ref moves now, not at the next render, so a push right after this
        // never reads what was just replaced.
        stateRef.current = fn(stateRef.current);
        setState((prev) => fn(prev));
      },
      empty: () => emptyRef.current,
      onRemoteUpsert: (r, p) => hooksRef.current.onRemoteUpsert?.(r, p),
      onRemoteDelete: (r) => hooksRef.current.onRemoteDelete?.(r),
    });
  }, [opts.hydrated, spec, setState]);

  useEffect(() => {
    if (opts.hydrated) syncEngine.localChanged(spec.name);
  }, [state, opts.hydrated, spec.name]);
}
