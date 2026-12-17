import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  INTRO_REPLAY_KEY,
  INTRO_SEEN_KEY,
  TOUR_DONE_KEY,
  getIntroReplay,
  getOnboardingFlags,
  hasIntroPlayedThisLaunch,
  markIntroPlayedThisLaunch,
  markIntroSeen,
  setIntroReplay,
} from '@/lib/onboardingFlags';

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

describe('intro replay policy', () => {
  it('defaults OFF: a fresh install sees the film once, on first launch', async () => {
    expect(await getIntroReplay()).toBe(false);
    const f = await getOnboardingFlags();
    expect(f.introSeen).toBe(false); // → the film plays this launch
    expect(f.introReplay).toBe(false); // → and not the next
  });

  it('round-trips the demo switch', async () => {
    await setIntroReplay(true);
    expect(await getIntroReplay()).toBe(true);
    expect((await getOnboardingFlags()).introReplay).toBe(true);

    await setIntroReplay(false);
    expect(await getIntroReplay()).toBe(false);
  });

  it('after the first play, only the demo switch brings the film back', async () => {
    await markIntroSeen();
    const f = await getOnboardingFlags();
    expect(f.introSeen).toBe(true);
    expect(f.introReplay).toBe(false);
    await setIntroReplay(true);
    expect((await getOnboardingFlags()).introReplay).toBe(true);
  });

  it('reads all three markers in one pass', async () => {
    await AsyncStorage.multiSet([
      [INTRO_SEEN_KEY, '1'],
      [TOUR_DONE_KEY, '1'],
      [INTRO_REPLAY_KEY, '0'],
    ]);
    expect(await getOnboardingFlags()).toEqual({
      introSeen: true,
      tourDone: true,
      introReplay: false,
    });
  });

  it('falls back to done + no replay when storage throws', async () => {
    const spy = jest
      .spyOn(AsyncStorage, 'multiGet')
      .mockRejectedValueOnce(new Error('storage down'));
    expect(await getOnboardingFlags()).toEqual({
      introSeen: true,
      tourDone: true,
      introReplay: false,
    });
    spy.mockRestore();
  });
});

describe('per-launch guard', () => {
  it('starts unset and latches once, so /intro cannot bounce back to itself', () => {
    // Module state persists for the process, exactly like a real cold launch.
    expect(hasIntroPlayedThisLaunch()).toBe(false);
    markIntroPlayedThisLaunch();
    expect(hasIntroPlayedThisLaunch()).toBe(true);
    markIntroPlayedThisLaunch();
    expect(hasIntroPlayedThisLaunch()).toBe(true);
  });
});
