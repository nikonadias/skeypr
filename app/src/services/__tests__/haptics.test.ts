import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';

import {
  HAPTICS_STORAGE_KEY,
  SWIPE_ROLL,
  TICK_ROLL,
  __resetHapticsForTest,
  cancelRoll,
  hapticsEnabled,
  hapticsPrimed,
  heavyFeedback,
  loadHapticsEnabled,
  notifyFeedback,
  rollFeedback,
  selectionFeedback,
  setHapticsEnabled,
  tapFeedback,
} from '../haptics';

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('expo-haptics', () => ({
  selectionAsync: jest.fn(() => Promise.resolve()),
  impactAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: {
    Light: 'light',
    Medium: 'medium',
    Heavy: 'heavy',
    Soft: 'soft',
    Rigid: 'rigid',
  },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));

beforeEach(async () => {
  __resetHapticsForTest();
  jest.clearAllMocks();
  await AsyncStorage.clear();
});

describe('the haptics gate', () => {
  it('defaults to on, so the toggle turns a felt behaviour off', () => {
    expect(hapticsEnabled()).toBe(true);
  });

  it('fires each kind when enabled, at weights you can actually feel', () => {
    selectionFeedback();
    tapFeedback();
    heavyFeedback();
    notifyFeedback('error');
    // Nothing uses selectionAsync any more: it is the faintest thing iOS
    // offers and went unnoticed through a case or in a pocket.
    expect(Haptics.selectionAsync).not.toHaveBeenCalled();
    expect((Haptics.impactAsync as jest.Mock).mock.calls.map((c) => c[0])).toEqual([
      'light',
      'medium',
      'heavy',
    ]);
    expect(Haptics.notificationAsync).toHaveBeenCalledWith('error');
  });

  it('fires nothing at all once disabled', async () => {
    await setHapticsEnabled(false);
    selectionFeedback();
    tapFeedback();
    notifyFeedback();
    expect(Haptics.selectionAsync).not.toHaveBeenCalled();
    expect(Haptics.impactAsync).not.toHaveBeenCalled();
    expect(Haptics.notificationAsync).not.toHaveBeenCalled();
  });

  it('persists the choice and reads it back', async () => {
    await setHapticsEnabled(false);
    expect(await AsyncStorage.getItem(HAPTICS_STORAGE_KEY)).toBe('false');

    __resetHapticsForTest();
    expect(hapticsEnabled()).toBe(true); // cache reset
    await loadHapticsEnabled();
    expect(hapticsEnabled()).toBe(false); // restored from storage
  });

  it('takes effect immediately, before the write settles', () => {
    void setHapticsEnabled(false);
    selectionFeedback();
    expect(Haptics.selectionAsync).not.toHaveBeenCalled();
  });

  it('keeps the default when storage holds junk', async () => {
    await AsyncStorage.setItem(HAPTICS_STORAGE_KEY, 'perhaps');
    await loadHapticsEnabled();
    expect(hapticsEnabled()).toBe(true);
  });

  it('reports primed only after a load', async () => {
    expect(hapticsPrimed()).toBe(false);
    await loadHapticsEnabled();
    expect(hapticsPrimed()).toBe(true);
  });

  it('swallows a rejecting engine rather than breaking the interaction', () => {
    (Haptics.selectionAsync as jest.Mock).mockRejectedValueOnce(new Error('no taptic engine'));
    expect(() => selectionFeedback()).not.toThrow();
  });

  it('survives unreadable storage', async () => {
    // Use the existing mock's one-shot queue rather than jest.spyOn: spying on
    // a fn that is ALREADY a jest.fn and then calling mockRestore() does not
    // put the original implementation back, which silently broke getItem for
    // every test after this one.
    (AsyncStorage.getItem as jest.Mock).mockRejectedValueOnce(new Error('nope'));
    await expect(loadHapticsEnabled()).resolves.toBe(true);
    expect(hapticsPrimed()).toBe(true);
    await expect(AsyncStorage.getItem(HAPTICS_STORAGE_KEY)).resolves.not.toBeUndefined();
  });
});

describe('rollFeedback', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    cancelRoll();
    jest.useRealTimers();
  });

  const styles = () => (Haptics.impactAsync as jest.Mock).mock.calls.map((c) => c[0]);

  it('strikes immediately, then plays the rest out over time', () => {
    rollFeedback();
    expect(Haptics.impactAsync).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(200);
    expect(Haptics.impactAsync).toHaveBeenCalledTimes(SWIPE_ROLL.length);
  });

  it('rises in weight so it swells instead of striking once', () => {
    rollFeedback();
    jest.advanceTimersByTime(200);
    expect(styles()).toEqual(['soft', 'light', 'medium', 'heavy', 'rigid']);
  });

  it('finishes well inside the calendar’s 540ms period transition', () => {
    expect(Math.max(...SWIPE_ROLL.map((s) => s.at))).toBeLessThan(540);
  });

  it('spaces steps closely enough to blend into one sensation', () => {
    const gaps = SWIPE_ROLL.slice(1).map((s, i) => s.at - SWIPE_ROLL[i].at);
    for (const gap of gaps) {
      expect(gap).toBeGreaterThan(20); // distinct enough for the engine
      expect(gap).toBeLessThanOrEqual(40); // close enough to read as a roll
    }
  });

  it('a new roll cancels one still in flight, so fast swipes stay clean', () => {
    rollFeedback();
    jest.advanceTimersByTime(35); // two in
    (Haptics.impactAsync as jest.Mock).mockClear();

    rollFeedback();
    jest.advanceTimersByTime(200);
    // Exactly one roll's worth — the abandoned tail never lands.
    expect(Haptics.impactAsync).toHaveBeenCalledTimes(SWIPE_ROLL.length);
  });

  it('goes silent mid-roll when haptics are switched off', () => {
    rollFeedback();
    jest.advanceTimersByTime(35);
    const before = (Haptics.impactAsync as jest.Mock).mock.calls.length;

    void setHapticsEnabled(false);
    jest.advanceTimersByTime(200);
    expect(Haptics.impactAsync).toHaveBeenCalledTimes(before);
  });

  it('plays nothing at all when disabled', async () => {
    await setHapticsEnabled(false);
    rollFeedback();
    jest.advanceTimersByTime(200);
    expect(Haptics.impactAsync).not.toHaveBeenCalled();
  });

  it('accepts a shorter pattern for smaller movements', () => {
    rollFeedback(TICK_ROLL);
    jest.advanceTimersByTime(200);
    expect(Haptics.impactAsync).toHaveBeenCalledTimes(TICK_ROLL.length);
    expect(styles()).toEqual(['light', 'medium', 'heavy']);
  });

  it('cancelRoll stops the remainder', () => {
    rollFeedback();
    jest.advanceTimersByTime(35);
    const before = (Haptics.impactAsync as jest.Mock).mock.calls.length;
    cancelRoll();
    jest.advanceTimersByTime(200);
    expect(Haptics.impactAsync).toHaveBeenCalledTimes(before);
  });
});
