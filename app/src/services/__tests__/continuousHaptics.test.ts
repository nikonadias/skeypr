import {
  __resetContinuousForTest,
  continuousSupported,
  playContinuous,
  stopContinuous,
} from '@/services/continuousHaptics';
import type { HapticWave } from '@/services/hapticWave';

const CRESC: HapticWave = {
  points: [
    { t: 0, i: 0.06 },
    { t: 0.5, i: 1 },
  ],
  curve: 'smooth',
};

type PlayCurve = (
  times: number[],
  intensities: number[],
  duration: number,
  sharpness: number,
) => Promise<boolean>;

function mockNative(supported: boolean, playResult = true) {
  const playCurve = jest.fn<ReturnType<PlayCurve>, Parameters<PlayCurve>>(
    async () => playResult,
  );
  const stop = jest.fn(async () => undefined);
  __resetContinuousForTest({ isSupported: () => supported, playCurve, stop });
  return { playCurve, stop };
}

afterEach(() => __resetContinuousForTest(undefined));

describe('continuous haptics', () => {
  it('reports unsupported when there is no native module at all', () => {
    // The normal case in tests, and on any build made before the module
    // existed. It must be a quiet false, not a throw at import time.
    __resetContinuousForTest(null);
    expect(continuousSupported()).toBe(false);
  });

  it('reports unsupported on hardware without a haptic engine', () => {
    mockNative(false);
    expect(continuousSupported()).toBe(false);
  });

  it('sends the curve as control points spanning the whole wave', async () => {
    const { playCurve } = mockNative(true);
    await expect(playContinuous(CRESC)).resolves.toBe(true);

    const [times, intensities, duration] = playCurve.mock.calls[0];
    expect(times).toHaveLength(intensities.length);
    expect(times[0]).toBe(0);
    expect(times[times.length - 1]).toBeCloseTo(0.5, 3);
    expect(duration).toBeCloseTo(0.5, 3);
  });

  it('sends a curve that actually rises, so the engine plays a crescendo', async () => {
    const { playCurve } = mockNative(true);
    await playContinuous(CRESC);
    const intensities = playCurve.mock.calls[0][1];
    expect(intensities[0]).toBeLessThan(0.2);
    expect(intensities[intensities.length - 1]).toBeGreaterThan(0.9);
    for (let i = 1; i < intensities.length; i++) {
      expect(intensities[i]).toBeGreaterThanOrEqual(intensities[i - 1] - 1e-6);
    }
  });

  it('keeps every intensity inside 0..1', async () => {
    const { playCurve } = mockNative(true);
    await playContinuous({ points: [{ t: 0, i: 0 }, { t: 0.3, i: 1 }] });
    for (const v of playCurve.mock.calls[0][1]) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it('declines an instant, which is an impact rather than a swell', async () => {
    const { playCurve } = mockNative(true);
    await expect(playContinuous({ points: [{ t: 0, i: 0.8 }] })).resolves.toBe(false);
    expect(playCurve).not.toHaveBeenCalled();
  });

  it('reports failure when the engine declines, so the caller can fall back', async () => {
    mockNative(true, false);
    await expect(playContinuous(CRESC)).resolves.toBe(false);
  });

  it('survives a native call that throws', async () => {
    __resetContinuousForTest({
      isSupported: () => true,
      playCurve: jest.fn(() => {
        throw new Error('engine exploded');
      }) as never,
      stop: jest.fn(async () => undefined),
    });
    await expect(playContinuous(CRESC)).resolves.toBe(false);
  });

  it('stops without complaint when nothing is playing', () => {
    mockNative(true);
    expect(() => stopContinuous()).not.toThrow();
    __resetContinuousForTest(null);
    expect(() => stopContinuous()).not.toThrow();
  });

  it('asks the hardware once and remembers the answer', () => {
    const isSupported = jest.fn(() => true);
    __resetContinuousForTest({ isSupported, playCurve: jest.fn(), stop: jest.fn() } as never);
    continuousSupported();
    continuousSupported();
    continuousSupported();
    expect(isSupported).toHaveBeenCalledTimes(1);
  });
});
