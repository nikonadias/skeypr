/**
 * GENERATED FILE — do not hand-edit.
 *
 * Cut by `node scripts/gen-intro-haptics.mjs`, then hand-tuned in the desktop
 * editor (`npm run haptics`), which last wrote this file. Re-running the
 * generator DISCARDS that tuning — open the editor instead to adjust it.
 *
 * The haptic score for the launch film: 111 taps across
 * 70.45s, 9 of them drawn shapes.
 *
 * A plain tap is one impact at weight `w`. A tap that carries a `shape` is a
 * little burst instead: the curve is intensity over time, relative to that
 * tap's own start, rendered by the same engine as every other haptic in the
 * app (src/services/hapticWave.ts). Draw them with `npm run haptics`.
 */

/** A point on a drawn shape: `t` seconds from the tap, at intensity `i` (0..1). */
export interface HapticShapePoint {
  readonly t: number;
  readonly i: number;
}

/** One tap: `t` seconds into the video. */
export interface IntroHapticEvent {
  readonly t: number;
  /** Weight of the plain single impact. Ignored when `shape` is present. */
  readonly w: 'soft' | 'light' | 'medium' | 'heavy' | 'rigid' | 'success';
  /** A drawn burst, replacing the single impact. */
  readonly shape?: {
    readonly points: readonly HapticShapePoint[];
    readonly curve?: 'linear' | 'smooth' | 'step';
  };
}

/** Ascending by `t`. */
export const INTRO_HAPTIC_TRACK: readonly IntroHapticEvent[] = [
  { "t": 0.033, "w": "success" },
  { "t": 1.024, "w": "heavy" },
  { "t": 2.024, "w": "heavy" },
  { "t": 3.032, "w": "heavy" },
  { "t": 4.018, "w": "heavy" },
  { "t": 5.033, "w": "heavy" },
  { "t": 5.533, "w": "soft" },
  { "t": 6.000, "w": "heavy" },
  { "t": 7.020, "w": "light", "shape": { "points": [{ "t": 0.000, "i": 0.150 }, { "t": 0.069, "i": 0.289 }, { "t": 0.246, "i": 0.499 }, { "t": 0.369, "i": 0.540 }, { "t": 0.404, "i": 0.544 }, { "t": 0.460, "i": 0.506 }, { "t": 0.791, "i": 0.469 }], "curve": "linear" } },
  { "t": 7.789, "w": "success" },
  { "t": 8.089, "w": "light", "shape": { "points": [{ "t": 0.000, "i": 0.391 }, { "t": 0.229, "i": 0.753 }, { "t": 0.589, "i": 0.275 }, { "t": 0.691, "i": 0.265 }, { "t": 0.802, "i": 0.284 }, { "t": 0.834, "i": 0.573 }, { "t": 0.943, "i": 0.279 }], "curve": "linear" } },
  { "t": 9.033, "w": "medium" },
  { "t": 9.167, "w": "light" },
  { "t": 9.367, "w": "light" },
  { "t": 9.533, "w": "light" },
  { "t": 9.633, "w": "light" },
  { "t": 9.767, "w": "light" },
  { "t": 9.839, "w": "light" },
  { "t": 10.000, "w": "medium", "shape": { "points": [{ "t": 0.000, "i": 0.250 }, { "t": 0.059, "i": 0.599 }, { "t": 0.114, "i": 0.362 }, { "t": 0.160, "i": 0.577 }, { "t": 0.194, "i": 0.745 }, { "t": 0.236, "i": 0.736 }, { "t": 0.257, "i": 0.547 }, { "t": 0.278, "i": 0.394 }, { "t": 0.308, "i": 0.419 }, { "t": 0.380, "i": 0.848 }, { "t": 0.474, "i": 0.594 }, { "t": 0.573, "i": 0.432 }, { "t": 0.713, "i": 0.906 }, { "t": 0.858, "i": 0.512 }, { "t": 1.028, "i": 0.388 }], "curve": "linear" } },
  { "t": 11.000, "w": "light" },
  { "t": 11.056, "w": "soft", "shape": { "points": [{ "t": 0.000, "i": 0.075 }, { "t": 0.180, "i": 0.150 }, { "t": 0.236, "i": 0.138 }, { "t": 0.268, "i": 0.167 }, { "t": 0.317, "i": 0.213 }, { "t": 0.374, "i": 0.215 }, { "t": 0.443, "i": 0.210 }, { "t": 0.525, "i": 0.212 }, { "t": 0.623, "i": 0.220 }, { "t": 0.738, "i": 0.212 }, { "t": 0.874, "i": 0.219 }, { "t": 1.033, "i": 0.219 }], "curve": "linear" } },
  { "t": 12.033, "w": "light" },
  { "t": 13.033, "w": "light" },
  { "t": 15.900, "w": "medium" },
  { "t": 16.500, "w": "heavy" },
  { "t": 17.000, "w": "heavy" },
  { "t": 17.500, "w": "heavy" },
  { "t": 18.000, "w": "medium" },
  { "t": 19.000, "w": "medium" },
  { "t": 20.000, "w": "heavy" },
  { "t": 21.000, "w": "medium" },
  { "t": 21.500, "w": "heavy" },
  { "t": 21.767, "w": "rigid" },
  { "t": 21.967, "w": "rigid" },
  { "t": 22.500, "w": "medium" },
  { "t": 23.000, "w": "medium" },
  { "t": 23.500, "w": "medium" },
  { "t": 24.000, "w": "rigid" },
  { "t": 24.500, "w": "medium" },
  { "t": 25.000, "w": "heavy" },
  { "t": 25.767, "w": "rigid" },
  { "t": 25.815, "w": "medium" },
  { "t": 25.882, "w": "medium" },
  { "t": 25.949, "w": "medium" },
  { "t": 26.015, "w": "medium" },
  { "t": 26.082, "w": "medium" },
  { "t": 26.149, "w": "medium" },
  { "t": 26.215, "w": "medium" },
  { "t": 26.282, "w": "medium" },
  { "t": 26.349, "w": "medium" },
  { "t": 26.415, "w": "medium" },
  { "t": 26.500, "w": "medium" },
  { "t": 26.515, "w": "soft", "shape": { "points": [{ "t": 0.000, "i": 0.075 }, { "t": 0.180, "i": 0.150 }, { "t": 0.228, "i": 0.166 }, { "t": 0.274, "i": 0.121 }, { "t": 0.312, "i": 0.121 }, { "t": 0.356, "i": 0.121 }, { "t": 0.406, "i": 0.151 }, { "t": 0.463, "i": 0.151 }], "curve": "linear" } },
  { "t": 27.000, "w": "heavy" },
  { "t": 27.516, "w": "light", "shape": { "points": [{ "t": 0.000, "i": 0.409 }, { "t": 0.223, "i": 0.481 }, { "t": 0.259, "i": 0.537 }, { "t": 0.302, "i": 0.516 }, { "t": 0.368, "i": 0.499 }, { "t": 0.451, "i": 0.480 }, { "t": 0.556, "i": 0.475 }], "curve": "linear" } },
  { "t": 28.018, "w": "medium", "shape": { "points": [{ "t": 0.000, "i": 0.342 }, { "t": 0.178, "i": 0.362 }, { "t": 0.337, "i": 0.342 }, { "t": 0.397, "i": 0.372 }, { "t": 0.446, "i": 0.387 }, { "t": 0.451, "i": 0.375 }], "curve": "linear" } },
  { "t": 28.518, "w": "soft", "shape": { "points": [{ "t": 0.000, "i": 0.138 }, { "t": 0.199, "i": 0.217 }, { "t": 0.275, "i": 0.254 }, { "t": 0.322, "i": 0.282 }, { "t": 0.384, "i": 0.293 }, { "t": 0.458, "i": 0.285 }, { "t": 0.552, "i": 0.290 }], "curve": "linear" } },
  { "t": 29.033, "w": "medium" },
  { "t": 29.052, "w": "medium", "shape": { "points": [{ "t": 0.000, "i": 0.774 }, { "t": 0.048, "i": 0.426 }, { "t": 0.140, "i": 0.360 }, { "t": 0.190, "i": 0.321 }, { "t": 0.256, "i": 0.314 }, { "t": 0.470, "i": 0.293 }, { "t": 0.554, "i": 0.291 }, { "t": 0.656, "i": 0.288 }, { "t": 0.781, "i": 0.290 }, { "t": 0.930, "i": 0.297 }, { "t": 1.125, "i": 0.316 }, { "t": 1.373, "i": 0.318 }, { "t": 1.446, "i": 0.292 }], "curve": "linear" } },
  { "t": 30.500, "w": "medium" },
  { "t": 31.000, "w": "medium" },
  { "t": 32.000, "w": "rigid" },
  { "t": 32.533, "w": "medium" },
  { "t": 33.500, "w": "medium" },
  { "t": 34.500, "w": "medium" },
  { "t": 35.007, "w": "rigid" },
  { "t": 35.188, "w": "medium" },
  { "t": 36.019, "w": "rigid" },
  { "t": 36.198, "w": "medium" },
  { "t": 37.008, "w": "rigid" },
  { "t": 37.227, "w": "medium" },
  { "t": 38.010, "w": "rigid" },
  { "t": 38.192, "w": "medium" },
  { "t": 39.000, "w": "rigid" },
  { "t": 39.181, "w": "medium" },
  { "t": 40.017, "w": "rigid" },
  { "t": 40.144, "w": "medium" },
  { "t": 41.024, "w": "rigid" },
  { "t": 41.200, "w": "medium" },
  { "t": 41.989, "w": "rigid" },
  { "t": 42.124, "w": "medium" },
  { "t": 43.026, "w": "rigid" },
  { "t": 43.185, "w": "medium" },
  { "t": 44.017, "w": "rigid" },
  { "t": 44.167, "w": "medium" },
  { "t": 45.001, "w": "rigid" },
  { "t": 45.194, "w": "medium" },
  { "t": 45.784, "w": "medium" },
  { "t": 46.002, "w": "medium" },
  { "t": 46.246, "w": "medium" },
  { "t": 46.499, "w": "medium" },
  { "t": 46.749, "w": "medium" },
  { "t": 46.999, "w": "medium" },
  { "t": 47.284, "w": "medium" },
  { "t": 47.504, "w": "medium" },
  { "t": 47.784, "w": "medium" },
  { "t": 56.036, "w": "light" },
  { "t": 56.776, "w": "medium" },
  { "t": 57.517, "w": "medium" },
  { "t": 58.283, "w": "medium" },
  { "t": 59.024, "w": "medium" },
  { "t": 59.517, "w": "medium" },
  { "t": 60.017, "w": "medium" },
  { "t": 61.447, "w": "medium" },
  { "t": 62.017, "w": "medium" },
  { "t": 64.017, "w": "medium" },
  { "t": 65.014, "w": "medium" },
  { "t": 66.014, "w": "medium" },
  { "t": 67.080, "w": "medium" },
  { "t": 68.147, "w": "medium" },
  { "t": 69.280, "w": "medium" }
];

/** Length of the film the track was cut against, in seconds. */
export const INTRO_HAPTIC_DURATION = 70.447;
