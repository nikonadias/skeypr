import { planLabels, wrapTwo } from '@/components/geometry/PyramidTimeline';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

/**
 * The day pyramid's titles, from the Figma mockup: every event has a real text
 * box, every box on a side sits in one column, and a straight line joins it
 * to the bar. Boxes never touch and never leave the drawing.
 */

const W = 375;
const geo = () => ({
  cx: W / 2,
  width: W,
  height: 500,
  topY: 16,
  rowY: (i: number) => 16 + i * 40,
  laneInner: () => 34,
  laneOuter: () => 150,
  laneW: W * 0.05,
});

const ev = (over: Partial<Parameters<typeof planLabels>[0][number]>) => ({
  startRow: 4,
  endRow: 5,
  side: 'am' as const,
  label: 'Gym',
  sub: '6:00 AM',
  lane: 0,
  laneCount: 1,
  ...over,
});
type Box = Extract<ReturnType<typeof planLabels>[number], { mode: 'outside' }>;

describe('wrapTwo', () => {
  it('breaks at a word so both lines fit', () => {
    expect(wrapTwo('Study group review', 11)).toEqual(['Study group', 'review']);
  });
  it('gives up on a single long word', () => {
    expect(wrapTwo('Supercalifragilistic', 8)).toBeNull();
  });
});

describe('planLabels', () => {
  it('puts an AM event in a box inset from the left edge, with a line from the bar', () => {
    const [p] = planLabels([ev({})], geo()) as Box[];
    expect(p).toMatchObject({ lines: ['Gym'], sub: '6:00 AM' });
    expect(p!.x).toBe(14);
    expect(p!.from.x).toBeLessThan(W / 2 - 34);
    expect(p!.to.x).toBe(14 + p!.w);
    expect(p!.from.y).toBeCloseTo(196);
  });

  it('puts a PM event in a box inset from the right edge', () => {
    const [p] = planLabels([ev({ side: 'pm' })], geo()) as Box[];
    expect(p!.x + p!.w).toBe(W - 14);
    expect(p!.to.x).toBe(p!.x);
    expect(p!.from.x).toBeGreaterThan(W / 2);
  });

  it('never staggers: concurrent events share one column and do not touch', () => {
    const plans = planLabels(
      [ev({ label: 'Standup' }), ev({ label: 'Design review', lane: 1, laneCount: 3 }), ev({ label: 'Pair', lane: 2, laneCount: 3 })],
      geo(),
    ) as Box[];
    expect(new Set(plans.map((p) => p.x)).size).toBe(1);
    const sorted = [...plans].sort((a, b) => a.y - b.y);
    for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.y).toBeGreaterThanOrEqual(sorted[i - 1]!.y + sorted[i - 1]!.h);
  });

  it('keeps a crowded column inside the drawing', () => {
    const plans = planLabels(Array.from({ length: 6 }, (_, i) => ev({ label: `E${i}`, startRow: 11.5, endRow: 12 })), geo()) as Box[];
    expect(Math.max(...plans.map((p) => p.y + p.h))).toBeLessThanOrEqual(500);
  });

  it('wraps a long title to two lines rather than cutting it', () => {
    const [p] = planLabels([ev({ label: 'Planning review with finance team' })], geo()) as Box[];
    expect(p!.lines.length).toBe(2);
    expect(p!.lines.join(' ')).toBe('Planning review with finance team');
  });

  it('no label, no box', () => {
    expect(planLabels([ev({ label: undefined })], geo())).toEqual([null]);
  });
});
