import AsyncStorage from '@react-native-async-storage/async-storage';

import type { MeSnapshot } from '@/ai/relayAccount';
import { canUse, getCachedMe, isStale, setCachedMe, STALE_AFTER_MS, tierAllows, withAllowance } from '../entitlements';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

const NOW = 1_800_000_000_000;

function me(over: Partial<MeSnapshot> = {}): MeSnapshot {
  return {
    uid: 'u1',
    tier: 'free',
    until: null,
    productId: null,
    appAccountToken: '00000000-0000-5000-8000-000000000000',
    usage: { tier: 'free', used: 1, limit: 3, remaining: 2, resetsAt: NOW + 3_600_000 },
    caps: { free: 3, plus: 300 },
    fetchedAt: NOW,
    ...over,
  };
}

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('tiers and allowance', () => {
  it('both tiers may try AI capture; the relay decides per request', () => {
    expect(tierAllows('free', 'aiCapture')).toBe(true);
    expect(tierAllows('plus', 'aiCapture')).toBe(true);
  });

  it('canUse says whether a cloud call is worth attempting', () => {
    expect(canUse(null, 'aiCapture')).toBe(true); // unknown → ask the relay
    expect(canUse(me(), 'aiCapture')).toBe(true);
    const spent = me({ usage: { tier: 'free', used: 3, limit: 3, remaining: 0, resetsAt: NOW + 3_600_000 } });
    expect(canUse(spent, 'aiCapture')).toBe(false);
  });

  it('a spent allowance whose reset time has passed is worth trying again', () => {
    const rolled = me({ usage: { tier: 'free', used: 3, limit: 3, remaining: 0, resetsAt: 1 } });
    expect(canUse(rolled, 'aiCapture')).toBe(true);
  });
});

describe('staleness and the per-reply fold', () => {
  it('flags a snapshot older than the window, and nothing at all', () => {
    expect(isStale(null)).toBe(true);
    expect(isStale(me(), NOW + STALE_AFTER_MS - 1)).toBe(false);
    expect(isStale(me(), NOW + STALE_AFTER_MS + 1)).toBe(true);
  });

  it('withAllowance updates usage and tier without a round trip', () => {
    const next = withAllowance(me(), { tier: 'plus', used: 10, limit: 300, remaining: 290, resetsAt: NOW + 1 }, NOW + 5);
    expect(next).toMatchObject({ tier: 'plus', usage: { used: 10, limit: 300, remaining: 290 }, fetchedAt: NOW + 5 });
    expect(withAllowance(null, { tier: 'free', used: 0, limit: 3, remaining: 3, resetsAt: 0 })).toBeNull();
  });
});

describe('cache', () => {
  it('round-trips a snapshot and clears it', async () => {
    await setCachedMe(me());
    expect(await getCachedMe()).toMatchObject({ uid: 'u1', tier: 'free' });
    await setCachedMe(null);
    expect(await getCachedMe()).toBeNull();
  });

  it('ignores a corrupt cache instead of trusting it', async () => {
    await AsyncStorage.setItem('skeypr_me', '{"nope":true}');
    expect(await getCachedMe()).toBeNull();
    await AsyncStorage.setItem('skeypr_me', 'not json');
    expect(await getCachedMe()).toBeNull();
  });
});
