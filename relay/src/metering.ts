/**
 * Per-account metering — the state machine behind MeterDO, kept pure so every
 * rule is unit-testable without a Durable Object.
 *
 * What it enforces, per UTC day:
 *   - a count of captures by tier (free: a taste; plus: the paid allowance),
 *   - a spend ceiling in micro-USD for every account (so a pathological
 *     prompt or a scripted account cannot run up the bill; while Skeypr is
 *     free the daily count is a ceiling nobody should meet, and this is the
 *     real guard),
 *   - a per-minute rate window,
 * and, on the singleton `__global__` instance, the kill switch: total
 * micro-USD across every account for the day.
 *
 * Money moves in two steps. `reserve` pre-charges an estimate before the
 * model is called, so two requests in flight cannot both squeeze under a cap;
 * `settle` replaces the estimate with the real cost once the tokens are
 * known; `release` drops it when the provider failed (a failure is never the
 * user's quota to pay for). A reservation nobody settles expires after
 * RESERVATION_TTL_MS so a crashed request cannot pin a slot forever.
 */

export type Tier = 'free' | 'plus';

export interface MeterCaps {
  freeDailyCaptures: number;
  plusDailyCaptures: number;
  /** Spend ceiling per account per UTC day, micro-USD, both tiers (the name predates free AI). */
  plusDailyMicroUsd: number;
  ratePerMinute: number;
  /** Every account together, per UTC day, micro-USD. The kill switch. */
  globalDailyMicroUsd: number;
  /**
   * While Skeypr is free, every account counts as Plus: no feature is gated
   * and nothing is sold. Turning it off brings the tiers back exactly as
   * they were (EVERYONE_PLUS = "false").
   */
  everyonePlus: boolean;
  /** Goals a free account may have the agent plan before Plus (src/goals.ts). 0 means none. */
  freePlannedGoals: number;
}

export const DEFAULT_CAPS: MeterCaps = {
  freeDailyCaptures: 200,
  plusDailyCaptures: 300,
  plusDailyMicroUsd: 200_000, // $0.20
  ratePerMinute: 10,
  globalDailyMicroUsd: 20_000_000, // $20
  everyonePlus: false,
  freePlannedGoals: 1,
};

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function nonNegativeInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

/** Caps from Worker vars, each falling back to the default when unset or junk. */
export function capsFromEnv(env: Record<string, string | undefined>): MeterCaps {
  return {
    freeDailyCaptures: positiveInt(env.FREE_DAILY_CAPTURES, DEFAULT_CAPS.freeDailyCaptures),
    plusDailyCaptures: positiveInt(env.PLUS_DAILY_CAPTURES, DEFAULT_CAPS.plusDailyCaptures),
    plusDailyMicroUsd: positiveInt(env.PLUS_DAILY_MICROUSD, DEFAULT_CAPS.plusDailyMicroUsd),
    ratePerMinute: positiveInt(env.RATE_PER_MINUTE, DEFAULT_CAPS.ratePerMinute),
    globalDailyMicroUsd: positiveInt(env.GLOBAL_DAILY_MICROUSD, DEFAULT_CAPS.globalDailyMicroUsd),
    everyonePlus: env.EVERYONE_PLUS === 'true',
    freePlannedGoals: nonNegativeInt(env.FREE_PLANNED_GOALS, DEFAULT_CAPS.freePlannedGoals),
  };
}

export const RESERVATION_TTL_MS = 60_000;
const MINUTE_MS = 60_000;

export interface Reservation {
  id: string;
  microUsd: number;
  at: number;
}

export interface MeterState {
  tier: Tier;
  /** Plus lapses to free on its own when this passes. */
  tierUntil: number | null;
  productId?: string;
  originalTransactionId?: string;
  day: string;
  dayCount: number;
  dayMicroUsd: number;
  month: string;
  monthCount: number;
  monthMicroUsd: number;
  totalCount: number;
  totalMicroUsd: number;
  /** Timestamps (ms) of requests within the last minute. */
  minute: number[];
  reservations: Reservation[];
  /** Set by purgedState: this is what is left of a deleted account, wiped once its day is over. */
  purgedAt?: number;
  /** Voice sessions charged up front and waiting for their real cost (closeVoice). */
  voice?: OpenVoice[];
  /** Goal ids planned on the free taste (src/goals.ts). Never reset by a reinstall: it lives here, per account. */
  freeGoals?: string[];
}

/**
 * A voice session is charged its ceiling when it starts, because a
 * conversation outlives any reservation. When the engine reports what it
 * really cost, closeVoice hands back the difference, once.
 */
export interface OpenVoice {
  id: string;
  charged: number;
  at: number;
  conversationId?: string;
}

/** Open sessions older than this are given up on: the charge stands. */
export const VOICE_OPEN_TTL_MS = 2 * 24 * 60 * 60 * 1000;
const VOICE_OPEN_MAX = 20;

export function openVoice(state: MeterState, entry: OpenVoice, nowMs: number): MeterState {
  const s = roll(state, nowMs);
  const kept = (s.voice ?? []).filter((v) => v.id !== entry.id).slice(-(VOICE_OPEN_MAX - 1));
  return { ...s, voice: [...kept, entry] };
}

/** Refund what the session did not use. An unknown or closed id refunds nothing. */
export function closeVoice(state: MeterState, id: string, actualMicroUsd: number, nowMs: number): { state: MeterState; refunded: number } {
  const s = roll(state, nowMs);
  const open = (s.voice ?? []).find((v) => v.id === id);
  if (!open) return { state: s, refunded: 0 };
  const refund = Math.max(0, open.charged - Math.max(0, Math.floor(actualMicroUsd)));
  const sameDay = dayKey(open.at) === s.day;
  const sameMonth = monthKey(open.at) === s.month;
  return {
    state: {
      ...s,
      voice: (s.voice ?? []).filter((v) => v.id !== id),
      dayMicroUsd: sameDay ? Math.max(0, s.dayMicroUsd - refund) : s.dayMicroUsd,
      monthMicroUsd: sameMonth ? Math.max(0, s.monthMicroUsd - refund) : s.monthMicroUsd,
      totalMicroUsd: Math.max(0, s.totalMicroUsd - refund),
    },
    refunded: refund,
  };
}

export function dayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function monthKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 7);
}

/** Next UTC midnight, ms. */
export function nextDayResetMs(nowMs: number): number {
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

export function emptyState(nowMs: number): MeterState {
  return {
    tier: 'free',
    tierUntil: null,
    day: dayKey(nowMs),
    dayCount: 0,
    dayMicroUsd: 0,
    month: monthKey(nowMs),
    monthCount: 0,
    monthMicroUsd: 0,
    totalCount: 0,
    totalMicroUsd: 0,
    minute: [],
    reservations: [],
  };
}

/** Plus counts only while its expiry is ahead, or for everyone while Skeypr is free. */
export function effectiveTier(state: MeterState, nowMs: number, everyonePlus = false): Tier {
  if (everyonePlus) return 'plus';
  return state.tier === 'plus' && state.tierUntil !== null && state.tierUntil > nowMs ? 'plus' : 'free';
}

/** Bring counters up to date: day/month rollovers, stale reservations, the minute window. */
export function roll(state: MeterState, nowMs: number): MeterState {
  const day = dayKey(nowMs);
  const month = monthKey(nowMs);
  return {
    ...state,
    ...(state.day !== day ? { day, dayCount: 0, dayMicroUsd: 0 } : {}),
    ...(state.month !== month ? { month, monthCount: 0, monthMicroUsd: 0 } : {}),
    minute: state.minute.filter((t) => nowMs - t < MINUTE_MS),
    reservations: state.reservations.filter((r) => nowMs - r.at < RESERVATION_TTL_MS),
    ...(state.voice ? { voice: state.voice.filter((v) => nowMs - v.at < VOICE_OPEN_TTL_MS) } : {}),
  };
}

export interface Allowance {
  tier: Tier;
  /** Captures counted today, in-flight ones included. */
  used: number;
  limit: number;
  remaining: number;
  /** When `used` resets to zero, ms. */
  resetsAt: number;
  minuteRemaining: number;
  /** Today's settled spend, micro-USD. */
  microUsd: number;
}

function inflight(state: MeterState): { count: number; microUsd: number } {
  return {
    count: state.reservations.length,
    microUsd: state.reservations.reduce((sum, r) => sum + r.microUsd, 0),
  };
}

export function allowance(state: MeterState, caps: MeterCaps, nowMs: number): Allowance {
  const s = roll(state, nowMs);
  const tier = effectiveTier(s, nowMs, caps.everyonePlus);
  const limit = tier === 'plus' ? caps.plusDailyCaptures : caps.freeDailyCaptures;
  const used = s.dayCount + inflight(s).count;
  return {
    tier,
    used,
    limit,
    remaining: Math.max(0, limit - used),
    resetsAt: nextDayResetMs(nowMs),
    minuteRemaining: Math.max(0, caps.ratePerMinute - s.minute.length),
    microUsd: s.dayMicroUsd,
  };
}

export type ReserveOutcome =
  | { ok: true; state: MeterState; reservationId: string; allowance: Allowance }
  | {
      ok: false;
      state: MeterState;
      reason: 'rate_limited' | 'daily_cap' | 'spend_cap';
      retryAfterSec?: number;
      allowance: Allowance;
    };

/**
 * Take a slot. `global` instances enforce only the spend kill switch — they
 * have no tier and no rate window of their own.
 */
export function reserve(
  state: MeterState,
  caps: MeterCaps,
  nowMs: number,
  estMicroUsd: number,
  opts: { global?: boolean; id?: string } = {},
): ReserveOutcome {
  const s = roll(state, nowMs);
  const est = Math.max(0, Math.floor(estMicroUsd));
  const fly = inflight(s);
  const id = opts.id ?? `${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  if (opts.global) {
    if (s.dayMicroUsd + fly.microUsd + est > caps.globalDailyMicroUsd) {
      return { ok: false, state: s, reason: 'spend_cap', allowance: allowance(s, caps, nowMs) };
    }
    const next = { ...s, reservations: [...s.reservations, { id, microUsd: est, at: nowMs }] };
    return { ok: true, state: next, reservationId: id, allowance: allowance(next, caps, nowMs) };
  }

  if (s.minute.length >= caps.ratePerMinute) {
    const oldest = Math.min(...s.minute);
    return {
      ok: false,
      state: s,
      reason: 'rate_limited',
      retryAfterSec: Math.max(1, Math.ceil((oldest + MINUTE_MS - nowMs) / 1000)),
      allowance: allowance(s, caps, nowMs),
    };
  }

  const tier = effectiveTier(s, nowMs, caps.everyonePlus);
  const limit = tier === 'plus' ? caps.plusDailyCaptures : caps.freeDailyCaptures;
  if (s.dayCount + fly.count >= limit) {
    return { ok: false, state: s, reason: 'daily_cap', allowance: allowance(s, caps, nowMs) };
  }
  if (s.dayMicroUsd + fly.microUsd + est > caps.plusDailyMicroUsd) {
    return { ok: false, state: s, reason: 'spend_cap', allowance: allowance(s, caps, nowMs) };
  }

  const next: MeterState = {
    ...s,
    minute: [...s.minute, nowMs],
    reservations: [...s.reservations, { id, microUsd: est, at: nowMs }],
  };
  return { ok: true, state: next, reservationId: id, allowance: allowance(next, caps, nowMs) };
}

/** Replace a reservation with the real cost. Unknown ids (expired) still count the spend. */
export function settle(state: MeterState, reservationId: string, microUsd: number, nowMs: number): MeterState {
  const s = roll(state, nowMs);
  const cost = Math.max(0, Math.floor(microUsd));
  return {
    ...s,
    dayCount: s.dayCount + 1,
    dayMicroUsd: s.dayMicroUsd + cost,
    monthCount: s.monthCount + 1,
    monthMicroUsd: s.monthMicroUsd + cost,
    totalCount: s.totalCount + 1,
    totalMicroUsd: s.totalMicroUsd + cost,
    reservations: s.reservations.filter((r) => r.id !== reservationId),
  };
}

/**
 * What is left of a ledger when its account is deleted. The Firebase user can
 * outlive this call, so a full wipe would hand back a fresh daily cap. Today's
 * counters stay until the day rolls; everything else goes. Null when today
 * holds nothing worth keeping.
 */
export function purgedState(state: MeterState | null, nowMs: number): MeterState | null {
  if (!state) return null;
  const s = roll(state, nowMs);
  if (s.dayCount === 0 && s.dayMicroUsd === 0 && s.minute.length === 0 && s.reservations.length === 0) return null;
  return {
    ...emptyState(nowMs),
    dayCount: s.dayCount,
    dayMicroUsd: s.dayMicroUsd,
    minute: s.minute,
    reservations: s.reservations,
    purgedAt: nowMs,
  };
}

/** Drop a reservation without charging — the provider failed. */
export function release(state: MeterState, reservationId: string, nowMs: number): MeterState {
  const s = roll(state, nowMs);
  return {
    ...s,
    // The attempt still counts toward the minute window: a failing provider
    // is not a reason to let one client hammer it.
    reservations: s.reservations.filter((r) => r.id !== reservationId),
  };
}

export function setTier(
  state: MeterState,
  tier: Tier,
  until: number | null,
  ids: { productId?: string; originalTransactionId?: string } = {},
): MeterState {
  // An account with a tier is live again, so the purge alarm must leave it be.
  const { purgedAt: _purgedAt, ...live } = state;
  return {
    ...live,
    tier,
    tierUntil: tier === 'plus' ? until : null,
    ...(ids.productId !== undefined ? { productId: ids.productId } : {}),
    ...(ids.originalTransactionId !== undefined ? { originalTransactionId: ids.originalTransactionId } : {}),
  };
}
