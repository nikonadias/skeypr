import AsyncStorage from '@react-native-async-storage/async-storage';

import { fetchMe, type Allowance, type MeSnapshot, type Tier } from '@/ai/relayAccount';

/**
 * Entitlements — what the account may do, as the relay last told us.
 *
 * Two tiers: `free` (the calendar, sync, and Skeypr AI) and `plus` (connected
 * assistants and early features, granted by application while Skeypr is free). The relay decides; the app caches the last answer so
 * Settings can show "Plus · 287 left today" offline, and marks it stale rather
 * than guessing. Nothing here grants anything: a cached `plus` still gets a
 * 429 from the relay if the subscription lapsed, and the UI updates from that
 * reply.
 *
 * The 1.0 tier matrix (pro/command, SecureStore dev unlock, LOCAL_MAX_BUILD)
 * is gone; it had no callers.
 */
export type { Allowance, MeSnapshot, Tier };

export type Feature = 'aiCapture';

const CACHE_KEY = 'skeypr_me';

/** A snapshot older than this is shown, but flagged stale. */
export const STALE_AFTER_MS = 6 * 60 * 60 * 1000;

export function isStale(me: MeSnapshot | null, nowMs = Date.now()): boolean {
  return !me || nowMs - me.fetchedAt > STALE_AFTER_MS;
}

/** What a free account with nothing cached is assumed to have (matches the relay's default var). */
export const FREE_DAILY_DEFAULT = 200;

/** Does the tier allow `feature` at all? Allowance is the relay's call per request. */
export function tierAllows(tier: Tier, feature: Feature): boolean {
  switch (feature) {
    case 'aiCapture':
      return tier === 'free' || tier === 'plus';
  }
}

/** True when a cloud call is worth attempting: the relay would not refuse it on allowance alone. */
export function canUse(me: MeSnapshot | null, feature: Feature): boolean {
  if (!me) return true; // unknown → let the relay answer
  if (!tierAllows(me.tier, feature)) return false;
  return me.usage.remaining > 0 || me.usage.resetsAt <= Date.now();
}

export async function getCachedMe(): Promise<MeSnapshot | null> {
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MeSnapshot;
    return parsed && typeof parsed.uid === 'string' && parsed.usage ? parsed : null;
  } catch {
    return null;
  }
}

export async function setCachedMe(me: MeSnapshot | null): Promise<void> {
  try {
    if (me) await AsyncStorage.setItem(CACHE_KEY, JSON.stringify(me));
    else await AsyncStorage.removeItem(CACHE_KEY);
  } catch {
    // a cache that fails to write is just a stale display
  }
}

/** Fetch, cache, return. Throws on failure; the caller keeps whatever it had. */
export async function refreshMe(token: string): Promise<MeSnapshot> {
  const me = await fetchMe(token);
  await setCachedMe(me);
  return me;
}

/** Fold a per-reply allowance into a cached snapshot without a round trip. */
export function withAllowance(me: MeSnapshot | null, allowance: Allowance, nowMs = Date.now()): MeSnapshot | null {
  if (!me) return null;
  return { ...me, tier: allowance.tier, usage: { ...me.usage, ...allowance }, fetchedAt: nowMs };
}
