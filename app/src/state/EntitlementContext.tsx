import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { deleteMe, type Allowance, type MeSnapshot } from '@/ai/relayAccount';
import { getCachedMe, isStale, refreshMe, setCachedMe, withAllowance } from '@/services/entitlements';
import { registerAccountPurge, useAuth } from '@/state/AuthContext';

/**
 * The account's standing with the relay — tier and today's allowance — kept
 * current so the UI can say "2 AI captures left today" instead of finding out
 * by failing. Refreshed on sign-in, on foreground when stale, and folded in
 * from every cloud reply's `allowance` (no round trip).
 *
 * The snapshot is keyed by the account it belongs to, so a sign-out shows
 * nothing without a state write, and a fetch that lands after a sign-out
 * cannot resurrect the previous account.
 *
 * Also registers the relay half of account deletion (DELETE /me).
 */
interface EntitlementContextType {
  me: MeSnapshot | null;
  /** True while a fetch is in flight. */
  loading: boolean;
  stale: boolean;
  refresh: () => Promise<void>;
  /** Apply what a reply just said, without a round trip. */
  applyAllowance: (allowance: Allowance) => void;
}

const EntitlementContext = createContext<EntitlementContextType | null>(null);

type Snap = { uid: string; me: MeSnapshot };

export function EntitlementProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const [snap, setSnap] = useState<Snap | null>(null);
  const [loading, setLoading] = useState(false);
  const uid = auth.user?.uid ?? null;
  const me = snap && snap.uid === uid ? snap.me : null;

  // The foreground listener reads the latest account and snapshot without
  // re-subscribing on every change.
  const latest = useRef({ uid, me });
  useEffect(() => {
    latest.current = { uid, me };
  });

  const refresh = useCallback(async () => {
    const token = await auth.getIdToken();
    if (!token) return;
    setLoading(true);
    try {
      const next = await refreshMe(token);
      setSnap({ uid: next.uid, me: next });
    } catch {
      // keep what we have; `stale` says how old it is
    } finally {
      setLoading(false);
    }
  }, [auth]);

  // Sign-in: show the cached snapshot immediately, then refresh.
  // Sign-out: the keyed snapshot already reads as null; only the cache goes.
  useEffect(() => {
    let active = true;
    if (!uid) {
      void setCachedMe(null);
      return;
    }
    getCachedMe().then((cached) => {
      if (!active) return;
      if (cached && cached.uid === uid) setSnap({ uid, me: cached });
      void refresh();
    });
    return () => {
      active = false;
    };
  }, [uid, refresh]);

  // Foreground: the day may have rolled over since the last look.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && latest.current.uid && isStale(latest.current.me)) void refresh();
    });
    return () => sub.remove();
  }, [refresh]);

  useEffect(
    () =>
      registerAccountPurge(async (_uid, getIdToken) => {
        const token = await getIdToken();
        if (token) await deleteMe(token);
      }),
    [],
  );

  const applyAllowance = useCallback((allowance: Allowance) => {
    setSnap((prev) => {
      if (!prev) return prev;
      const next = withAllowance(prev.me, allowance);
      if (!next) return prev;
      void setCachedMe(next);
      return { uid: prev.uid, me: next };
    });
  }, []);

  const value = useMemo<EntitlementContextType>(
    () => ({ me, loading, stale: isStale(me), refresh, applyAllowance }),
    [me, loading, refresh, applyAllowance],
  );

  return <EntitlementContext.Provider value={value}>{children}</EntitlementContext.Provider>;
}

export function useEntitlement(): EntitlementContextType {
  const ctx = useContext(EntitlementContext);
  if (!ctx) throw new Error('useEntitlement must be used within an EntitlementProvider');
  return ctx;
}
