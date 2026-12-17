import AsyncStorage from '@react-native-async-storage/async-storage';

import { INTRO_HAPTIC_TRACK } from '@/lib/introHapticTrack';
import {
  INTRO_TRACK_STORAGE_KEY,
  clearSavedIntroTrack,
  getIntroTrack,
} from '@/services/introHaptics';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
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

/**
 * A score saved on a phone by the on-device editor, which shipped up to
 * 1.0.0(6) behind a seven-tap unlock.
 */
const SAVED_ON_PHONE = JSON.stringify([
  { t: 0, w: 'medium' },
  { t: 0.945, w: 'medium' },
  { t: 55, w: 'rigid' },
]);

beforeEach(async () => {
  await AsyncStorage.clear();
});

/**
 * The film plays the score in the build. Nothing else.
 *
 * It used to prefer a score saved on the device, because the on-device editor
 * had nowhere else to put one. Removing that editor left the preference in
 * place with no way to undo it: a phone that had ever saved an edit kept
 * playing it, every later build was installed and never felt, and the app
 * offered nothing that could clear it. That is not a stale test — it is the
 * bug where authoring a new score on the desktop changed nothing on the phone.
 */
describe('the film score comes from the build', () => {
  it('plays the shipped score', () => {
    expect(getIntroTrack()).toBe(INTRO_HAPTIC_TRACK);
  });

  it('plays the shipped score even with an old edit sitting in storage', async () => {
    await AsyncStorage.setItem(INTRO_TRACK_STORAGE_KEY, SAVED_ON_PHONE);
    expect(getIntroTrack()).toBe(INTRO_HAPTIC_TRACK);
  });

  it('clears that old edit, because only the app can reach it', async () => {
    await AsyncStorage.setItem(INTRO_TRACK_STORAGE_KEY, SAVED_ON_PHONE);
    await clearSavedIntroTrack();
    expect(await AsyncStorage.getItem(INTRO_TRACK_STORAGE_KEY)).toBeNull();
  });

  it('is fine on a phone that never had one', async () => {
    await expect(clearSavedIntroTrack()).resolves.toBeUndefined();
    expect(getIntroTrack()).toBe(INTRO_HAPTIC_TRACK);
  });

  it('survives storage that cannot be written', async () => {
    const boom = jest
      .spyOn(AsyncStorage, 'removeItem')
      .mockRejectedValueOnce(new Error('storage is gone'));
    // Startup must not be taken down by a cleanup that could not run.
    await expect(clearSavedIntroTrack()).resolves.toBeUndefined();
    boom.mockRestore();
  });
});
