import { describe, expect, it } from 'vitest';

import {
  allowance,
  capsFromEnv,
  DEFAULT_CAPS,
  effectiveTier,
  emptyState,
  nextDayResetMs,
  release,
  reserve,
  RESERVATION_TTL_MS,
  roll,
  setTier,
  settle,
  type MeterState,
} from '../src/metering';

const T0 = Date.UTC(2026, 8, 20, 10, 0, 0); // 2026-09-20 10:00Z
const caps = { ...DEFAULT_CAPS, freeDailyCaptures: 3, plusDailyCaptures: 10, plusDailyMicroUsd: 10_000, ratePerMinute: 3 };

function take(state: MeterState, at: number, est = 100): MeterState {
  const r = reserve(state, caps, at, est);
  if (!r.ok) throw new Error(`unexpected refusal: ${r.reason}`);
  return settle(r.state, r.reservationId, est, at);
}

describe('caps', () => {
  it('read from env with defaults for anything unset or junk', () => {
    expect(capsFromEnv({})).toEqual(DEFAULT_CAPS);
    expect(capsFromEnv({ FREE_DAILY_CAPTURES: '5', PLUS_DAILY_MICROUSD: 'lots' })).toMatchObject({
      freeDailyCaptures: 5,
      plusDailyMicroUsd: DEFAULT_CAPS.plusDailyMicroUsd,
    });
  });
});

describe('daily count caps', () => {
  it('a free account gets its taste and no more', () => {
    // Spaced past the rate window, so it is the daily cap that answers.
    let s = emptyState(T0);
    s = take(s, T0);
    s = take(s, T0 + 61_000);
    s = take(s, T0 + 122_000);
    const fourth = reserve(s, caps, T0 + 183_000, 100);
    expect(fourth.ok).toBe(false);
    if (!fourth.ok) expect(fourth.reason).toBe('daily_cap');
    expect(allowance(s, caps, T0 + 183_000)).toMatchObject({ tier: 'free', used: 3, limit: 3, remaining: 0 });
  });

  it('counts an in-flight reservation against the cap, so a burst cannot slip under it', () => {
    const s = emptyState(T0);
    const a = reserve(s, caps, T0, 100);
    const b = reserve(a.ok ? a.state : s, caps, T0 + 1, 100);
    const c = reserve(b.ok ? b.state : s, caps, T0 + 2, 100);
    const d = reserve(c.ok ? c.state : s, caps, T0 + 3, 100);
    expect([a.ok, b.ok, c.ok, d.ok]).toEqual([true, true, true, false]);
  });

  it('resets at UTC midnight', () => {
    let s = emptyState(T0);
    for (let i = 0; i < 3; i++) s = take(s, T0 + i * 30_000);
    expect(reserve(s, caps, T0 + 100_000, 100).ok).toBe(false);
    const tomorrow = nextDayResetMs(T0) + 1;
    expect(reserve(s, caps, tomorrow, 100).ok).toBe(true);
    expect(allowance(s, caps, tomorrow).used).toBe(0);
    expect(allowance(s, caps, T0).resetsAt).toBe(Date.UTC(2026, 8, 21));
  });

  it('plus raises the count cap and lapses to free past its expiry', () => {
    const plus = setTier(emptyState(T0), 'plus', T0 + 86_400_000);
    expect(effectiveTier(plus, T0)).toBe('plus');
    expect(allowance(plus, caps, T0).limit).toBe(10);
    expect(effectiveTier(plus, T0 + 86_400_000 + 1)).toBe('free');
    expect(allowance(plus, caps, T0 + 86_400_000 + 1).limit).toBe(3);
  });
});

describe('spend caps', () => {
  it('plus has a daily spend ceiling, counted in micro-USD', () => {
    let s = setTier(emptyState(T0), 'plus', T0 + 86_400_000);
    s = take(s, T0, 6_000);
    const next = reserve(s, caps, T0 + 60_000, 6_000);
    expect(next.ok).toBe(false);
    if (!next.ok) expect(next.reason).toBe('spend_cap');
  });

  it('the global instance enforces only the total, with no rate window and no tier', () => {
    const globalCaps = { ...caps, globalDailyMicroUsd: 250 };
    let s = emptyState(T0);
    const a = reserve(s, globalCaps, T0, 100, { global: true });
    expect(a.ok).toBe(true);
    s = settle(a.ok ? a.state : s, a.ok ? a.reservationId : '', 100, T0);
    const b = reserve(s, globalCaps, T0, 100, { global: true });
    expect(b.ok).toBe(true);
    s = settle(b.ok ? b.state : s, b.ok ? b.reservationId : '', 100, T0);
    const c = reserve(s, globalCaps, T0, 100, { global: true });
    expect(c.ok).toBe(false);
    if (!c.ok) expect(c.reason).toBe('spend_cap');
    // 50 more requests in the same second: no rate limiting on the global switch.
    let many = emptyState(T0);
    for (let i = 0; i < 50; i++) {
      const r = reserve(many, { ...caps, globalDailyMicroUsd: 1_000_000 }, T0, 1, { global: true });
      expect(r.ok).toBe(true);
      many = r.ok ? r.state : many;
    }
  });
});

describe('rate window', () => {
  it('refuses the (n+1)th request inside a minute and says when to retry', () => {
    let s = emptyState(T0);
    s = take(s, T0);
    s = take(s, T0 + 10_000);
    s = take(s, T0 + 20_000);
    const r = reserve(s, { ...caps, freeDailyCaptures: 100 }, T0 + 30_000, 100);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe('rate_limited');
      expect(r.retryAfterSec).toBe(30);
    }
    expect(reserve(s, { ...caps, freeDailyCaptures: 100 }, T0 + 61_000, 100).ok).toBe(true);
  });
});

describe('reservations', () => {
  it('release drops the pre-charge without counting a capture', () => {
    const s = emptyState(T0);
    const r = reserve(s, caps, T0, 100);
    if (!r.ok) throw new Error('refused');
    const after = release(r.state, r.reservationId, T0);
    expect(after.dayCount).toBe(0);
    expect(after.reservations).toEqual([]);
    // The attempt still occupies the minute window.
    expect(after.minute).toHaveLength(1);
  });

  it('settle replaces the estimate with the real cost', () => {
    const s = emptyState(T0);
    const r = reserve(s, caps, T0, 3_000);
    if (!r.ok) throw new Error('refused');
    const after = settle(r.state, r.reservationId, 120, T0);
    expect(after).toMatchObject({ dayCount: 1, dayMicroUsd: 120, monthCount: 1, monthMicroUsd: 120, totalMicroUsd: 120 });
    expect(after.reservations).toEqual([]);
  });

  it('an abandoned reservation expires so a crashed request cannot pin a slot', () => {
    const s = emptyState(T0);
    const r = reserve(s, caps, T0, 100);
    if (!r.ok) throw new Error('refused');
    expect(roll(r.state, T0 + RESERVATION_TTL_MS - 1).reservations).toHaveLength(1);
    expect(roll(r.state, T0 + RESERVATION_TTL_MS).reservations).toHaveLength(0);
  });
});
