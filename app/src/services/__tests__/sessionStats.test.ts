import type { Session, SessionKind } from '@/types/sessions';

import {
  computeStats,
  durationTrend,
  estimateFor,
  formatApproxMs,
  formatDurationMs,
  MIN_STATABLE_MS,
  statableSessions,
  statsByKind,
  statsByTag,
  summarizeStats,
} from '../sessionStats';

let seq = 0;
function makeSession(
  minutes: number | null,
  overrides: Partial<Session> = {},
  startedAt = `2026-06-0${(seq % 8) + 1}T10:00:00.000Z`,
): Session {
  seq++;
  return {
    id: `s${seq}`,
    kind: 'assignment',
    label: 'Essay',
    courseOrTag: 'essays',
    startedAt,
    endedAt:
      minutes === null
        ? undefined
        : new Date(new Date(startedAt).getTime() + minutes * 60000).toISOString(),
    source: 'manual',
    ...overrides,
  };
}

beforeEach(() => {
  seq = 0;
});

describe('statableSessions', () => {
  it('drops open sessions, too-short sessions and inverted timestamps', () => {
    const open = makeSession(null);
    const blip = makeSession(MIN_STATABLE_MS / 60000 / 2);
    const inverted = makeSession(-10);
    const good = makeSession(30);
    expect(statableSessions([open, blip, inverted, good]).map((s) => s.id)).toEqual([good.id]);
  });

  it('drops forgotten multi-day sessions (auto-closed days later)', () => {
    const phantom = makeSession(48 * 60); // 48h "study" session
    const good = makeSession(120);
    expect(statableSessions([phantom, good]).map((s) => s.id)).toEqual([good.id]);
  });

  it('sorts chronologically oldest-first', () => {
    const b = makeSession(30, {}, '2026-06-05T10:00:00.000Z');
    const a = makeSession(30, {}, '2026-06-01T10:00:00.000Z');
    expect(statableSessions([b, a]).map((s) => s.id)).toEqual([a.id, b.id]);
  });
});

describe('computeStats', () => {
  it('returns null with no usable sessions', () => {
    expect(computeStats([])).toBeNull();
    expect(computeStats([makeSession(null)])).toBeNull();
  });

  it('computes count, average and odd-count median', () => {
    const stats = computeStats([makeSession(60), makeSession(120), makeSession(240)]);
    expect(stats).not.toBeNull();
    expect(stats!.count).toBe(3);
    expect(stats!.averageMs).toBe(140 * 60000);
    expect(stats!.medianMs).toBe(120 * 60000);
  });

  it('computes even-count median as the midpoint', () => {
    const stats = computeStats([makeSession(60), makeSession(120)]);
    expect(stats!.medianMs).toBe(90 * 60000);
  });

  it('median resists a single all-nighter outlier', () => {
    const stats = computeStats([
      makeSession(120),
      makeSession(130),
      makeSession(140),
      makeSession(150),
      makeSession(600), // one 10h marathon
    ]);
    expect(stats!.medianMs).toBe(140 * 60000);
  });
});

describe('durationTrend', () => {
  const m = (n: number) => n * 60000;

  it('is flat under 4 samples', () => {
    expect(durationTrend([m(10), m(100), m(200)])).toBe('flat');
  });

  it('detects sessions getting longer', () => {
    expect(durationTrend([m(30), m(30), m(60), m(60)])).toBe('up');
  });

  it('detects sessions getting shorter', () => {
    expect(durationTrend([m(60), m(60), m(30), m(30)])).toBe('down');
  });

  it('small wobble stays flat', () => {
    expect(durationTrend([m(60), m(58), m(62), m(61)])).toBe('flat');
  });
});

describe('grouping', () => {
  const sessions = [
    makeSession(150, { kind: 'assignment', courseOrTag: 'Essays' }),
    makeSession(120, { kind: 'assignment', courseOrTag: 'essays ' }), // normalization
    makeSession(45, { kind: 'commute', courseOrTag: undefined }),
    makeSession(null, { kind: 'study', courseOrTag: 'PSY 101' }), // open — excluded
  ];

  it('statsByKind buckets by kind and skips empty kinds', () => {
    const byKind = statsByKind(sessions);
    expect(byKind.assignment?.count).toBe(2);
    expect(byKind.commute?.count).toBe(1);
    expect(byKind.study).toBeUndefined();
  });

  it('statsByTag normalizes tag case/whitespace', () => {
    const byTag = statsByTag(sessions);
    expect(byTag['essays'].count).toBe(2);
    expect(Object.keys(byTag)).toEqual(['essays']);
  });
});

describe('estimateFor', () => {
  const sessions = [
    makeSession(144, { courseOrTag: 'psych essays' }),
    makeSession(150, { courseOrTag: 'psych essays' }),
    makeSession(156, { courseOrTag: 'psych essays' }),
    makeSession(30, { courseOrTag: 'readings' }),
  ];

  it('prefers the tag match and uses the median', () => {
    const est = estimateFor(sessions, { kind: 'assignment', tag: 'Psych Essays' });
    expect(est).toEqual({ ms: 150 * 60000, count: 3, basis: 'tag' });
  });

  it('falls back to kind when the tag is unknown', () => {
    const est = estimateFor(sessions, { kind: 'assignment', tag: 'bio lab' });
    expect(est!.basis).toBe('kind');
    expect(est!.count).toBe(4);
  });

  it('returns null when nothing matches', () => {
    expect(estimateFor(sessions, { kind: 'workout' })).toBeNull();
    expect(estimateFor([], { kind: 'assignment', tag: 'essays' })).toBeNull();
  });
});

describe('formatting', () => {
  it('formatDurationMs', () => {
    expect(formatDurationMs(20 * 1000)).toBe('under a minute');
    expect(formatDurationMs(45 * 60000)).toBe('45m');
    expect(formatDurationMs(144 * 60000)).toBe('2h 24m');
    expect(formatDurationMs(120 * 60000)).toBe('2h');
  });

  it('formatApproxMs rounds to half hours above an hour', () => {
    expect(formatApproxMs(40 * 60000)).toBe('~40 min');
    expect(formatApproxMs(150 * 60000)).toBe('~2.5h');
    expect(formatApproxMs(118 * 60000)).toBe('~2h');
  });

  it('summarizeStats reads naturally', () => {
    const stats = computeStats([
      makeSession(150),
      makeSession(150),
      makeSession(150),
    ])!;
    expect(summarizeStats(stats)).toBe('usually ~2.5h · 3 sessions');
  });
});

describe('kind coverage', () => {
  it.each<SessionKind>(['assignment', 'study', 'commute', 'workout', 'shift', 'other'])(
    'stats work for kind %s',
    (kind) => {
      const stats = computeStats([makeSession(20, { kind })]);
      expect(stats!.count).toBe(1);
    },
  );
});
