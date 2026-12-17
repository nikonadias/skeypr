jest.mock('expo-audio', () => ({ createAudioPlayer: jest.fn() }));
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

import { translate } from '@/lib/translations';
import { TOUR_LEVELS, TOUR_STEPS } from '@/state/TourContext';
import { TOUR_CLIPS } from '@/services/tourClips';
import { pickVoice } from '@/services/tourVoice';

describe('the walkthrough', () => {
  it('starts on the calendar and ends back on it', () => {
    expect(TOUR_STEPS[0]!.route).toBe('/calendar');
    expect(TOUR_STEPS[TOUR_STEPS.length - 1]!.home).toBe(true);
  });

  it('runs its levels in order and uses every one of them', () => {
    let level = 1;
    for (const step of TOUR_STEPS) {
      expect(step.level).toBeGreaterThanOrEqual(level);
      expect(step.level - level).toBeLessThanOrEqual(1);
      level = step.level;
    }
    expect(level).toBe(TOUR_LEVELS.length);
  });

  it('says every line in English and in Spanish', () => {
    for (const key of [...TOUR_STEPS.map((s) => s.textKey), ...TOUR_LEVELS]) {
      expect(translate('en', key)).toBeTruthy();
      // Spanish has its own words: a key missing there falls back to the English line.
      expect(translate('es', key)).not.toBe(translate('en', key));
    }
  });

  it('has a recording for every line in English and in Spanish', () => {
    for (const step of TOUR_STEPS) {
      expect(TOUR_CLIPS.en![step.textKey]).toBeTruthy();
      expect(TOUR_CLIPS.es![step.textKey]).toBeTruthy();
    }
  });

  it('never asks for a move and opens a screen in the same step', () => {
    for (const step of TOUR_STEPS) expect(!!step.waitFor && !!step.open).toBe(false);
  });
});

describe('pickVoice', () => {
  const voices = [
    { identifier: 'en-compact', language: 'en-US', quality: 'Default' },
    { identifier: 'en-enhanced', language: 'en-GB', quality: 'Enhanced' },
    { identifier: 'es-compact', language: 'es-MX', quality: 'Default' },
  ];
  it('takes an Enhanced voice for the language when the phone has one', () => {
    expect(pickVoice(voices, 'en')).toBe('en-enhanced');
  });
  it('leaves the choice to the system otherwise', () => {
    expect(pickVoice(voices, 'es')).toBeUndefined();
    expect(pickVoice(voices, 'fr')).toBeUndefined();
  });
});
