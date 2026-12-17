import {
  RADAR_MAX,
  TARGET_FRACTION,
  axisFraction,
  radarPoints,
} from '../../components/geometry/HeptagonRadar';

const parse = (pts: string) =>
  pts
    .split(' ')
    .filter(Boolean)
    .map((p) => p.split(',').map(Number) as [number, number]);

describe('axisFraction', () => {
  it('puts a week exactly on plan at the target ring', () => {
    expect(axisFraction({ actual: 10, planned: 10 })).toBeCloseTo(TARGET_FRACTION, 5);
  });

  it('scales below plan proportionally', () => {
    expect(axisFraction({ actual: 5, planned: 10 })).toBeCloseTo(0.5 / RADAR_MAX, 5);
  });

  it('clamps a big overshoot to the outer ring instead of escaping the chart', () => {
    expect(axisFraction({ actual: 100, planned: 10 })).toBe(1);
  });

  it('reads time on an unplanned element as on-plan, not as a hole', () => {
    // Nothing to measure against, so it should not drag the shape inward.
    expect(axisFraction({ actual: 4, planned: 0 })).toBeCloseTo(TARGET_FRACTION, 5);
  });

  it('is zero when nothing happened', () => {
    expect(axisFraction({ actual: 0, planned: 10 })).toBe(0);
    expect(axisFraction({ actual: 0, planned: 0 })).toBe(0);
  });

  it('never returns a negative radius', () => {
    expect(axisFraction({ actual: -5, planned: 10 })).toBe(0);
  });
});

describe('radarPoints', () => {
  it('emits one vertex per axis', () => {
    expect(parse(radarPoints(7, 50, 60, 60, 1))).toHaveLength(7);
  });

  it('starts at 12 o’clock', () => {
    const [first] = parse(radarPoints(7, 50, 60, 60, 1));
    expect(first[0]).toBeCloseTo(60, 1);
    expect(first[1]).toBeCloseTo(10, 1);
  });

  it('runs clockwise', () => {
    // Second vertex of a heptagon should be right of, and below, the top one.
    const [, second] = parse(radarPoints(7, 50, 60, 60, 1));
    expect(second[0]).toBeGreaterThan(60);
    expect(second[1]).toBeGreaterThan(10);
  });

  it('keeps every vertex within the radius', () => {
    for (const [x, y] of parse(radarPoints(7, 50, 60, 60, [1, 0.2, 0.8, 0, 1, 0.5, 0.9]))) {
      expect(Math.hypot(x - 60, y - 60)).toBeLessThanOrEqual(50.01);
    }
  });

  it('honours a per-axis fraction array', () => {
    const [first] = parse(radarPoints(4, 100, 0, 0, [0.5, 1, 1, 1]));
    expect(first[1]).toBeCloseTo(-50, 1); // half radius straight up
  });

  it('treats a missing fraction as zero rather than NaN', () => {
    for (const [x, y] of parse(radarPoints(4, 100, 0, 0, [1]))) {
      expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
    }
  });

  it('returns nothing below three axes — there is no polygon to draw', () => {
    expect(radarPoints(2, 50, 60, 60, 1)).toBe('');
  });
});
