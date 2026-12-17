/**
 * Skeypr Plus billing against the App Store Server API.
 *
 * The app never decides its own tier. When StoreKit reports a purchase (or on
 * launch, the newest transaction it still holds), the app posts the
 * transaction id to /billing/verify with its Firebase token. The Worker asks
 * Apple for the CURRENT status of every subscription in the app for that
 * transaction ("Get All Subscription Statuses"), checks the answer belongs to
 * this bundle, this product family and — through `appAccountToken`, which
 * the app set to UUIDv5(uid) at purchase — this account, then sets the tier
 * in the account's MeterDO. App Store Server Notifications only ever trigger
 * the same re-fetch: nothing in a notification body is trusted, so a forged
 * one can at most make the Worker ask Apple again.
 *
 * Apple's signed payloads (JWS with an x5c chain) are decoded here, not
 * verified: they arrive over TLS from Apple's own API host in the verify path,
 * and in the notify path they are only a hint about which account to refresh.
 * Chain verification against Apple Root CA G3 is a listed follow-up.
 *
 * Configuration: an In-App Purchase key from App Store Connect —
 *   ASC_ISSUER_ID       (var)    the Issuer ID shown above the keys table
 *   ASC_IAP_KEY_ID      (var)    the key's Key ID
 *   ASC_IAP_PRIVATE_KEY (secret) the .p8 file's contents (PEM)
 * plus APPLE_BUNDLE_ID. Any of them missing → /billing/* answers 503
 * billing_disabled; nothing is granted.
 */
import { decodeJwt, importPKCS8, SignJWT } from 'jose';

export const PLUS_PRODUCT_IDS = ['com.skeypr.app.plus.monthly', 'com.skeypr.app.plus.yearly'] as const;
export type PlusProductId = (typeof PLUS_PRODUCT_IDS)[number];

export type Environment = 'Production' | 'Sandbox';

const HOSTS: Record<Environment, string> = {
  Production: 'https://api.storekit.itunes.apple.com',
  Sandbox: 'https://api.storekit-sandbox.itunes.apple.com',
};

/** Apple's `status` on a subscription in "Get All Subscription Statuses". */
export const SUBSCRIPTION_STATUS = {
  active: 1,
  expired: 2,
  billingRetry: 3,
  gracePeriod: 4,
  revoked: 5,
} as const;

export interface BillingConfig {
  issuerId: string;
  keyId: string;
  privateKeyPem: string;
  bundleId: string;
}

function pem(raw: string): string {
  // A secret pasted through a shell often carries literal "\n" or lost its
  // header; both are the same key.
  const body = raw.replace(/\\n/g, '\n').trim();
  if (body.includes('BEGIN PRIVATE KEY')) return body;
  const b64 = body.replace(/\s+/g, '');
  const lines = b64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----`;
}

/** Null unless every piece is present — billing then fails closed. */
export function billingConfigFromEnv(env: {
  ASC_ISSUER_ID?: string;
  ASC_IAP_KEY_ID?: string;
  ASC_IAP_PRIVATE_KEY?: string;
  APPLE_BUNDLE_ID?: string;
}): BillingConfig | null {
  const issuerId = env.ASC_ISSUER_ID?.trim() ?? '';
  const keyId = env.ASC_IAP_KEY_ID?.trim() ?? '';
  const key = env.ASC_IAP_PRIVATE_KEY?.trim() ?? '';
  const bundleId = env.APPLE_BUNDLE_ID?.trim() ?? '';
  if (!issuerId || !keyId || !key || !bundleId) return null;
  return { issuerId, keyId, privateKeyPem: pem(key), bundleId };
}

// --- the API JWT -------------------------------------------------------------

/** Apple allows up to 60 minutes; a short-lived token limits what a leaked one is worth. */
export const JWT_TTL_SECONDS = 20 * 60;
const JWT_REUSE_MARGIN_SECONDS = 60;

let cached: { key: string; token: string; expSec: number } | null = null;

/** Test seam. */
export function __resetBillingCacheForTests(): void {
  cached = null;
}

/** A signed ES256 token for the App Store Server API, cached until close to expiry. */
export async function appStoreJwt(config: BillingConfig, nowMs: number): Promise<string> {
  const nowSec = Math.floor(nowMs / 1000);
  const cacheKey = `${config.issuerId}:${config.keyId}:${config.bundleId}`;
  if (cached && cached.key === cacheKey && cached.expSec - JWT_REUSE_MARGIN_SECONDS > nowSec) return cached.token;

  const privateKey = await importPKCS8(config.privateKeyPem, 'ES256');
  const expSec = nowSec + JWT_TTL_SECONDS;
  const token = await new SignJWT({ bid: config.bundleId })
    .setProtectedHeader({ alg: 'ES256', kid: config.keyId, typ: 'JWT' })
    .setIssuer(config.issuerId)
    .setIssuedAt(nowSec)
    .setExpirationTime(expSec)
    .setAudience('appstoreconnect-v1')
    .sign(privateKey);
  cached = { key: cacheKey, token, expSec };
  return token;
}

// --- Apple's signed payloads -------------------------------------------------

/** The fields of JWSTransactionDecodedPayload this Worker reads. Dates are ms. */
export interface TransactionInfo {
  transactionId: string;
  originalTransactionId: string;
  bundleId: string;
  productId: string;
  purchaseDate?: number;
  expiresDate?: number;
  revocationDate?: number;
  appAccountToken?: string;
  environment?: Environment;
  inAppOwnershipType?: string;
  type?: string;
}

export interface RenewalInfo {
  autoRenewStatus?: number;
  expirationIntent?: number;
  gracePeriodExpiresDate?: number;
}

/** One subscription as Apple reports it right now. */
export interface SubscriptionSnapshot {
  status: number;
  transaction: TransactionInfo;
  renewal?: RenewalInfo;
}

/** The payload of a JWS, WITHOUT signature verification (see the header comment). Null for anything malformed. */
export function decodeJwsPayload(jws: unknown): Record<string, unknown> | null {
  if (typeof jws !== 'string' || !jws) return null;
  try {
    return decodeJwt(jws) as Record<string, unknown>;
  } catch {
    return null;
  }
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

export function parseTransactionInfo(jws: unknown): TransactionInfo | null {
  const p = decodeJwsPayload(jws);
  if (!p) return null;
  const transactionId = str(p.transactionId);
  const originalTransactionId = str(p.originalTransactionId) ?? transactionId;
  const bundleId = str(p.bundleId);
  const productId = str(p.productId);
  if (!transactionId || !originalTransactionId || !bundleId || !productId) return null;
  const environment = p.environment === 'Sandbox' ? 'Sandbox' : p.environment === 'Production' ? 'Production' : undefined;
  return {
    transactionId,
    originalTransactionId,
    bundleId,
    productId,
    ...(num(p.purchaseDate) !== undefined ? { purchaseDate: num(p.purchaseDate) } : {}),
    ...(num(p.expiresDate) !== undefined ? { expiresDate: num(p.expiresDate) } : {}),
    ...(num(p.revocationDate) !== undefined ? { revocationDate: num(p.revocationDate) } : {}),
    ...(str(p.appAccountToken) ? { appAccountToken: str(p.appAccountToken)!.toLowerCase() } : {}),
    ...(environment ? { environment } : {}),
    ...(str(p.inAppOwnershipType) ? { inAppOwnershipType: str(p.inAppOwnershipType) } : {}),
    ...(str(p.type) ? { type: str(p.type) } : {}),
  };
}

export function parseRenewalInfo(jws: unknown): RenewalInfo | undefined {
  const p = decodeJwsPayload(jws);
  if (!p) return undefined;
  return {
    ...(num(p.autoRenewStatus) !== undefined ? { autoRenewStatus: num(p.autoRenewStatus) } : {}),
    ...(num(p.expirationIntent) !== undefined ? { expirationIntent: num(p.expirationIntent) } : {}),
    ...(num(p.gracePeriodExpiresDate) !== undefined ? { gracePeriodExpiresDate: num(p.gracePeriodExpiresDate) } : {}),
  };
}

/** The body of "Get All Subscription Statuses" → snapshots. Unknown shapes yield []. */
export function parseStatusResponse(body: unknown): { environment?: Environment; bundleId?: string; snapshots: SubscriptionSnapshot[] } {
  const o = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const snapshots: SubscriptionSnapshot[] = [];
  const data = Array.isArray(o.data) ? o.data : [];
  for (const group of data) {
    const last = (group as { lastTransactions?: unknown }).lastTransactions;
    if (!Array.isArray(last)) continue;
    for (const item of last as Record<string, unknown>[]) {
      const transaction = parseTransactionInfo(item.signedTransactionInfo);
      const status = num(item.status);
      if (!transaction || status === undefined) continue;
      const renewal = parseRenewalInfo(item.signedRenewalInfo);
      snapshots.push({ status, transaction, ...(renewal ? { renewal } : {}) });
    }
  }
  const environment = o.environment === 'Sandbox' ? 'Sandbox' : o.environment === 'Production' ? 'Production' : undefined;
  return { ...(environment ? { environment } : {}), ...(str(o.bundleId) ? { bundleId: str(o.bundleId) } : {}), snapshots };
}

// --- the decision -----------------------------------------------------------

export type NotEntitledReason =
  | 'not_found'
  | 'wrong_bundle'
  | 'wrong_product'
  | 'wrong_account'
  | 'revoked'
  | 'expired'
  | 'billing_retry';

export type Entitlement =
  | {
      entitled: true;
      until: number;
      productId: string;
      originalTransactionId: string;
      status: number;
    }
  | { entitled: false; reason: NotEntitledReason; originalTransactionId?: string };

const isPlusProduct = (id: string): id is PlusProductId => (PLUS_PRODUCT_IDS as readonly string[]).includes(id);

/** When service should last for one snapshot, or null if it should not. */
function serviceUntil(s: SubscriptionSnapshot): number | null {
  const t = s.transaction;
  if (t.revocationDate !== undefined || s.status === SUBSCRIPTION_STATUS.revoked) return null;
  if (s.status === SUBSCRIPTION_STATUS.active) return t.expiresDate ?? null;
  if (s.status === SUBSCRIPTION_STATUS.gracePeriod) {
    // Apple asks that service continue through a billing grace period.
    return Math.max(t.expiresDate ?? 0, s.renewal?.gracePeriodExpiresDate ?? 0) || null;
  }
  return null;
}

/**
 * Is this account entitled to Plus right now, given what Apple just said?
 * `appAccountToken` is UUIDv5(uid) — the caller's, recomputed server-side.
 * The most generous valid subscription wins (a yearly beside a lapsed monthly).
 */
export function entitlementFrom(
  snapshots: SubscriptionSnapshot[],
  expect: { bundleId: string; appAccountToken: string; nowMs: number },
): Entitlement {
  if (snapshots.length === 0) return { entitled: false, reason: 'not_found' };
  const token = expect.appAccountToken.toLowerCase();

  let best: { until: number; s: SubscriptionSnapshot } | null = null;
  // The most specific reason for refusing, in the order a person would ask.
  let reason: NotEntitledReason = 'wrong_bundle';
  const rank: NotEntitledReason[] = ['wrong_bundle', 'wrong_product', 'wrong_account', 'revoked', 'billing_retry', 'expired'];
  const worse = (r: NotEntitledReason) => {
    if (rank.indexOf(r) > rank.indexOf(reason)) reason = r;
  };
  let otid: string | undefined;

  for (const s of snapshots) {
    const t = s.transaction;
    if (t.bundleId !== expect.bundleId) continue;
    worse('wrong_product');
    if (!isPlusProduct(t.productId)) continue;
    worse('wrong_account');
    if (!t.appAccountToken || t.appAccountToken.toLowerCase() !== token) continue;
    otid = t.originalTransactionId;
    if (t.revocationDate !== undefined || s.status === SUBSCRIPTION_STATUS.revoked) {
      worse('revoked');
      continue;
    }
    if (s.status === SUBSCRIPTION_STATUS.billingRetry) {
      worse('billing_retry');
      continue;
    }
    const until = serviceUntil(s);
    if (until === null || until <= expect.nowMs) {
      worse('expired');
      continue;
    }
    if (!best || until > best.until) best = { until, s };
  }

  if (!best) return { entitled: false, reason, ...(otid ? { originalTransactionId: otid } : {}) };
  return {
    entitled: true,
    until: best.until,
    productId: best.s.transaction.productId,
    originalTransactionId: best.s.transaction.originalTransactionId,
    status: best.s.status,
  };
}

// --- talking to Apple --------------------------------------------------------

export type StatusLookup =
  | { ok: true; environment: Environment; snapshots: SubscriptionSnapshot[] }
  | { ok: false; kind: 'not_found' | 'unauthorized' | 'unavailable'; status: number };

/** One environment. 404 = Apple has no such transaction there. */
export async function fetchSubscriptionStatuses(
  config: BillingConfig,
  transactionId: string,
  environment: Environment,
  nowMs: number,
): Promise<StatusLookup> {
  const jwt = await appStoreJwt(config, nowMs);
  let response: Response;
  try {
    response = await fetch(`${HOSTS[environment]}/inApps/v1/subscriptions/${encodeURIComponent(transactionId)}`, {
      headers: { Authorization: `Bearer ${jwt}`, Accept: 'application/json' },
    });
  } catch {
    return { ok: false, kind: 'unavailable', status: 0 };
  }
  if (response.status === 404) return { ok: false, kind: 'not_found', status: 404 };
  if (response.status === 401) return { ok: false, kind: 'unauthorized', status: 401 };
  if (!response.ok) return { ok: false, kind: 'unavailable', status: response.status };
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { ok: false, kind: 'unavailable', status: response.status };
  }
  const parsed = parseStatusResponse(body);
  return { ok: true, environment: parsed.environment ?? environment, snapshots: parsed.snapshots };
}

/**
 * Production first, sandbox when production has never heard of the
 * transaction — the one order that serves TestFlight, App Review and the
 * store from the same Worker. A preferred environment (remembered from the
 * last successful verification) is tried first.
 */
export async function lookupSubscription(
  config: BillingConfig,
  transactionId: string,
  nowMs: number,
  preferred?: Environment,
): Promise<StatusLookup> {
  const order: Environment[] = preferred === 'Sandbox' ? ['Sandbox', 'Production'] : ['Production', 'Sandbox'];
  let last: StatusLookup = { ok: false, kind: 'not_found', status: 404 };
  for (const environment of order) {
    last = await fetchSubscriptionStatuses(config, transactionId, environment, nowMs);
    if (last.ok || last.kind !== 'not_found') return last;
  }
  return last;
}

// --- notifications -----------------------------------------------------------

export interface NotificationHint {
  notificationType: string;
  subtype?: string;
  transactionId?: string;
  originalTransactionId?: string;
  environment?: Environment;
}

/** What a V2 notification says about itself — used only to pick which account to re-check. */
export function parseNotification(body: unknown): NotificationHint | null {
  const o = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const outer = decodeJwsPayload(o.signedPayload);
  if (!outer) return null;
  const notificationType = str(outer.notificationType);
  if (!notificationType) return null;
  const data = (outer.data && typeof outer.data === 'object' ? outer.data : {}) as Record<string, unknown>;
  const tx = parseTransactionInfo(data.signedTransactionInfo);
  const environment = data.environment === 'Sandbox' ? 'Sandbox' : data.environment === 'Production' ? 'Production' : tx?.environment;
  return {
    notificationType,
    ...(str(outer.subtype) ? { subtype: str(outer.subtype) } : {}),
    ...(tx ? { transactionId: tx.transactionId, originalTransactionId: tx.originalTransactionId } : {}),
    ...(environment ? { environment } : {}),
  };
}

// --- KV records --------------------------------------------------------------

export const OTID_KEY = (originalTransactionId: string) => `billing:otid:${originalTransactionId}`;
export const UID_KEY = (uid: string) => `billing:uid:${uid}`;

/** What the Worker remembers about an account's subscription, for refreshes and deletion. */
export interface BillingRecord {
  originalTransactionId: string;
  productId: string;
  environment: Environment;
  until: number;
  verifiedAt: number;
}
