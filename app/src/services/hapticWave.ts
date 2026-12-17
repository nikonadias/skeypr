import * as Haptics from 'expo-haptics';

/**
 * Haptic waves — intensity as a curve over time, instead of a hand-placed list
 * of taps.
 *
 * The Taptic Engine can only fire discrete impacts; there is no continuous
 * amplitude to drive (see the note in src/services/haptics.ts). A "wave" is
 * therefore an authoring idea, not a hardware one: you draw intensity from 0
 * to 1 over some duration, and `sampleWave` renders that curve into the
 * impacts that actually play.
 *
 * Two things move together as intensity rises, and that pairing is the whole
 * trick:
 *
 *   WEIGHT   which impact style fires        soft → light → medium → heavy → rigid
 *   DENSITY  how close together they fire    ~320ms apart → ~60ms apart
 *
 * Weight alone reads as "the same rhythm, harder". Density alone reads as
 * "the same tap, faster". Moving both is what makes a rising curve feel like
 * one accelerating swell rather than a list of taps — the difference between
 * a machine ticking and something building.
 *
 * This is the engine behind every haptic in the app: the swipe roll, the
 * discrete taps, and the launch film's score are all waves now.
 */

const S = Haptics.ImpactFeedbackStyle;

/** A point on the curve: `t` seconds in, at intensity `i` (0..1). */
export interface WavePoint {
  readonly t: number;
  readonly i: number;
}

export interface HapticWave {
  /** Control points, ascending by `t`. At least one. */
  readonly points: readonly WavePoint[];
  /**
   * Curve shape between points.
   *  'linear' straight lines — predictable, good for short gestures.
   *  'smooth' cosine ease between points — no corner at a control point, which
   *           is what you want for anything read as a swell.
   *  'step'   hold each point's value until the next. Use for a deliberate
   *           change of state rather than a ramp.
   */
  readonly curve?: 'linear' | 'smooth' | 'step';
}

/** Tuning for turning a curve into impacts. */
export interface SampleOptions {
  /** Spacing at intensity 0, in seconds. Sparse end of the density range. */
  readonly maxGap?: number;
  /** Spacing at intensity 1, in seconds. Never set below ~0.05. */
  readonly minGap?: number;
  /** Below this intensity nothing fires at all — the curve's silence. */
  readonly floor?: number;
  /** Safety stop; a curve should never render more taps than this. */
  readonly maxEvents?: number;
}

/**
 * Below this intensity a wave renders to nothing. Exported because the
 * discrete fast path in haptics.ts has to apply the SAME floor — otherwise
 * flattening a slot silences the sampled path but not the one-shot one, and a
 * slot you took to zero keeps buzzing.
 */
export const DEFAULT_FLOOR = 0.04;

const DEFAULTS: Required<SampleOptions> = {
  maxGap: 0.32,
  minGap: 0.06,
  floor: DEFAULT_FLOOR,
  maxEvents: 512,
};

/**
 * Spacing at a given intensity.
 *
 * Interpolated in RATE, not in gap. Interpolating the gap linearly spends most
 * of the curve's range down in the slow, countable region — with a 125ms..18ms
 * range, half intensity still only reaches 14Hz, and a crescendo only stops
 * feeling like separate taps in its final few percent. Interpolating the rate
 * puts half intensity at 32Hz, which is over the ~30Hz where vibration fuses
 * into one continuous sensation. That is the difference between a swell and a
 * row of taps, and a swell is the whole point of drawing a curve.
 *
 * A slot that wants constant density sets maxGap === minGap and is unaffected
 * either way.
 */
function gapFor(i: number, o: Required<SampleOptions>): number {
  const k = Math.min(1, Math.max(0, i));
  const slow = 1 / o.maxGap;
  const fast = 1 / o.minGap;
  return 1 / (slow + (fast - slow) * k);
}

/**
 * Above this rate, individual impacts stop being felt separately and read as
 * one continuous vibration. Roughly where vibrotactile fusion sets in; used to
 * tell an editor whether a curve will actually swell or just tick.
 */
export const FUSION_HZ = 30;

/** One rendered tap. */
export interface WaveStep {
  /** Seconds from the start of the wave. */
  readonly t: number;
  readonly style: Haptics.ImpactFeedbackStyle;
  /** The curve value that produced it — kept so a UI can draw what it plays. */
  readonly i: number;
}

/** Total length of a wave, in seconds. */
export function waveDuration(wave: HapticWave): number {
  const p = wave.points;
  return p.length ? p[p.length - 1].t : 0;
}

/** Intensity at time `t`, clamped at both ends. */
export function intensityAt(wave: HapticWave, t: number): number {
  const p = wave.points;
  if (!p.length) return 0;
  if (t <= p[0].t) return p[0].i;
  if (t >= p[p.length - 1].t) return p[p.length - 1].i;

  let k = 0;
  while (k < p.length - 2 && p[k + 1].t <= t) k++;
  const a = p[k];
  const b = p[k + 1];
  if (wave.curve === 'step') return a.i;

  const span = b.t - a.t;
  const u = span <= 0 ? 0 : (t - a.t) / span;
  // Cosine ease: zero slope at both control points, so joined segments read as
  // one continuous swell instead of a series of straight ramps.
  const w = wave.curve === 'smooth' ? (1 - Math.cos(Math.PI * u)) / 2 : u;
  return a.i + (b.i - a.i) * w;
}

/** Intensity → impact style. The thresholds are even across the five styles. */
export function styleForIntensity(i: number): Haptics.ImpactFeedbackStyle {
  if (i < 0.2) return S.Soft;
  if (i < 0.4) return S.Light;
  if (i < 0.62) return S.Medium;
  if (i < 0.84) return S.Heavy;
  return S.Rigid;
}

/**
 * Render a curve into the taps that will actually fire.
 *
 * Deterministic and side-effect free, so a UI can draw exactly what the
 * engine will play, and tests can assert on it without a device.
 */
export function sampleWave(wave: HapticWave, opts: SampleOptions = {}): WaveStep[] {
  const o = { ...DEFAULTS, ...opts };
  const end = waveDuration(wave);
  const steps: WaveStep[] = [];
  if (end <= 0 || !wave.points.length) {
    // A single point is a one-shot: fire it if it is above the floor.
    const i = wave.points[0]?.i ?? 0;
    if (i >= o.floor) steps.push({ t: 0, style: styleForIntensity(i), i });
    return steps;
  }

  let t = 0;
  while (t <= end + 1e-9 && steps.length < o.maxEvents) {
    const i = intensityAt(wave, t);
    if (i >= o.floor) {
      steps.push({ t: +t.toFixed(4), style: styleForIntensity(i), i });
      t += gapFor(i, o);
    } else {
      // Below the floor nothing plays; step by the sparse gap so a long quiet
      // stretch costs almost nothing to walk.
      t += o.maxGap;
    }
  }
  return steps;
}

// --- playback -----------------------------------------------------------

/**
 * Plays a rendered wave. `isEnabled` is injected rather than imported so this
 * module stays free of the storage-backed settings cache — src/services/
 * haptics.ts owns that gate and passes it in.
 */
export interface WavePlayer {
  /** Stop anything still scheduled. Safe to call when nothing is playing. */
  cancel: () => void;
  /** Play `wave` now, cancelling whatever was running. */
  play: (wave: HapticWave, opts?: SampleOptions) => void;
  /** Play an already-rendered list — used by the launch film's fixed score. */
  playSteps: (steps: readonly WaveStep[]) => void;
}

export function createWavePlayer(isEnabled: () => boolean): WavePlayer {
  let timers: ReturnType<typeof setTimeout>[] = [];

  const cancel = () => {
    timers.forEach(clearTimeout);
    timers = [];
  };

  const fire = (style: Haptics.ImpactFeedbackStyle) => {
    // Re-checked per tap, so switching haptics off mid-wave silences the rest.
    if (!isEnabled()) return;
    void Haptics.impactAsync(style).catch(() => {
      // No taptic engine, simulator, or the OS declined.
    });
  };

  const playSteps = (steps: readonly WaveStep[]) => {
    if (!isEnabled()) return;
    cancel();
    for (const s of steps) {
      if (s.t <= 0) {
        fire(s.style);
        continue;
      }
      timers.push(setTimeout(() => fire(s.style), Math.round(s.t * 1000)));
    }
  };

  return {
    cancel,
    playSteps,
    play: (wave, opts) => playSteps(sampleWave(wave, opts)),
  };
}
