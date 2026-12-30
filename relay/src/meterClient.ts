/**
 * The Worker's side of MeterDO: typed calls over the DO's fetch interface.
 * Kept behind an interface so tests can substitute an in-memory namespace
 * that runs the same pure functions.
 */
import type { BetaApplication, BetaValidation } from './beta';
import type { PlusApplication } from './applications';
import type { GoalClaimReply, GoalStanding } from './goals';
import type { Allowance, OpenVoice, Tier } from './metering';

export interface MeterNamespace {
  get(id: DurableObjectId): { fetch(request: Request): Promise<Response> };
  idFromName(name: string): DurableObjectId;
}

export const GLOBAL_METER = '__global__';

export function meterNameFor(uid: string): string {
  return `u:${uid}`;
}

async function call<T>(ns: MeterNamespace, name: string, path: string, body?: unknown): Promise<T> {
  const stub = ns.get(ns.idFromName(name));
  const response = await stub.fetch(
    new Request(`https://meter.internal${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
  return (await response.json()) as T;
}

export type ReserveReply =
  | { ok: true; reservationId: string; allowance: Allowance }
  | { ok: false; reason: 'rate_limited' | 'daily_cap' | 'spend_cap'; retryAfterSec?: number; allowance: Allowance };

export interface StatusReply {
  tier: Tier;
  tierUntil: number | null;
  productId: string | null;
  originalTransactionId: string | null;
  allowance: Allowance;
  month: { count: number; microUsd: number };
  total: { count: number; microUsd: number };
  goals: GoalStanding;
}

export const meter = {
  reserve: (ns: MeterNamespace, name: string, estMicroUsd: number, global = false) =>
    call<ReserveReply>(ns, name, '/reserve', { estMicroUsd, global }),
  settle: (ns: MeterNamespace, name: string, reservationId: string, microUsd: number) =>
    call<{ ok: true; allowance: Allowance }>(ns, name, '/settle', { reservationId, microUsd }),
  release: (ns: MeterNamespace, name: string, reservationId: string) =>
    call<{ ok: true; allowance: Allowance }>(ns, name, '/release', { reservationId }),
  status: (ns: MeterNamespace, name: string) => call<StatusReply>(ns, name, '/status'),
  setTier: (
    ns: MeterNamespace,
    name: string,
    tier: Tier,
    until: number | null,
    ids: { productId?: string; originalTransactionId?: string } = {},
  ) => call<{ ok: true; tier: Tier; tierUntil: number | null }>(ns, name, '/tier', { tier, until, ...ids }),
  claimGoal: (ns: MeterNamespace, name: string, goalId: string) => call<GoalClaimReply>(ns, name, '/goals/claim', { goalId }),
  purge: (ns: MeterNamespace, name: string) => call<{ ok: true }>(ns, name, '/purge', {}),
  voiceOpen: (ns: MeterNamespace, name: string, id: string, charged: number, conversationId?: string) =>
    call<{ ok: true }>(ns, name, '/voice/open', { id, charged, ...(conversationId ? { conversationId } : {}) }),
  voicePending: (ns: MeterNamespace, name: string) => call<{ voice: OpenVoice[] }>(ns, name, '/voice/pending', {}),
  voiceClose: (ns: MeterNamespace, name: string, id: string, actualMicroUsd: number) =>
    call<{ ok: true; refunded: number; allowance: Allowance }>(ns, name, '/voice/close', { id, actualMicroUsd }),
};

/** Plus applications, all on the `__global__` instance. */
export const applications = {
  apply: (ns: MeterNamespace, uid: string, email: string | null, note: string) =>
    call<{ ok: true; application: PlusApplication }>(ns, GLOBAL_METER, '/applications/apply', { uid, email, note }),
  get: (ns: MeterNamespace, uid: string) =>
    call<{ application: PlusApplication | null }>(ns, GLOBAL_METER, '/applications/get', { uid }),
  decide: (ns: MeterNamespace, uid: string, status: 'approved' | 'declined') =>
    call<{ ok: true; application: PlusApplication | null }>(ns, GLOBAL_METER, '/applications/decide', { uid, status }),
  remove: (ns: MeterNamespace, uid: string) => call<{ ok: true }>(ns, GLOBAL_METER, '/applications/remove', { uid }),
  list: (ns: MeterNamespace) => call<{ applications: PlusApplication[] }>(ns, GLOBAL_METER, '/applications/list', {}),
};

/** Beta tester applications from skeypr.com/beta (src/beta.ts). */
export const beta = {
  apply: (ns: MeterNamespace, value: BetaValidation & { ok: true }) =>
    call<{ ok: true; application: BetaApplication }>(ns, GLOBAL_METER, '/beta/apply', { value }),
  decide: (ns: MeterNamespace, email: string, status: 'approved' | 'declined') =>
    call<{ ok: true; application: BetaApplication | null }>(ns, GLOBAL_METER, '/beta/decide', { email, status }),
  list: (ns: MeterNamespace) => call<{ applications: BetaApplication[] }>(ns, GLOBAL_METER, '/beta/list', {}),
};
