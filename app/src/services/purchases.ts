import {
  endConnection,
  fetchProducts,
  finishTransaction,
  getAvailablePurchases,
  initConnection,
  isUserCancelledError,
  purchaseErrorListener,
  purchaseUpdatedListener,
  requestPurchase,
  restorePurchases,
  type ProductOrSubscription,
  type Purchase,
} from 'expo-iap';

import { verifyPurchase, type PurchaseVerification } from '@/ai/relayAccount';
import type { TransKey } from '@/lib/translations';

/**
 * Skeypr Plus purchases, on StoreKit through expo-iap.
 *
 * The app never decides its own tier. A purchase (or a restore, or the
 * newest transaction StoreKit still holds at launch) is handed to the relay,
 * which asks Apple and sets the tier on the account; the app then re-reads
 * /me. The one rule that matters is the ORDER in verifyThenFinish: a
 * transaction is finished only after the relay has answered. Finish first and
 * a dropped connection between the two would leave a paid customer on the
 * free tier with nothing left to retry.
 *
 * Prices come from the App Store (localized `displayPrice`), never from
 * code; the numbers in App Store Connect are the only copy.
 */

export const PLUS_SKUS = {
  monthly: 'com.skeypr.app.plus.monthly',
  yearly: 'com.skeypr.app.plus.yearly',
} as const;
export type PlusSku = (typeof PLUS_SKUS)[keyof typeof PLUS_SKUS];
export const PLUS_SKU_LIST: PlusSku[] = [PLUS_SKUS.monthly, PLUS_SKUS.yearly];

export const MANAGE_SUBSCRIPTIONS_URL = 'https://apps.apple.com/account/subscriptions';
export const APPLE_EULA_URL = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/';
export const PRIVACY_URL = 'https://skeypr.com/privacy';

export interface PlusProduct {
  sku: PlusSku;
  period: 'month' | 'year';
  /** Localized, from the store: "$4.99". */
  displayPrice: string;
  price: number | null;
  currency: string;
  /** Length of the introductory free trial, or null when there is none for this Apple ID. */
  trialDays: number | null;
}

export const isPlusSku = (id: string): id is PlusSku => (PLUS_SKU_LIST as string[]).includes(id);

/** StoreKit's transaction id; the cross-platform type leaves it optional. */
export const transactionIdOf = (purchase: Purchase): string => purchase.transactionId ?? purchase.id;

const PERIOD_DAYS: Record<string, number> = { day: 1, week: 7, month: 30, year: 365 };

/** The store's product record → what the paywall shows. Null for anything that is not a Plus SKU. */
export function toPlusProduct(product: ProductOrSubscription): PlusProduct | null {
  if (!isPlusSku(product.id)) return null;
  const p = product as ProductOrSubscription & {
    introductoryPricePaymentModeIOS?: string | null;
    introductoryPriceNumberOfPeriodsIOS?: string | null;
    introductoryPriceSubscriptionPeriodIOS?: string | null;
  };
  let trialDays: number | null = null;
  if (p.introductoryPricePaymentModeIOS === 'free-trial') {
    const n = Math.max(1, Number(p.introductoryPriceNumberOfPeriodsIOS) || 1);
    const unit = PERIOD_DAYS[p.introductoryPriceSubscriptionPeriodIOS ?? 'day'] ?? 1;
    trialDays = n * unit;
  }
  return {
    sku: product.id,
    period: product.id === PLUS_SKUS.yearly ? 'year' : 'month',
    displayPrice: product.displayPrice,
    price: typeof product.price === 'number' ? product.price : null,
    currency: product.currency,
    trialDays,
  };
}

/** The most recent Plus purchase StoreKit reports, or null. */
export function newestPlusPurchase(purchases: Purchase[]): Purchase | null {
  let best: Purchase | null = null;
  for (const p of purchases) {
    if (!isPlusSku(p.productId) || p.purchaseState !== 'purchased') continue;
    if (!best || p.transactionDate > best.transactionDate) best = p;
  }
  return best;
}

export type VerifyOutcome =
  | { kind: 'plus'; until: number | null; productId: string | null }
  | { kind: 'not_entitled'; reason: string }
  /** The relay could not be reached; the transaction is left open for next time. */
  | { kind: 'unverified' };

/** The relay's refusal reason → the line the person reads. */
export function refusalKey(reason: string): TransKey {
  switch (reason) {
    case 'wrong_account':
      return 'plus.err.wrongAccount';
    case 'expired':
    case 'revoked':
    case 'billing_retry':
      return 'plus.err.expired';
    default:
      return 'plus.err.notEntitled';
  }
}

export interface VerifyDeps {
  verify: (token: string, transactionId: string) => Promise<PurchaseVerification>;
  finish: (purchase: Purchase) => Promise<void>;
}

const defaultDeps: VerifyDeps = {
  verify: verifyPurchase,
  finish: (purchase) => finishTransaction({ purchase }),
};

/**
 * Answers a 402 with these reasons will not change by asking again, so the
 * transaction can be finished. `not_found` can (Apple's status endpoint lags a
 * fresh purchase by a moment) and stays open to be re-delivered.
 */
const FINAL_REFUSALS = new Set(['wrong_account', 'wrong_product', 'wrong_bundle', 'expired', 'revoked']);

/** Relay first, StoreKit second. See the header. */
export async function verifyThenFinish(purchase: Purchase, token: string, deps: VerifyDeps = defaultDeps): Promise<VerifyOutcome> {
  let verdict: PurchaseVerification;
  try {
    verdict = await deps.verify(token, transactionIdOf(purchase));
  } catch {
    return { kind: 'unverified' };
  }
  if (verdict.ok || FINAL_REFUSALS.has(verdict.reason)) {
    try {
      await deps.finish(purchase);
    } catch {
      // Already finished, or StoreKit hiccupped: the tier is set either way,
      // and an unfinished transaction is only re-offered, never lost.
    }
  }
  return verdict.ok
    ? { kind: 'plus', until: verdict.until, productId: verdict.productId }
    : { kind: 'not_entitled', reason: verdict.reason };
}

/** Whatever StoreKit still holds for this Apple ID → the relay. Null when there is nothing. */
export async function syncPurchases(
  token: string,
  deps: VerifyDeps = defaultDeps,
  list: () => Promise<Purchase[]> = () => getAvailablePurchases({ onlyIncludeActiveItemsIOS: true }),
): Promise<VerifyOutcome | null> {
  const newest = newestPlusPurchase(await list());
  if (!newest) return null;
  return verifyThenFinish(newest, token, deps);
}

/**
 * Open the App Store sheet. Resolves once the sheet is done; the purchase
 * itself reaches us through the listener (and is returned here too, so a
 * caller can act without waiting for the event). A cancel is a normal
 * outcome, not an error.
 */
export async function buyPlus(
  sku: PlusSku,
  appAccountToken: string,
  request: typeof requestPurchase = requestPurchase,
): Promise<{ status: 'requested'; purchase: Purchase | null } | { status: 'cancelled' }> {
  try {
    const result = await request({ request: { apple: { sku, appAccountToken } }, type: 'subs' });
    const purchase = Array.isArray(result) ? (result[0] ?? null) : result;
    return { status: 'requested', purchase };
  } catch (error) {
    if (isUserCancelledError(error)) return { status: 'cancelled' };
    throw error;
  }
}

/** Ask the App Store to re-sync this Apple ID's purchases, then verify the newest. */
export async function restoreAndSync(token: string, deps: VerifyDeps = defaultDeps): Promise<VerifyOutcome | null> {
  try {
    await restorePurchases();
  } catch {
    // The sync prompt can be dismissed; whatever StoreKit already holds still counts.
  }
  return syncPurchases(token, deps);
}

export async function connectStore(): Promise<boolean> {
  try {
    return await initConnection();
  } catch {
    return false;
  }
}

export async function disconnectStore(): Promise<void> {
  try {
    await endConnection();
  } catch {
    // nothing to do
  }
}

export async function loadPlusProducts(): Promise<PlusProduct[]> {
  const list = (await fetchProducts({ skus: PLUS_SKU_LIST, type: 'subs' })) ?? [];
  const products = (list as ProductOrSubscription[]).map(toPlusProduct).filter((p): p is PlusProduct => p !== null);
  return products.sort((a, b) => PLUS_SKU_LIST.indexOf(a.sku) - PLUS_SKU_LIST.indexOf(b.sku));
}

/** Purchases and failures from StoreKit, for the app's lifetime. Cancels are not failures. */
export function subscribeToPurchases(handlers: {
  onPurchase: (purchase: Purchase) => void;
  onError: (error: { code?: string; message?: string }) => void;
}): () => void {
  const updated = purchaseUpdatedListener(handlers.onPurchase);
  const failed = purchaseErrorListener((error) => {
    if (!isUserCancelledError(error)) handlers.onError(error);
  });
  return () => {
    updated.remove();
    failed.remove();
  };
}
