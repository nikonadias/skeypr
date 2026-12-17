import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Seven taps on the version line in Settings › About reveal the demo
 * controls — today, the "play the intro on every launch" switch. It is for
 * Eli's own phone when he shows the app; nobody else should see a switch
 * that makes a 70-second film open the app every time.
 *
 * Persisted, so his phone stays unlocked across launches. Taps must land
 * within a few seconds of each other so they cannot accumulate across
 * visits; the first taps are silent on purpose. Fails CLOSED when storage is
 * unreadable.
 */
export const DEMO_UNLOCK_KEY = 'skeypr_demo_unlocked';
export const DEMO_UNLOCK_TAPS = 7;
const TAP_WINDOW_MS = 3_000;

export async function isDemoUnlocked(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(DEMO_UNLOCK_KEY)) === '1';
  } catch {
    return false;
  }
}

export async function setDemoUnlocked(on: boolean): Promise<void> {
  try {
    if (on) await AsyncStorage.setItem(DEMO_UNLOCK_KEY, '1');
    else await AsyncStorage.removeItem(DEMO_UNLOCK_KEY);
  } catch {
    // best-effort — the reveal still holds for this session
  }
}

/** Pure: the next tap count, or 0 when the window lapsed. */
export function nextTapCount(previous: { count: number; at: number }, now: number): number {
  return now - previous.at <= TAP_WINDOW_MS ? previous.count + 1 : 1;
}

export function useDemoUnlock(): { unlocked: boolean; tap: () => void; lock: () => void } {
  const [unlocked, setUnlocked] = useState(false);
  const taps = useRef({ count: 0, at: 0 });

  useEffect(() => {
    let active = true;
    void isDemoUnlocked().then((v) => {
      if (active) setUnlocked(v);
    });
    return () => {
      active = false;
    };
  }, []);

  const tap = useCallback(() => {
    const now = Date.now();
    const count = nextTapCount(taps.current, now);
    taps.current = { count, at: now };
    if (count >= DEMO_UNLOCK_TAPS) {
      taps.current = { count: 0, at: 0 };
      setUnlocked(true);
      void setDemoUnlocked(true);
    }
  }, []);

  const lock = useCallback(() => {
    setUnlocked(false);
    void setDemoUnlocked(false);
  }, []);

  return { unlocked, tap, lock };
}
