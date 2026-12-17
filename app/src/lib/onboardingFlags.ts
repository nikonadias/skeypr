import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * First-launch onboarding flags (intro video + guided tour) and the intro
 * replay policy.
 *
 * Persisted markers in AsyncStorage:
 *  - INTRO_SEEN_KEY:  the full-screen intro video has played (or was skipped)
 *                     at least once. Gates the *first-launch* flow only.
 *  - TOUR_DONE_KEY:   the game-style guided tour finished (or was skipped).
 *  - INTRO_REPLAY_KEY: '1' | '0' — play the intro video on EVERY cold launch,
 *                     not just the first. Defaults to OFF (see below).
 *
 * Routing (src/app/index.tsx) reads them to decide where a launch lands:
 * film → signup → /tour-start → tabs. On a first launch the film is not a
 * screen at all — it is laid over signup and dissolves off it (IntroVideo);
 * /intro is the route the later, replay launches use. Users who had a username
 * before this
 * feature shipped (both flags absent + already onboarded) are "grandfathered":
 * index.tsx silently sets both flags so they are not onboarded again. The tour
 * remains replayable programmatically via useTour().start().
 *
 * Replay: everyone sees the launch film ONCE, on first launch (Eli,
 * 2026-09-20: "the film will only play the first time they download the
 * app"). Playing it on every cold launch is a demo mode for his own phone —
 * the switch for it lives in Settings › Intro, revealed by seven taps on the
 * version line (src/lib/demoUnlock.ts), so it never needs a rebuild and never
 * shows up for anyone who did not go looking. Skip is on screen from the
 * first frame either way.
 */

export const INTRO_SEEN_KEY = 'skeypr_intro_seen';
export const TOUR_DONE_KEY = 'skeypr_tour_done';
export const INTRO_REPLAY_KEY = 'skeypr_intro_every_launch';

/** Unset = off: the film plays on the first launch only. */
const INTRO_REPLAY_DEFAULT = false;

/**
 * Set for the lifetime of the JS runtime once the intro has played, so the
 * replay is once per *cold launch* — not once per visit to index.tsx. Module
 * scope is deliberate: it dies with the process, which is exactly the lifetime
 * we want, and it is readable synchronously so the redirect below can never
 * bounce /intro → / → /intro.
 */
let introPlayedThisLaunch = false;

export function hasIntroPlayedThisLaunch(): boolean {
  return introPlayedThisLaunch;
}

export function markIntroPlayedThisLaunch(): void {
  introPlayedThisLaunch = true;
}

export interface OnboardingFlags {
  introSeen: boolean;
  tourDone: boolean;
  introReplay: boolean;
}

export async function getOnboardingFlags(): Promise<OnboardingFlags> {
  try {
    const pairs = await AsyncStorage.multiGet([INTRO_SEEN_KEY, TOUR_DONE_KEY, INTRO_REPLAY_KEY]);
    const replay = pairs[2]?.[1];
    return {
      introSeen: pairs[0]?.[1] != null,
      tourDone: pairs[1]?.[1] != null,
      introReplay: replay == null ? INTRO_REPLAY_DEFAULT : replay === '1',
    };
  } catch {
    // Storage failure: pretend both are done so we never trap a returning user
    // in onboarding; a fresh install with broken storage has bigger problems.
    // Replay off for the same reason — we could not read the user's choice, so
    // do not force a 70s video on them.
    return { introSeen: true, tourDone: true, introReplay: false };
  }
}

export async function getIntroReplay(): Promise<boolean> {
  try {
    const v = await AsyncStorage.getItem(INTRO_REPLAY_KEY);
    return v == null ? INTRO_REPLAY_DEFAULT : v === '1';
  } catch {
    return INTRO_REPLAY_DEFAULT;
  }
}

export async function setIntroReplay(on: boolean): Promise<void> {
  try {
    await AsyncStorage.setItem(INTRO_REPLAY_KEY, on ? '1' : '0');
  } catch {
    // best-effort — the switch still reflects the change for this session
  }
}

export async function markIntroSeen(): Promise<void> {
  try {
    await AsyncStorage.setItem(INTRO_SEEN_KEY, '1');
  } catch {
    // best-effort — worst case the intro replays next launch
  }
}

export async function markTourDone(): Promise<void> {
  try {
    await AsyncStorage.setItem(TOUR_DONE_KEY, '1');
  } catch {
    // best-effort — worst case the tour re-offers next launch
  }
}
