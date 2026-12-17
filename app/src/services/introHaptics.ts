import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';

import { INTRO_HAPTIC_TRACK, type IntroHapticEvent } from '@/lib/introHapticTrack';
import {
  continuousSupported,
  playContinuous,
  stopContinuous,
} from '@/services/continuousHaptics';
import { hapticsEnabled } from '@/services/haptics';
import { sampleWave, type SampleOptions } from '@/services/hapticWave';

/**
 * Plays the launch film's haptic score in sync with the video.
 *
 * The score itself is data — src/lib/introHapticTrack.ts, generated from the
 * clip's own cuts and loudness envelope by scripts/gen-intro-haptics.mjs and
 * hand-tuned in the desktop editor (`npm run haptics`), which writes that same
 * file. This file is only the transport: it decides *when* each event is due.
 *
 * Why poll instead of listening to `timeUpdate`: the track has events 90ms
 * apart in the heptagon burst, and `timeUpdateEventInterval` is a coarse knob
 * that also drives other listeners. `player.currentTime` is a synchronous read
 * (expo-video SDK 56), so a 50ms interval reading it directly is both cheaper
 * and finer-grained than raising the event rate for everyone.
 *
 * Syncing to the *video clock* rather than to wall time is what makes this
 * hold together: if playback starts late, stalls to buffer, or the user
 * scrubs, the taps follow the picture instead of drifting off it. Pausing the
 * video freezes currentTime, so the score pauses with no extra bookkeeping.
 */

const S = Haptics.ImpactFeedbackStyle;

// --- the editable score ---------------------------------------------------

export const INTRO_TRACK_STORAGE_KEY = 'skeypr_intro_haptic_track';

/** Weights the editor can assign, in order. */
export const INTRO_WEIGHTS: readonly IntroHapticEvent['w'][] = [
  'soft',
  'light',
  'medium',
  'heavy',
  'rigid',
  'success',
];

/**
 * The score in force — the one the build shipped with, and now the only one.
 *
 * There used to be a second. The on-device editor could not write source, so
 * it kept its edit in storage and that edit took precedence. That editor is
 * gone (it shipped hidden behind a seven-tap unlock up to 1.0.0(6)), which
 * turned a saved edit into a ghost: the phone kept playing a score from
 * whenever it was saved, nothing in the app could clear it, and a new score
 * shipped in a build was installed and simply never felt. One score now, and
 * it is the file `npm run haptics` writes.
 */
export function getIntroTrack(): readonly IntroHapticEvent[] {
  return INTRO_HAPTIC_TRACK;
}

/**
 * Clear a score left behind by the on-device editor. Called once at startup.
 *
 * A call rather than a deletion, because the key outlives the feature: it is
 * sitting on every phone that ever saved an edit, and the app is the only
 * thing that can reach it. Harmless and near-free on a phone that has none.
 */
export async function clearSavedIntroTrack(): Promise<void> {
  try {
    await AsyncStorage.removeItem(INTRO_TRACK_STORAGE_KEY);
  } catch {
    // Unreachable storage: the build's score plays regardless now.
  }
}

/** Track weights → the OS feedback that plays them. */
const IMPACT_STYLE: Record<Exclude<IntroHapticEvent['w'], 'success'>, Haptics.ImpactFeedbackStyle> = {
  soft: S.Soft,
  light: S.Light,
  medium: S.Medium,
  heavy: S.Heavy,
  rigid: S.Rigid,
};

/**
 * TEMPORARY diagnostic (silent-opening investigation, 2026-09-17).
 *
 * Writes what the scheduler saw and did to storage, so it can be read off the
 * phone. Remove this block, `note`, `flush` and every call to them once the
 * cause is known.
 */
const TRACE = true;
export const INTRO_TRACE_KEY = 'skeypr_intro_trace';
const traceLines: string[] = [];
function note(line: string): void {
  if (!TRACE || traceLines.length >= 800) return;
  traceLines.push(`${Date.now() % 1000000} ${line}`);
}
function flush(): void {
  if (!TRACE) return;
  void AsyncStorage.setItem(INTRO_TRACE_KEY, JSON.stringify(traceLines)).catch(() => {});
}

/** How often we ask the player where it is. */
const TICK_MS = 50;

/**
 * An event more than this far past due is dropped, not played late.
 *
 * This was 220ms, which quietly ate the opening of the film. A cold launch
 * hydrates some thirty stored keys on the same JS thread this poll runs on, so
 * the first polls of a launch land hundreds of milliseconds late through no
 * fault of the player — and every tap they had crossed was discarded as stale.
 * The film began in silence and nothing said why.
 *
 * 600ms is past the point where a tap reads as ON its cut, but a tap slightly
 * behind the cut is still the score being played; silence is not.
 */
const LATE_TOLERANCE = 0.6;

/**
 * How far the film's clock may run between two polls and still be playback.
 *
 * This is the distinction the tolerance above could not make on its own: a
 * poll that arrives late and a film that has jumped look identical from one
 * reading of the clock. They are not. Ordinary playback, however badly we are
 * blocked, advances the clock about as far as the wall does; a scrub forward,
 * a resumed background, or a stalled buffer moves it in one leap. A leap means
 * the picture is somewhere else entirely, so the taps behind it belong to
 * shots that have already gone: re-point and play none of them.
 */
const PLAYBACK_ADVANCE_MAX = 1.2;

/**
 * At most this many taps fire from a single poll.
 *
 * If a poll crosses more than a couple, we were blocked long enough that the
 * film moved on without us. Firing them all lands them in one buzz, which is
 * the machine-gun the old tolerance existed to prevent — so play the most
 * recent and let the older ones go.
 */
const MAX_BURST = 2;

/**
 * The window after a jump. Tight, because after a seek only the tap belonging
 * to the frame landed on is still true — anything further back was scored
 * against a shot that is no longer on screen.
 */
const SEEK_TOLERANCE = 0.1;

/** A jump backwards this large means a seek or a restart, not clock jitter. */
const REWIND_EPSILON = 0.05;

/**
 * How a drawn shape is rendered into impacts.
 *
 * A shape exists to give a tap a CRESCENDO or a decay — a vibration that
 * swells and falls — not a countable burst. That needs the dense end to cross
 * the ~30Hz where impacts fuse into one continuous sensation, so it packs to
 * 18ms (about 55Hz) at full intensity and opens out to 125ms (8Hz) at the
 * bottom, where separate pulses are what you want anyway.
 *
 * The old 45ms floor topped out at 22Hz, under fusion at every intensity,
 * which is why every shape felt like a row of taps however it was drawn.
 */
const SHAPE_SAMPLE: SampleOptions = { maxGap: 0.125, minGap: 0.018, floor: 0.03 };

/**
 * Kick off a continuous vibration for `shape`.
 *
 * playContinuous is async because the native call is, but the decision of
 * WHETHER it will run is synchronous (it is just a hardware capability check),
 * so the caller can commit to the continuous path without awaiting and without
 * risking silence. If the async call later reports failure the tap is simply
 * missed — one tap, rather than a doubled one from racing both paths.
 */
function continuousNow(shape: NonNullable<IntroHapticEvent['shape']>): boolean {
  if (!continuousSupported()) return false;
  void playContinuous(shape);
  return true;
}

function fire(style: Haptics.ImpactFeedbackStyle): void {
  note(`fire ${style}`);
  void Haptics.impactAsync(style).then(
    () => note(`ok ${style}`),
    (err) => {
      // Simulator, no taptic engine, or the OS declined. Never break the film.
      note(`ERR ${style} ${String(err).slice(0, 60)}`);
    },
  );
}

/**
 * Play one event. `schedule` defers a sub-impact of a drawn shape; the runner
 * owns those timers so stopping the film cancels a burst mid-flight.
 */
function play(
  e: IntroHapticEvent,
  schedule: (style: Haptics.ImpactFeedbackStyle, ms: number) => void,
): void {
  // Re-checked per event, so turning haptics off mid-film silences the rest.
  if (!hapticsEnabled()) return;

  if (e.shape) {
    // A shaped tap is a swell, not an impact. Ask Core Haptics for one real
    // continuous vibration following the curve; only if that is unavailable
    // — no engine, a simulator, an older phone — fall back to approximating
    // it with fast discrete impacts.
    const shape = e.shape;
    let handled = false;
    try {
      handled = continuousNow(shape);
    } catch {
      handled = false;
    }
    if (handled) return;

    for (const step of sampleWave(shape, SHAPE_SAMPLE)) {
      if (step.t <= 0) fire(step.style);
      else schedule(step.style, step.t * 1000);
    }
    return;
  }

  if (e.w === 'success') {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    return;
  }
  fire(IMPACT_STYLE[e.w]);
}

/** First index in the track at or after `t`. */
function seekCursor(track: readonly IntroHapticEvent[], t: number): number {
  let lo = 0;
  let hi = track.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (track[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export interface IntroHapticsHandle {
  /** Stop the score and release the interval. Safe to call twice. */
  stop: () => void;
}

/**
 * Start playing `track` against a video clock.
 *
 * `getTime` returns the playhead in seconds, or null when there is no player
 * to ask — reading a released player throws, so callers hand us a getter they
 * can make safe rather than the player itself.
 */
export function startIntroHaptics(
  getTime: () => number | null,
  track: readonly IntroHapticEvent[] = getIntroTrack(),
): IntroHapticsHandle {
  let cursor = 0;
  let last = -1;
  let ticks = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  // Sub-impacts of shaped taps still in flight.
  let shapeTimers: ReturnType<typeof setTimeout>[] = [];

  const schedule = (style: Haptics.ImpactFeedbackStyle, ms: number) => {
    shapeTimers.push(
      setTimeout(() => {
        // Re-checked on landing: switching haptics off mid-burst silences it.
        if (hapticsEnabled()) fire(style);
      }, Math.round(ms)),
    );
  };

  const tick = () => {
    let t: number | null;
    try {
      t = getTime();
    } catch {
      return;
    }
    if (t == null || !Number.isFinite(t)) return;

    // A jump — backwards (restart, scrub back) or forward in one leap (scrub,
    // a resumed background, a buffer that skipped) — re-points the cursor
    // instead of replaying everything between here and there. What is behind
    // the new position belongs to shots that have already gone; what sits ON
    // it is the tap for the shot just landed on, so the window narrows rather
    // than closing.
    const prev = last;
    const jumped =
      t < last - REWIND_EPSILON || (last >= 0 && t - last > PLAYBACK_ADVANCE_MAX);
    if (jumped) cursor = seekCursor(track, t);
    last = t;

    const tolerance = jumped ? SEEK_TOLERANCE : LATE_TOLERANCE;
    const due: IntroHapticEvent[] = [];
    while (cursor < track.length && track[cursor].t <= t) {
      const e = track[cursor];
      cursor++;
      if (t - e.t <= tolerance) due.push(e);
      else note(`skip ${e.t} late=${(t - e.t).toFixed(3)}`);
    }
    if (jumped) note(`JUMP to ${t.toFixed(3)} from ${prev.toFixed(3)}`);
    ticks++;
    if (ticks % 20 === 0) note(`tick ${t.toFixed(3)} cursor=${cursor} on=${hapticsEnabled()}`);
    if (ticks % 100 === 0) flush();
    for (const e of due.slice(-MAX_BURST)) {
      note(`play ${e.t} ${e.shape ? 'shaped' : e.w} at ${t.toFixed(3)}`);
      play(e, schedule);
    }
  };

  note(`start track=${track.length} on=${hapticsEnabled()}`);
  timer = setInterval(tick, TICK_MS);
  // Fire the first pass now so an event at t≈0 is not a tick late.
  tick();

  return {
    stop: () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      shapeTimers.forEach(clearTimeout);
      shapeTimers = [];
      stopContinuous();
      note('stop');
      flush();
    },
  };
}
