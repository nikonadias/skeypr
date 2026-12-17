import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';

import {
  HAPTIC_WAVES_STORAGE_KEY,
  __resetHapticsForTest,
  cancelRoll,
  heavyFeedback,
  isSlotOverridden,
  loadHapticWaves,
  resetSlotWave,
  rollFeedback,
  selectionFeedback,
  setHapticsEnabled,
  setSlotWave,
  suppressTouchFeedback,
  tapFeedback,
  touchFeedback,
  touchFeedbackSuppressed,
} from '../haptics';

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('expo-haptics', () => ({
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

describe('lab-saved waves', () => {
  it('overrides a slot everywhere, immediately, before the write settles', async () => {
    expect(isSlotOverridden('tap')).toBe(false);
    tapFeedback();
    expect((Haptics.impactAsync as jest.Mock).mock.calls.map((c) => c[0])).toEqual(['medium']);

    // Deliberately not awaited yet: the cache must be live for the very next
    // gesture, not only once storage has settled.
    const write = setSlotWave('tap', { points: [{ t: 0, i: 0.95 }] });
    (Haptics.impactAsync as jest.Mock).mockClear();
    tapFeedback();
    expect((Haptics.impactAsync as jest.Mock).mock.calls.map((c) => c[0])).toEqual(['rigid']);
    expect(isSlotOverridden('tap')).toBe(true);
    // Settle it before the next case, or the late write lands mid-test there.
    await write;
  });

  it('persists and reloads across a cold start', async () => {
    await setSlotWave('heavy', { points: [{ t: 0, i: 0.1 }] });
    __resetHapticsForTest();
    expect(isSlotOverridden('heavy')).toBe(false); // cache cleared

    await loadHapticWaves();
    expect(isSlotOverridden('heavy')).toBe(true);
    heavyFeedback();
    expect((Haptics.impactAsync as jest.Mock).mock.calls.map((c) => c[0])).toEqual(['soft']);
  });

  it('resets back to the shipped default', async () => {
    await setSlotWave('selection', { points: [{ t: 0, i: 1 }] });
    await resetSlotWave('selection');
    expect(isSlotOverridden('selection')).toBe(false);
    selectionFeedback();
    expect((Haptics.impactAsync as jest.Mock).mock.calls.map((c) => c[0])).toEqual(['light']);
  });

  it('a retuned multi-point slot plays as a roll, not a single tap', async () => {
    await setSlotWave('tap', {
      points: [{ t: 0, i: 0.2 }, { t: 0.3, i: 1 }],
      curve: 'linear',
    });
    jest.useFakeTimers();
    tapFeedback();
    jest.advanceTimersByTime(400);
    expect((Haptics.impactAsync as jest.Mock).mock.calls.length).toBeGreaterThan(1);
    cancelRoll();
    jest.useRealTimers();
  });

  it('ignores corrupt stored waves rather than bricking every haptic', async () => {
    await AsyncStorage.setItem(HAPTIC_WAVES_STORAGE_KEY, '{"tap":{"points":"nope"}}');
    await loadHapticWaves();
    expect(isSlotOverridden('tap')).toBe(false);
    tapFeedback();
    expect((Haptics.impactAsync as jest.Mock).mock.calls.map((c) => c[0])).toEqual(['medium']);
  });

  it('survives junk in storage entirely', async () => {
    await AsyncStorage.setItem(HAPTIC_WAVES_STORAGE_KEY, 'not json at all');
    await expect(loadHapticWaves()).resolves.toBeUndefined();
    expect(isSlotOverridden('tap')).toBe(false);
  });

  it('rollFeedback plays the live slot, so an edit is felt without a reload', async () => {
    await setSlotWave('tick', { points: [{ t: 0, i: 0.95 }] });
    jest.useFakeTimers();
    rollFeedback('tick');
    jest.advanceTimersByTime(200);
    expect((Haptics.impactAsync as jest.Mock).mock.calls.map((c) => c[0])).toEqual(['rigid']);
    cancelRoll();
    jest.useRealTimers();
  });
});

describe('the universal touch baseline', () => {
  it('fires on every touch, so nothing in the app is dead', () => {
    touchFeedback();
    expect((Haptics.impactAsync as jest.Mock).mock.calls.map((c) => c[0])).toEqual(['light']);
  });

  it('collapses a multi-finger press into one tap', () => {
    // Three touch-downs in the same instant would otherwise smear into one
    // indistinct buzz.
    touchFeedback();
    touchFeedback();
    touchFeedback();
    expect(Haptics.impactAsync).toHaveBeenCalledTimes(1);
  });

  it('goes quiet while a screen claims the whole surface, and comes back', () => {
    const release = suppressTouchFeedback();
    expect(touchFeedbackSuppressed()).toBe(true);
    touchFeedback();
    expect(Haptics.impactAsync).not.toHaveBeenCalled();

    release();
    expect(touchFeedbackSuppressed()).toBe(false);
  });

  it('needs every claim released before it comes back', () => {
    const a = suppressTouchFeedback();
    const b = suppressTouchFeedback();
    a();
    expect(touchFeedbackSuppressed()).toBe(true);
    b();
    expect(touchFeedbackSuppressed()).toBe(false);
  });

  it('ignores a release called twice rather than un-suppressing someone else', () => {
    const a = suppressTouchFeedback();
    const b = suppressTouchFeedback();
    a();
    a();
    expect(touchFeedbackSuppressed()).toBe(true);
    b();
    expect(touchFeedbackSuppressed()).toBe(false);
  });

  it('can be switched off everywhere by flattening its wave', async () => {
    // Dragging the baseline to the floor is the documented way to opt out of
    // touch feedback globally; it must actually render to nothing.
    await setSlotWave('touch', { points: [{ t: 0, i: 0 }] });
    touchFeedback();
    expect(Haptics.impactAsync).not.toHaveBeenCalled();
  });

  it('obeys the global haptics switch like everything else', async () => {
    await setHapticsEnabled(false);
    touchFeedback();
    expect(Haptics.impactAsync).not.toHaveBeenCalled();
  });
});
