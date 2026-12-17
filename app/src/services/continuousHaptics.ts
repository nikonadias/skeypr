import { intensityAt, waveDuration, type HapticWave } from '@/services/hapticWave';

/**
 * Continuous haptics, where the hardware has them.
 *
 * A drawn curve is meant to be one swelling vibration. The discrete path in
 * hapticWave.ts approximates that by firing impacts up to ~55Hz, which is
 * genuinely close — but it is still a texture made of hits, with silence in
 * between. Core Haptics can hold a single event and drive its intensity from a
 * parameter curve, which is the thing itself.
 *
 * This module is the seam. It asks the native module (modules/skeypr-haptics)
 * for the real thing, and reports whether it got it, so callers can fall back
 * to the discrete sampler rather than play nothing. Everything degrades: no
 * module, no engine, an iPad, a simulator, a thrown error — all end up on the
 * discrete path, which is what the app did before this existed.
 */

interface NativeModule {
  isSupported(): boolean;
  playCurve(
    times: number[],
    intensities: number[],
    duration: number,
    sharpness: number,
  ): Promise<boolean>;
  stop(): Promise<void>;
}

/**
 * Resolved once, lazily. A missing native module is the normal case in tests
 * and on any build made before the module existed, so it must not throw at
 * import time.
 */
let native: NativeModule | null | undefined;

function getNative(): NativeModule | null {
  if (native !== undefined) return native;
  try {
    // Required rather than imported so a build without the native module
    // fails here, once, instead of at module load.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('../../modules/skeypr-haptics').default as NativeModule;
    native = mod && typeof mod.isSupported === 'function' ? mod : null;
  } catch {
    native = null;
  }
  return native;
}

let supported: boolean | null = null;

/** True when this device can play a real continuous vibration. */
export function continuousSupported(): boolean {
  if (supported !== null) return supported;
  try {
    supported = getNative()?.isSupported() ?? false;
  } catch {
    supported = false;
  }
  return supported;
}

/**
 * Number of control points sent to the engine.
 *
 * Core Haptics interpolates linearly between control points, so a curve only
 * needs enough of them to keep its shape — 'smooth' easing is the reason this
 * is not just the wave's own points. 24 across the event is well inside the
 * engine's limits and visually indistinguishable from the drawn curve.
 */
const CURVE_POINTS = 24;

/**
 * Play `wave` as one continuous vibration.
 *
 * Returns false when it could not — no hardware, no module, a rejected
 * pattern — and the caller should then play the discrete rendering instead.
 */
export async function playContinuous(wave: HapticWave, sharpness = 0.5): Promise<boolean> {
  const mod = getNative();
  if (!mod || !continuousSupported()) return false;

  const duration = waveDuration(wave);
  // A single point is an instant, not a swell; the discrete path plays that
  // better than a zero-length continuous event, which the engine rejects.
  if (duration <= 0.02) return false;

  const times: number[] = [];
  const intensities: number[] = [];
  for (let k = 0; k <= CURVE_POINTS; k++) {
    const t = (k / CURVE_POINTS) * duration;
    times.push(+t.toFixed(4));
    intensities.push(+intensityAt(wave, t).toFixed(4));
  }

  try {
    return await mod.playCurve(times, intensities, duration, sharpness);
  } catch {
    return false;
  }
}

/** Stop a continuous vibration still playing. Safe when nothing is. */
export function stopContinuous(): void {
  try {
    void getNative()?.stop()?.catch?.(() => {});
  } catch {
    // Nothing playing, or no module. Either way there is nothing to stop.
  }
}

/** Test seam — clears the cached module and capability. */
export function __resetContinuousForTest(mock?: NativeModule | null): void {
  native = mock === undefined ? undefined : mock;
  supported = null;
}
