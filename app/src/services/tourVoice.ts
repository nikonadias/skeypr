import AsyncStorage from '@react-native-async-storage/async-storage';
import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import * as Speech from 'expo-speech';

import { TOUR_CLIPS } from './tourClips';

/**
 * The walkthrough read aloud (Eli, 2026-11-18: "lets add a voice to it too
 * lets just have siri say it if thats possible").
 *
 * A recorded clip when there is one for the line and language
 * (tourClips.ts): Eli heard the phone's own voice on build 70 and chose
 * "sounds bad", and that voice can not be made better from inside an app.
 * Any other language falls back to the phone's speaking voice, through
 * Apple's speech synthesiser. The Siri voices themselves are not offered to
 * apps: Apple keeps them for Siri and for Spoken Content in Settings.
 */

export const TOUR_SOUND_KEY = 'skeypr_tour_sound';

/** On unless the person turned it off. */
export async function loadTourSound(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(TOUR_SOUND_KEY)) !== '0';
  } catch {
    return true;
  }
}

export async function saveTourSound(on: boolean): Promise<void> {
  try {
    await AsyncStorage.setItem(TOUR_SOUND_KEY, on ? '1' : '0');
  } catch {
    // the choice lasts for this run only
  }
}

/** Pure: the best voice for a language out of what the phone reports, or undefined to let the system pick. */
export function pickVoice(voices: readonly { identifier: string; language: string; quality?: string }[], lang: string): string | undefined {
  const want = lang.toLowerCase().slice(0, 2);
  const mine = voices.filter((v) => v.language.toLowerCase().startsWith(want));
  return mine.find((v) => v.quality === 'Enhanced')?.identifier;
}

const chosen = new Map<string, string | undefined>();

async function voiceFor(lang: string): Promise<string | undefined> {
  if (chosen.has(lang)) return chosen.get(lang);
  let id: string | undefined;
  try {
    id = pickVoice(await Speech.getAvailableVoicesAsync(), lang);
  } catch {
    id = undefined;
  }
  chosen.set(lang, id);
  return id;
}

// Each line gets a number, so a line that was cut off cannot report itself
// finished over the one that replaced it.
let line = 0;

let player: AudioPlayer | null = null;

function stopClip(): void {
  const p = player;
  player = null;
  try {
    p?.pause();
    p?.remove();
  } catch {
    // already gone
  }
}

/**
 * Say one line, dropping whatever was being said. `key` is the line's
 * translation key, which is how its recording is found. `onTalking` follows
 * the voice starting and stopping.
 */
export function say(key: string, text: string, lang: string, onTalking?: (talking: boolean) => void): void {
  const mine = ++line;
  const done = () => {
    if (mine === line) onTalking?.(false);
  };
  stopClip();
  const clip = TOUR_CLIPS[lang.toLowerCase().slice(0, 2)]?.[key];
  if (clip) {
    void Speech.stop().catch(() => undefined);
    try {
      const p = createAudioPlayer(clip);
      player = p;
      p.addListener('playbackStatusUpdate', (status) => {
        if (status.didJustFinish) done();
      });
      p.play();
      onTalking?.(true);
    } catch {
      done();
    }
    return;
  }
  void (async () => {
    try {
      await Speech.stop();
      const voice = await voiceFor(lang);
      if (mine !== line) return;
      // The curly quotes around an example are read as a pause, not said.
      Speech.speak(text.replace(/[“”«»]/g, ''), {
        language: lang,
        voice,
        onStart: () => {
          if (mine === line) onTalking?.(true);
        },
        onDone: done,
        onStopped: done,
        onError: done,
      });
    } catch {
      done();
    }
  })();
}

export function hush(): void {
  line++;
  stopClip();
  void Speech.stop().catch(() => undefined);
}
