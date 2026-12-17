/**
 * Pure math for the recording sound-wave animation (port of the TestFlight
 * `animate-wave` CSS: 8 thin green bars, height 10→40px, opacity 0.3→1,
 * 1s ease-in-out infinite alternate, staggered 0.1s per bar), modulated by the
 * recorder's live metering level so the bars actually respond to the voice.
 *
 * Every function here is worklet-safe (no imports, no closures over JS state)
 * so react-native-reanimated can run them on the UI thread.
 */

/** TestFlight parity constants (from skeypr-main/src/index.css @keyframes wave). */
export const WAVE_MIN_HEIGHT = 10;
export const WAVE_MAX_HEIGHT = 40;
export const WAVE_MIN_OPACITY = 0.3;
export const WAVE_BAR_COUNT = 8;
/** Per-bar animation delay, seconds (CSS `animationDelay: i * 0.1s`). */
export const WAVE_STAGGER_S = 0.1;
/** One up-or-down sweep, seconds (CSS `animation: wave 1s … alternate`). */
const WAVE_HALF_PERIOD_S = 1;

/**
 * Normalise an expo-audio metering value (dBFS, typically -160…0; undefined when
 * metering is unavailable) into 0…1. -50 dB and below reads as silence.
 */
export function normalizeMetering(db: number | undefined | null): number {
  'worklet';
  if (db == null || !isFinite(db)) return 0;
  const floor = -50;
  const v = (db - floor) / -floor; // -50 → 0, 0 → 1
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Triangle wave with period 2: 0→1 over [0,1], 1→0 over [1,2]. Mirrors CSS `alternate`. */
export function triangleWave(t: number): number {
  'worklet';
  const m = ((t % 2) + 2) % 2;
  return m < 1 ? m : 2 - m;
}

/** Smoothstep — a close, cheap stand-in for CSS ease-in-out. */
export function easeInOut(p: number): number {
  'worklet';
  const c = p < 0 ? 0 : p > 1 ? 1 : p;
  return c * c * (3 - 2 * c);
}

/**
 * Phase (0…1, eased) of bar `index` at `clockSeconds` since the animation started.
 * Reproduces the staggered alternate keyframe timing of the TestFlight waveform.
 */
export function barPhase(clockSeconds: number, index: number): number {
  'worklet';
  return easeInOut(triangleWave((clockSeconds - index * WAVE_STAGGER_S) / WAVE_HALF_PERIOD_S));
}

/**
 * Bar height in px. `level` (0…1, from metering) scales how far bars can rise —
 * quiet input keeps a subtle idle ripple, speech pushes toward full height.
 */
export function barHeight(phase: number, level: number): number {
  'worklet';
  const l = level < 0 ? 0 : level > 1 ? 1 : level;
  const reach = 0.25 + 0.75 * l;
  return WAVE_MIN_HEIGHT + (WAVE_MAX_HEIGHT - WAVE_MIN_HEIGHT) * phase * reach;
}

/** Bar opacity, matching the CSS 0.3→1 sweep. */
export function barOpacity(phase: number): number {
  'worklet';
  return WAVE_MIN_OPACITY + (1 - WAVE_MIN_OPACITY) * phase;
}
