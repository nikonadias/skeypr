import * as Haptics from 'expo-haptics';

import {
  FUSION_HZ,
  createWavePlayer,
  intensityAt,
  sampleWave,
  styleForIntensity,
  waveDuration,
  type HapticWave,
} from '@/services/hapticWave';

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

const impact = Haptics.impactAsync as jest.Mock;

const RAMP: HapticWave = { points: [{ t: 0, i: 0.1 }, { t: 1, i: 1 }], curve: 'linear' };

beforeEach(() => jest.clearAllMocks());

describe('reading a curve', () => {
  it('interpolates between control points and clamps outside them', () => {
    expect(intensityAt(RAMP, -1)).toBeCloseTo(0.1, 5);
    expect(intensityAt(RAMP, 0)).toBeCloseTo(0.1, 5);
    expect(intensityAt(RAMP, 0.5)).toBeCloseTo(0.55, 5);
    expect(intensityAt(RAMP, 1)).toBeCloseTo(1, 5);
    expect(intensityAt(RAMP, 99)).toBeCloseTo(1, 5);
  });

  it('holds each value to the next point on a step curve', () => {
    const stepped: HapticWave = {
      points: [{ t: 0, i: 0.2 }, { t: 1, i: 0.9 }],
      curve: 'step',
    };
    expect(intensityAt(stepped, 0.99)).toBeCloseTo(0.2, 5);
    expect(intensityAt(stepped, 1)).toBeCloseTo(0.9, 5);
  });

  it('eases in and out on a smooth curve, so joined segments read as one swell', () => {
    const smooth: HapticWave = { ...RAMP, curve: 'smooth' };
    // Same endpoints and midpoint as linear...
    expect(intensityAt(smooth, 0.5)).toBeCloseTo(0.55, 5);
    // ...but flat at the ends rather than cornering into them.
    expect(intensityAt(smooth, 0.05)).toBeLessThan(intensityAt(RAMP, 0.05));
    expect(intensityAt(smooth, 0.95)).toBeGreaterThan(intensityAt(RAMP, 0.95));
  });

  it('walks a multi-segment curve without losing the middle points', () => {
    const w: HapticWave = {
      points: [{ t: 0, i: 0 }, { t: 1, i: 1 }, { t: 2, i: 0 }],
      curve: 'linear',
    };
    expect(intensityAt(w, 0.5)).toBeCloseTo(0.5, 5);
    expect(intensityAt(w, 1)).toBeCloseTo(1, 5);
    expect(intensityAt(w, 1.5)).toBeCloseTo(0.5, 5);
  });

  it('reports duration as the last point', () => {
    expect(waveDuration(RAMP)).toBe(1);
    expect(waveDuration({ points: [] })).toBe(0);
  });
});

describe('intensity → weight', () => {
  it('climbs through all five styles', () => {
    expect(styleForIntensity(0)).toBe('soft');
    expect(styleForIntensity(0.3)).toBe('light');
    expect(styleForIntensity(0.5)).toBe('medium');
    expect(styleForIntensity(0.7)).toBe('heavy');
    expect(styleForIntensity(1)).toBe('rigid');
  });
});

describe('rendering a curve to impacts', () => {
  it('gets heavier AND denser as the curve rises — both, which is the point', () => {
    const steps = sampleWave(RAMP);
    expect(steps.length).toBeGreaterThan(3);

    // Weight climbs.
    expect(steps[0].style).toBe('soft');
    expect(steps[steps.length - 1].style).toBe('rigid');

    // Spacing tightens: the last gap is meaningfully shorter than the first.
    const gaps = steps.slice(1).map((s, k) => s.t - steps[k].t);
    expect(gaps[gaps.length - 1]).toBeLessThan(gaps[0] * 0.7);
  });

  it('honours the density range it is given', () => {
    const steps = sampleWave(RAMP, { maxGap: 0.3, minGap: 0.1 });
    const gaps = steps.slice(1).map((s, k) => s.t - steps[k].t);
    for (const g of gaps) {
      expect(g).toBeGreaterThanOrEqual(0.1 - 1e-9);
      expect(g).toBeLessThanOrEqual(0.3 + 1e-9);
    }
  });

  it('plays nothing where the curve sits under the floor', () => {
    const quiet: HapticWave = {
      points: [{ t: 0, i: 0 }, { t: 1, i: 0 }, { t: 1.01, i: 1 }, { t: 2, i: 1 }],
      curve: 'linear',
    };
    const steps = sampleWave(quiet, { floor: 0.1 });
    expect(steps.every((s) => s.t > 0.9)).toBe(true);
  });

  it('renders a single-point wave as one impact', () => {
    expect(sampleWave({ points: [{ t: 0, i: 0.5 }] })).toEqual([
      { t: 0, style: 'medium', i: 0.5 },
    ]);
  });

  it('renders a single point under the floor as nothing', () => {
    expect(sampleWave({ points: [{ t: 0, i: 0 }] })).toEqual([]);
  });

  it('never runs away, whatever the tuning', () => {
    const long: HapticWave = { points: [{ t: 0, i: 1 }, { t: 10_000, i: 1 }] };
    expect(sampleWave(long, { maxEvents: 40 })).toHaveLength(40);
  });

  it('is deterministic, so the drawing and the playback cannot disagree', () => {
    expect(sampleWave(RAMP)).toEqual(sampleWave(RAMP));
  });
});

describe('playing a wave', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('strikes the first impact now and schedules the rest', () => {
    const p = createWavePlayer(() => true);
    p.play(RAMP);
    expect(impact).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1200);
    expect(impact.mock.calls.length).toBe(sampleWave(RAMP).length);
    p.cancel();
  });

  it('a new wave cancels one still in flight', () => {
    const p = createWavePlayer(() => true);
    p.play(RAMP);
    jest.advanceTimersByTime(100);
    impact.mockClear();
    p.play(RAMP);
    jest.advanceTimersByTime(1200);
    expect(impact.mock.calls.length).toBe(sampleWave(RAMP).length);
    p.cancel();
  });

  it('falls silent the moment the gate closes, mid-wave', () => {
    let on = true;
    const p = createWavePlayer(() => on);
    p.play(RAMP);
    jest.advanceTimersByTime(100);
    const before = impact.mock.calls.length;
    on = false;
    jest.advanceTimersByTime(1200);
    expect(impact).toHaveBeenCalledTimes(before);
    p.cancel();
  });

  it('plays nothing at all when the gate is shut to begin with', () => {
    const p = createWavePlayer(() => false);
    p.play(RAMP);
    jest.advanceTimersByTime(1200);
    expect(impact).not.toHaveBeenCalled();
  });

  it('cancel stops the remainder', () => {
    const p = createWavePlayer(() => true);
    p.play(RAMP);
    jest.advanceTimersByTime(100);
    const before = impact.mock.calls.length;
    p.cancel();
    jest.advanceTimersByTime(1200);
    expect(impact).toHaveBeenCalledTimes(before);
  });

  it('swallows a rejecting engine rather than breaking the interaction', () => {
    impact.mockRejectedValueOnce(new Error('no taptic engine'));
    const p = createWavePlayer(() => true);
    expect(() => p.play(RAMP)).not.toThrow();
    p.cancel();
  });
});

describe('crescendos', () => {
  /**
   * The reason shapes exist. A rising curve has to stop reading as separate
   * taps and start reading as one swelling vibration, which only happens once
   * the impacts cross the fusion rate — and gap-linear interpolation did not
   * get there until the curve was almost at full intensity.
   */
  const CRESC: HapticWave = {
    points: [
      { t: 0, i: 0.06 },
      { t: 0.5, i: 1 },
    ],
    curve: 'smooth',
  };
  const SHAPE = { maxGap: 0.125, minGap: 0.018, floor: 0.03 };
  const rates = (steps: { t: number }[]) =>
    steps.slice(1).map((s, k) => 1 / (s.t - steps[k].t));

  it('crosses the fusion rate by halfway up, not at the very top', () => {
    const steps = sampleWave(CRESC, SHAPE);
    const half = steps.find((s) => s.i >= 0.5)!;
    const k = steps.indexOf(half);
    expect(1 / (steps[k + 1].t - steps[k].t)).toBeGreaterThan(FUSION_HZ);
  });

  it('starts below fusion, so the swell has somewhere to come from', () => {
    const r = rates(sampleWave(CRESC, SHAPE));
    expect(r[0]).toBeLessThan(FUSION_HZ);
    expect(r[r.length - 1]).toBeGreaterThan(FUSION_HZ);
  });

  it('rises monotonically in rate across a monotonic curve', () => {
    const r = rates(sampleWave(CRESC, SHAPE));
    for (let i = 1; i < r.length; i++) expect(r[i]).toBeGreaterThan(r[i - 1] - 1e-9);
  });

  it('falls away again on a decrescendo', () => {
    const down: HapticWave = {
      points: [
        { t: 0, i: 1 },
        { t: 0.5, i: 0.06 },
      ],
      curve: 'smooth',
    };
    const r = rates(sampleWave(down, SHAPE));
    expect(r[0]).toBeGreaterThan(FUSION_HZ);
    expect(r[r.length - 1]).toBeLessThan(FUSION_HZ);
  });

  it('would not have fused at all under the old spacing', () => {
    // The regression this fixes: 45ms floor tops out at 22Hz, under fusion at
    // every intensity, so every shape felt like a row of taps.
    const old = sampleWave(CRESC, { maxGap: 0.16, minGap: 0.045, floor: 0.04 });
    expect(Math.max(...rates(old))).toBeLessThan(FUSION_HZ);
  });

  it('leaves a constant-density slot exactly as it was', () => {
    // maxGap === minGap: the swipe roll and friends must not shift.
    const flat: HapticWave = { points: [{ t: 0, i: 0.1 }, { t: 0.116, i: 1 }] };
    const steps = sampleWave(flat, { maxGap: 0.029, minGap: 0.029, floor: 0.04 });
    expect(steps.map((s) => Math.round(s.t * 1000))).toEqual([0, 29, 58, 87, 116]);
  });
});
