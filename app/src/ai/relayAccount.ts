import { PLUS_POLICY } from '@/lib/plusPolicy';

import { RELAY_URL } from './cloudCapture';

/**
 * The relay's account surface — what the app needs to know about its own
 * standing: tier, today's allowance, the StoreKit account token. Every call
 * carries the Firebase ID token; the relay is the authority, the app only
 * displays what it is told.
 */

export type Tier = 'free' | 'plus';

export interface Allowance {
  tier: Tier;
  used: number;
  limit: number;
  remaining: number;
  /** ms epoch — when `used` resets (midnight UTC). */
  resetsAt: number;
  minuteRemaining?: number;
  microUsd?: number;
}

export interface MeSnapshot {
  uid: string;
  tier: Tier;
  /** ms epoch when Plus lapses, or null. */
  until: number | null;
  productId: string | null;
  appAccountToken: string;
  usage: Allowance;
  caps: { free: number; plus: number };
  /** The free goal taste: goals planned free so far, and how many the relay allows. Absent in a snapshot cached by an older build. */
  goals?: { used: number; limit: number };
  /** When this was fetched, ms — the UI says "as of" when it is stale. */
  fetchedAt: number;
}

export class RelayAccountError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function asNumber(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** Coerce whatever the relay sent into an Allowance; a missing field is 0, never undefined UI. */
export function normalizeAllowance(raw: unknown): Allowance | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const tier: Tier = o.tier === 'plus' ? 'plus' : 'free';
  const used = asNumber(o.used);
  const limit = asNumber(o.limit);
  return {
    tier,
    used,
    limit,
    remaining: asNumber(o.remaining, Math.max(0, limit - used)),
    resetsAt: asNumber(o.resetsAt),
    ...(o.minuteRemaining !== undefined ? { minuteRemaining: asNumber(o.minuteRemaining) } : {}),
    ...(o.microUsd !== undefined ? { microUsd: asNumber(o.microUsd) } : {}),
  };
}

export async function fetchMe(
  token: string,
  options: { fetchImpl?: typeof fetch; now?: number } = {},
): Promise<MeSnapshot> {
  const doFetch = options.fetchImpl ?? fetch;
  const response = await doFetch(`${RELAY_URL}/me`, {
    method: 'GET',
    headers: { authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new RelayAccountError(response.status, `relay /me returned ${response.status}`);
  const body = (await response.json()) as Record<string, unknown>;
  const usage = normalizeAllowance(body.usage);
  if (typeof body.uid !== 'string' || !usage || typeof body.appAccountToken !== 'string') {
    throw new RelayAccountError(502, 'relay /me returned an unexpected shape');
  }
  const caps = (body.caps ?? {}) as Record<string, unknown>;
  return {
    uid: body.uid,
    tier: body.tier === 'plus' ? 'plus' : 'free',
    until: body.until === null || body.until === undefined ? null : asNumber(body.until),
    productId: typeof body.productId === 'string' ? body.productId : null,
    appAccountToken: body.appAccountToken,
    usage,
    caps: { free: asNumber(caps.free, 200), plus: asNumber(caps.plus, 300) },
    goals: {
      used: asNumber((body.goals as Record<string, unknown> | undefined)?.used, 0),
      limit: asNumber((body.goals as Record<string, unknown> | undefined)?.limit, PLUS_POLICY.freePlannedGoals),
    },
    fetchedAt: options.now ?? Date.now(),
  };
}

export type PurchaseVerification =
  | { ok: true; tier: 'plus'; until: number | null; productId: string | null; environment: string | null }
  | { ok: false; reason: string; tier: Tier; until: number | null };

/**
 * Hand a StoreKit transaction to the relay, which asks Apple and sets the
 * tier. 200 and 402 are both answers (yes / no, with a reason); anything
 * else throws, and the caller must NOT finish the transaction — StoreKit
 * will offer it again and the next attempt verifies it.
 */
export async function verifyPurchase(
  token: string,
  transactionId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PurchaseVerification> {
  const response = await fetchImpl(`${RELAY_URL}/billing/verify`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ transactionId }),
  });
  if (response.status !== 200 && response.status !== 402) {
    throw new RelayAccountError(response.status, `relay /billing/verify returned ${response.status}`);
  }
  const body = (await response.json()) as Record<string, unknown>;
  const until = body.until === null || body.until === undefined ? null : asNumber(body.until);
  if (response.status === 200) {
    return {
      ok: true,
      tier: 'plus',
      until,
      productId: typeof body.productId === 'string' ? body.productId : null,
      environment: typeof body.environment === 'string' ? body.environment : null,
    };
  }
  return {
    ok: false,
    reason: typeof body.reason === 'string' ? body.reason : 'not_entitled',
    tier: body.tier === 'plus' ? 'plus' : 'free',
    until,
  };
}

/**
 * May the agent plan this goal? Asks the relay, which keeps the free goal
 * count per account (so a reinstall cannot reset it). Only a 402 is a no:
 * anything else, a relay without the route included, lets the plan through,
 * because the relay is the one that enforces it and a broken check must not
 * lock a paying person out.
 */
export async function claimGoalPlan(token: string, goalId: string, fetchImpl: typeof fetch = fetch): Promise<'ok' | 'plus_required'> {
  try {
    const response = await fetchImpl(`${RELAY_URL}/me/goals/claim`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ goalId }),
    });
    return response.status === 402 ? 'plus_required' : 'ok';
  } catch {
    return 'ok';
  }
}

/** Part of account deletion: everything the relay holds for this account. */
export async function deleteMe(token: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const response = await fetchImpl(`${RELAY_URL}/me`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token}` },
  });
  if (!response.ok && response.status !== 404) {
    throw new RelayAccountError(response.status, `relay DELETE /me returned ${response.status}`);
  }
}
