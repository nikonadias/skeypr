import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';

import type { Purchase } from 'expo-iap';

import { refreshMe } from '@/services/entitlements';
import {
  buyPlus,
  connectStore,
  disconnectStore,
  loadPlusProducts,
  restoreAndSync,
  subscribeToPurchases,
  syncPurchases,
  transactionIdOf,
  verifyThenFinish,
  type PlusProduct,
  type PlusSku,
  type VerifyOutcome,
} from '@/services/purchases';
import { useAuth } from '@/state/AuthContext';
import { useEntitlement } from '@/state/EntitlementContext';

/**
 * The store connection for the app's lifetime: listeners first, then
 * StoreKit, then the two Plus products. A purchase that arrives — from the
 * paywall, from a renewal, from Ask to Buy approved hours later — goes to the
 * relay (verifyThenFinish) and the entitlement is re-read. A purchase that
 * lands while signed out waits for the sign-in, unfinished, so it cannot be
 * lost. On sign-in the newest transaction StoreKit holds is re-verified, so
 * a reinstall or a second iPhone picks Plus up without a tap.
 *
 * Every state the paywall shows comes from here; nothing is inferred.
 */
export type PurchaseErrorCode =
  | 'store_unavailable'
  | 'purchase_failed'
  | 'verify_failed'
  | 'account_needed'
  | 'restore_none'
  | null;

interface PurchasesContextType {
  /** StoreKit answered and at least one Plus product loaded. */
  available: boolean;
  loadingProducts: boolean;
  products: PlusProduct[];
  /** A purchase or restore is in flight (sheet open, or the relay being asked). */
  busy: boolean;
  outcome: VerifyOutcome | null;
  error: PurchaseErrorCode;
  buy: (sku: PlusSku) => Promise<void>;
  restore: () => Promise<void>;
  reloadProducts: () => Promise<void>;
  clearError: () => void;
}

const PurchasesContext = createContext<PurchasesContextType | null>(null);

const SUPPORTED = Platform.OS === 'ios';

export function PurchasesProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const entitlement = useEntitlement();
  const [available, setAvailable] = useState(false);
  const [loadingProducts, setLoadingProducts] = useState(SUPPORTED);
  const [products, setProducts] = useState<PlusProduct[]>([]);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<VerifyOutcome | null>(null);
  const [error, setError] = useState<PurchaseErrorCode>(null);

  const uid = auth.status === 'signedIn' ? (auth.user?.uid ?? null) : null;

  // Listeners outlive renders; they read the latest account through refs.
  const latest = useRef({ getIdToken: auth.getIdToken, refresh: entitlement.refresh });
  useEffect(() => {
    latest.current = { getIdToken: auth.getIdToken, refresh: entitlement.refresh };
  });
  const handled = useRef(new Set<string>());
  const pending = useRef<Purchase | null>(null);

  const handleIncoming = useCallback(async (purchase: Purchase) => {
    const id = transactionIdOf(purchase);
    if (handled.current.has(id)) return;
    handled.current.add(id);
    const token = await latest.current.getIdToken();
    if (!token) {
      // Signed out: keep it unfinished, verify at sign-in.
      handled.current.delete(id);
      pending.current = purchase;
      setError('account_needed');
      setBusy(false);
      return;
    }
    const result = await verifyThenFinish(purchase, token);
    setOutcome(result);
    setBusy(false);
    if (result.kind === 'unverified') {
      handled.current.delete(id);
      setError('verify_failed');
      return;
    }
    if (result.kind === 'plus') await latest.current.refresh();
  }, []);

  const reloadProducts = useCallback(async () => {
    if (!SUPPORTED) return;
    setLoadingProducts(true);
    try {
      const list = await loadPlusProducts();
      setProducts(list);
      setAvailable(list.length > 0);
      if (list.length > 0 && error === 'store_unavailable') setError(null);
    } catch {
      setAvailable(false);
    } finally {
      setLoadingProducts(false);
    }
  }, [error]);

  // Connect once. Listeners go up before the connection so a transaction
  // StoreKit re-delivers at launch is not missed.
  useEffect(() => {
    if (!SUPPORTED) return;
    let live = true;
    const unsubscribe = subscribeToPurchases({
      onPurchase: (purchase) => void handleIncoming(purchase),
      onError: () => {
        setError('purchase_failed');
        setBusy(false);
      },
    });
    void connectStore().then(async (ok) => {
      if (!live) return;
      if (!ok) {
        setAvailable(false);
        setLoadingProducts(false);
        return;
      }
      try {
        const list = await loadPlusProducts();
        if (!live) return;
        setProducts(list);
        setAvailable(list.length > 0);
      } catch {
        if (live) setAvailable(false);
      } finally {
        if (live) setLoadingProducts(false);
      }
    });
    return () => {
      live = false;
      unsubscribe();
      void disconnectStore();
    };
  }, [handleIncoming]);

  // Sign-in: a purchase that waited, else whatever StoreKit still holds.
  useEffect(() => {
    if (!SUPPORTED || !uid) return;
    let live = true;
    void (async () => {
      const token = await latest.current.getIdToken();
      if (!token || !live) return;
      const waiting = pending.current;
      if (waiting) {
        pending.current = null;
        setError((e) => (e === 'account_needed' ? null : e));
        await handleIncoming(waiting);
        return;
      }
      const result = await syncPurchases(token);
      if (!live || !result) return;
      if (result.kind === 'plus') await latest.current.refresh();
    })();
    return () => {
      live = false;
    };
  }, [uid, handleIncoming]);

  const me = entitlement.me;
  const buy = useCallback(
    async (sku: PlusSku) => {
      setError(null);
      setOutcome(null);
      if (!SUPPORTED || !available) {
        setError('store_unavailable');
        return;
      }
      const token = await latest.current.getIdToken();
      if (!token) {
        setError('account_needed');
        return;
      }
      setBusy(true);
      try {
        // The account token binds the purchase to this Skeypr account; the
        // relay recomputes it from the uid and refuses any other.
        const appAccountToken = me?.appAccountToken ?? (await refreshMe(token)).appAccountToken;
        const result = await buyPlus(sku, appAccountToken);
        if (result.status === 'cancelled') {
          setBusy(false);
          return;
        }
        if (result.purchase) await handleIncoming(result.purchase);
        // Otherwise the listener delivers it; busy clears there.
      } catch {
        setError('purchase_failed');
        setBusy(false);
      }
    },
    [available, me, handleIncoming],
  );

  const restore = useCallback(async () => {
    setError(null);
    setOutcome(null);
    if (!SUPPORTED) {
      setError('store_unavailable');
      return;
    }
    const token = await latest.current.getIdToken();
    if (!token) {
      setError('account_needed');
      return;
    }
    setBusy(true);
    try {
      const result = await restoreAndSync(token);
      if (!result) {
        setError('restore_none');
        return;
      }
      setOutcome(result);
      if (result.kind === 'unverified') setError('verify_failed');
      if (result.kind === 'plus') await latest.current.refresh();
    } catch {
      setError('purchase_failed');
    } finally {
      setBusy(false);
    }
  }, []);

  const clearError = useCallback(() => setError(null), []);

  const value = useMemo<PurchasesContextType>(
    () => ({ available, loadingProducts, products, busy, outcome, error, buy, restore, reloadProducts, clearError }),
    [available, loadingProducts, products, busy, outcome, error, buy, restore, reloadProducts, clearError],
  );

  return <PurchasesContext.Provider value={value}>{children}</PurchasesContext.Provider>;
}

export function usePurchases(): PurchasesContextType {
  const ctx = useContext(PurchasesContext);
  if (!ctx) throw new Error('usePurchases must be used within a PurchasesProvider');
  return ctx;
}
