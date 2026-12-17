import {
  barHeight,
  barOpacity,
  barPhase,
  easeInOut,
  normalizeMetering,
  triangleWave,
  WAVE_MAX_HEIGHT,
  WAVE_MIN_HEIGHT,
  WAVE_MIN_OPACITY,
  WAVE_STAGGER_S,
} from '../soundWaveMath';

describe('normalizeMetering', () => {
  it('maps silence floor (-50 dB and below) to 0', () => {
    expect(normalizeMetering(-50)).toBe(0);
    expect(normalizeMetering(-160)).toBe(0);
  });
  it('maps full scale (0 dB) to 1', () => {
    expect(normalizeMetering(0)).toBe(1);
  });
  it('is linear in between', () => {
    expect(normalizeMetering(-25)).toBeCloseTo(0.5);
  });
  it('clamps values above 0 dB', () => {
    expect(normalizeMetering(6)).toBe(1);
  });
  it('treats missing/invalid metering as silence', () => {
    expect(normalizeMetering(undefined)).toBe(0);
    expect(normalizeMetering(null)).toBe(0);
    expect(normalizeMetering(NaN)).toBe(0);
    expect(normalizeMetering(-Infinity)).toBe(0);
  });
});

describe('triangleWave', () => {
  it('rises 0→1 over the first half and falls back over the second', () => {
    expect(triangleWave(0)).toBe(0);
    expect(triangleWave(0.5)).toBe(0.5);
    expect(triangleWave(1)).toBe(1);
    expect(triangleWave(1.5)).toBe(0.5);
    expect(triangleWave(2)).toBe(0);
  });
  it('wraps for any clock value, including negatives (stagger offsets)', () => {
    expect(triangleWave(4.5)).toBeCloseTo(0.5);
    expect(triangleWave(-0.5)).toBeCloseTo(triangleWave(1.5));
  });
});

describe('easeInOut', () => {
  it('pins the endpoints and midpoint', () => {
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(0.5)).toBeCloseTo(0.5);
    expect(easeInOut(1)).toBe(1);
  });
  it('eases (slower than linear near the ends)', () => {
    expect(easeInOut(0.1)).toBeLessThan(0.1);
    expect(easeInOut(0.9)).toBeGreaterThan(0.9);
  });
  it('clamps out-of-range input', () => {
    expect(easeInOut(-1)).toBe(0);
    expect(easeInOut(2)).toBe(1);
  });
});

describe('barPhase', () => {
  it('staggers bars by 0.1s like the TestFlight CSS animation-delay', () => {
    // Bar 3 at t is exactly bar 0 at t - 3*stagger.
    expect(barPhase(0.7, 3)).toBeCloseTo(barPhase(0.7 - 3 * WAVE_STAGGER_S, 0));
  });
  it('peaks a full second after its own start', () => {
    expect(barPhase(1, 0)).toBe(1);
    expect(barPhase(1 + 2 * WAVE_STAGGER_S, 2)).toBe(1);
  });
});

describe('barHeight / barOpacity', () => {
  it('spans the TestFlight 10→40px range at full level', () => {
    expect(barHeight(0, 1)).toBe(WAVE_MIN_HEIGHT);
    expect(barHeight(1, 1)).toBe(WAVE_MAX_HEIGHT);
  });
  it('keeps a subtle idle ripple when silent', () => {
    const idlePeak = barHeight(1, 0);
    expect(idlePeak).toBeGreaterThan(WAVE_MIN_HEIGHT);
    expect(idlePeak).toBeLessThan(WAVE_MIN_HEIGHT + (WAVE_MAX_HEIGHT - WAVE_MIN_HEIGHT) * 0.5);
  });
  it('grows monotonically with the mic level', () => {
    expect(barHeight(1, 0.2)).toBeLessThan(barHeight(1, 0.8));
  });
  it('clamps level outside 0…1', () => {
    expect(barHeight(1, 2)).toBe(barHeight(1, 1));
    expect(barHeight(1, -1)).toBe(barHeight(1, 0));
  });
  it('sweeps opacity 0.3→1 like the CSS keyframes', () => {
    expect(barOpacity(0)).toBeCloseTo(WAVE_MIN_OPACITY);
    expect(barOpacity(1)).toBe(1);
  });
});
