/**
 * RED-TEAM: analytics/aggregation subsystem.
 *
 * Adversarial inputs against:
 *  - src/services/weekHours.ts   (aggregateWeekHours, plannedWeeklyHours, eventDayInWeek)
 *  - src/services/sessionStats.ts (statsByTag/statsByKind, statableSessions, computeStats, formatting)
 *  - src/services/elementTuner.ts (suggestForElement, rangeMinutes, applySuggestion)
 *  - src/ai/insights.ts          (analyzePerfectWeek, summarizeEnvironment — deterministic paths)
 *  - src/lib/soundWaveMath.ts
 *
 * FAILING tests are the point: each documents a real defect in current code.
 */

// Force a negative-UTC-offset zone (the app's launch market) BEFORE any Date use.
import {
  aggregateWeekHours,
  eventDayInWeek,
  plannedWeeklyHours,
  sessionKindTotalsInWeek,
} from '@/services/weekHours';
import {
  computeStats,
  formatDurationMs,
  statableSessions,
  statsByKind,
  statsByTag,
  MAX_STATABLE_MS,
} from '@/services/sessionStats';
import {
  applySuggestion,
  rangeMinutes,
  resizeRange,
  sessionsForElement,
  suggestForElement,
} from '@/services/elementTuner';
import { analyzePerfectWeek, summarizeEnvironment } from '@/ai/insights';
import {
  barHeight,
  barOpacity,
  barPhase,
  normalizeMetering,
  triangleWave,
} from '@/lib/soundWaveMath';
import type { Element } from '@/lib/types';
import type { Session } from '@/types/sessions';

process.env.TZ = 'America/New_York';

// insights.ts routes narrative through the on-device model; mock it so only the
// deterministic math is under test. Individual tests override the resolution.
jest.mock('@/ai/debriefModel', () => ({
  debriefCompleteJSON: jest.fn().mockRejectedValue(new Error('model not ready')),
}));
 
const { debriefCompleteJSON } = require('@/ai/debriefModel') as {
  debriefCompleteJSON: jest.Mock;
};

let nextId = 0;
function session(overrides: Partial<Session>): Session {
  return {
    id: `s${nextId++}`,
    kind: 'study',
    label: 'test',
    startedAt: '2026-07-13T10:00:00.000Z',
    endedAt: '2026-07-13T12:00:00.000Z',
    source: 'manual',
    ...overrides,
  };
}

function element(overrides: Partial<Element>): Element {
  return { id: 'el1', color: '#0f0', name: 'Gym', desc: '', ...overrides };
}

// Fixed week: Sunday 2026-07-12 00:00 → Saturday 2026-07-18 23:59:59.999 local.
const weekStart = new Date(2026, 6, 12, 0, 0, 0, 0);
const weekEnd = new Date(2026, 6, 18, 23, 59, 59, 999);

afterEach(() => {
  // Undo any prototype pollution a test provoked so later tests stay honest.
  delete (Object.prototype as any).eventHours;
  delete (Object.prototype as any).sessionHours;
  delete (Object.prototype as any).totalHours;
  delete (Object as any).eventHours;
  delete (Object as any).sessionHours;
  delete (Object as any).totalHours;
  jest.restoreAllMocks();
  debriefCompleteJSON.mockRejectedValue(new Error('model not ready'));
});

// ===========================================================================
// 1. aggregateWeekHours — hostile elementId strings
// ===========================================================================

describe('aggregateWeekHours vs hostile elementIds', () => {
  it('FINDING: elementId "__proto__" pollutes Object.prototype and loses the hours', () => {
    const out = aggregateWeekHours({
      events: [{ date: '2026-07-13', elementId: '__proto__', duration: 2 }],
      sessions: [],
      weekStart,
      weekEnd,
    });

    // The 2 hours should land in a bucket keyed "__proto__"...
    expect(Object.keys(out)).toContain('__proto__');
    // ...and must NOT leak onto every object in the runtime.
    expect(({} as any).eventHours).toBeUndefined();
  });

  it('FINDING: session linkedElementId "__proto__" pollutes prototype via the session path', () => {
    const out = aggregateWeekHours({
      events: [],
      sessions: [
        session({
          linkedElementId: '__proto__',
          startedAt: '2026-07-13T10:00:00.000Z',
          endedAt: '2026-07-13T12:00:00.000Z',
        }),
      ],
      weekStart,
      weekEnd,
    });
    expect(Object.keys(out)).toContain('__proto__');
    expect(({} as any).sessionHours).toBeUndefined();
  });

  it('FINDING: elementId "constructor" scribbles on the Object constructor and loses the hours', () => {
    const out = aggregateWeekHours({
      events: [{ date: '2026-07-13', elementId: 'constructor', duration: 3 }],
      sessions: [],
      weekStart,
      weekEnd,
    });
    expect(Object.keys(out)).toContain('constructor');
    expect((Object as any).eventHours).toBeUndefined();
  });

  it('FINDING: negative event durations produce negative bars', () => {
    const out = aggregateWeekHours({
      events: [
        { date: '2026-07-13', elementId: 'gym', duration: -5 },
        { date: '2026-07-14', elementId: 'gym', duration: 2 },
      ],
      sessions: [],
      weekStart,
      weekEnd,
    });
    // NaN and Infinity are guarded (treated as 0); a corrupt negative duration
    // should be too — instead it silently subtracts real hours.
    expect(out.gym.totalHours).toBeGreaterThanOrEqual(0);
  });

  it('sane elementIds are unaffected (sanity)', () => {
    const out = aggregateWeekHours({
      events: [{ date: '2026-07-13', elementId: 'gym', duration: 1.5 }],
      sessions: [],
      weekStart,
      weekEnd,
    });
    expect(out.gym.totalHours).toBeCloseTo(1.5);
  });
});

// ===========================================================================
// 2. eventDayInWeek — boundary years / garbage dates
// ===========================================================================

describe('eventDayInWeek vs boundary dates', () => {
  it('FINDING: years 0000–0099 are remapped to 1900–1999', () => {
    // A (corrupt) event dated year 99 must not land inside a 1999 week.
    const ws = new Date(1999, 5, 13, 0, 0, 0, 0); // Sun Jun 13 1999
    const we = new Date(1999, 5, 19, 23, 59, 59, 999);
    expect(eventDayInWeek('0099-06-15', ws, we)).toBe(false);
  });

  it('garbage / hostile-unicode / huge date strings are dropped, not thrown (sanity)', () => {
    expect(eventDayInWeek('', weekStart, weekEnd)).toBe(false);
    expect(eventDayInWeek('not-a-date', weekStart, weekEnd)).toBe(false);
    expect(() => eventDayInWeek('‮9999-99-99 ', weekStart, weekEnd)).not.toThrow();
    expect(() => eventDayInWeek('x'.repeat(100_000), weekStart, weekEnd)).not.toThrow();
    expect(() => eventDayInWeek('2026-02-30', weekStart, weekEnd)).not.toThrow(); // rolls to Mar 2
  });

  it('year 9999 events stay in year 9999 (sanity)', () => {
    const ws = new Date(9999, 0, 3, 0, 0, 0, 0);
    const we = new Date(9999, 0, 9, 23, 59, 59, 999);
    expect(eventDayInWeek('9999-01-05', ws, we)).toBe(true);
  });
});

// ===========================================================================
// 3. sessionStats — hostile tags/kinds, malformed sessions
// ===========================================================================

describe('sessionStats vs hostile input', () => {
  const twoHours = { startedAt: '2026-07-13T10:00:00.000Z', endedAt: '2026-07-13T12:00:00.000Z' };

  it('FINDING: statsByTag silently loses the "__proto__" tag', () => {
    const out = statsByTag([
      session({ courseOrTag: '__proto__', ...twoHours }),
      session({ courseOrTag: '__proto__', ...twoHours }),
    ]);
    // Record<string, DurationStats> assignment `out["__proto__"] = stats`
    // rewrites the object's prototype instead of storing an entry.
    expect(Object.keys(out)).toContain('__proto__');
  });

  it('FINDING: statsByKind silently loses a corrupt persisted kind "__proto__"', () => {
    const out = statsByKind([session({ kind: '__proto__' as any, ...twoHours })]);
    expect(Object.keys(out)).toContain('__proto__');
  });

  it('endedAt before startedAt is excluded (sanity)', () => {
    expect(
      statableSessions([
        session({ startedAt: '2026-07-13T12:00:00.000Z', endedAt: '2026-07-13T10:00:00.000Z' }),
      ]),
    ).toHaveLength(0);
  });

  it('open sessions and 10-year sessions are excluded (sanity)', () => {
    expect(
      statableSessions([
        session({ endedAt: undefined }),
        session({ startedAt: '2016-07-13T10:00:00.000Z', endedAt: '2026-07-13T10:00:00.000Z' }),
      ]),
    ).toHaveLength(0);
  });

  it('garbage startedAt strings never crash statableSessions (sanity)', () => {
    const evil = [
      session({ startedAt: '‮2026-07-13T10:00:00Z', endedAt: '2026-07-13T12:00:00Z' }),
      session({ startedAt: '', endedAt: '' }),
      session({ startedAt: 'a'.repeat(100_000), endedAt: '2026-07-13T12:00:00Z' }),
      session({ startedAt: '+275760-09-13T00:00:00.000Z', endedAt: '+275760-09-13T00:00:01.000Z' }),
    ];
    expect(() => statableSessions(evil)).not.toThrow();
    expect(statableSessions(evil)).toHaveLength(0);
  });

  it('exactly-24h session is statable and does not break stats (sanity)', () => {
    const s = session({
      startedAt: '2026-07-13T00:00:00.000Z',
      endedAt: new Date(Date.parse('2026-07-13T00:00:00.000Z') + MAX_STATABLE_MS).toISOString(),
    });
    const stats = computeStats([s]);
    expect(stats?.count).toBe(1);
  });

  it('100k-char unicode tags do not throw (sanity)', () => {
    const evil = ('‮gym‍\u{1F9A0}'.repeat(10000) + ' ').slice(0, 100000);
    expect(() => statsByTag([session({ courseOrTag: evil, ...twoHours })])).not.toThrow();
  });

  it('formatDurationMs never emits NaN/Infinity text (sanity)', () => {
    expect(formatDurationMs(NaN)).not.toContain('NaN');
    expect(formatDurationMs(Infinity)).not.toContain('Infinity');
    expect(formatDurationMs(-90000)).toBeTruthy();
  });
});

// ===========================================================================
// 4. elementTuner — malformed persisted sessions, degenerate schedules
// ===========================================================================

describe('elementTuner vs malformed data', () => {
  const el = element({
    id: 'commute',
    name: 'Commute',
    schedules: [
      { id: 'sch1', activeDays: ['Mo'], timeRanges: [{ startTime: '09:00', endTime: '10:00' }] },
    ],
  });

  it('FINDING: a persisted session missing `label` crashes suggestForElement', () => {
    const bad = session({ linkedElementId: undefined }) as any;
    delete bad.label; // corrupt/legacy persisted record
    // courseOrTag is guarded with `?? ''` on the line above; label is not.
    expect(() => suggestForElement(el, [bad], { now: new Date(2026, 6, 14) })).not.toThrow();
  });

  it('FINDING: a persisted element missing `name` crashes sessionsForElement', () => {
    const corrupt = { ...element({}), name: undefined } as unknown as Element;
    expect(() => sessionsForElement(corrupt, [session({})])).not.toThrow();
  });

  it('FINDING: zero-length block (start === end) counts as 24h in the tuner but 0h on the dashboard', () => {
    const zero = { startTime: '09:00', endTime: '09:00' };
    const tunerMinutes = rangeMinutes(zero); // 1440
    const dashboardHours = plannedWeeklyHours(
      element({
        schedules: [{ id: 'z', activeDays: ['Mo'], timeRanges: [zero] }],
      }),
    ); // 0
    // The two aggregation modules must agree on what the same schedule means.
    expect(dashboardHours * 60).toBeCloseTo(tunerMinutes);
  });

  it('FINDING: a zero-length block yields a suggestion claiming "vs 1440 min scheduled"', () => {
    const zeroEl = element({
      id: 'z',
      name: 'Standup',
      schedules: [
        { id: 'sch', activeDays: ['Mo'], timeRanges: [{ startTime: '09:00', endTime: '09:00' }] },
      ],
    });
    const sessions = [
      session({ linkedElementId: 'z', startedAt: '2026-07-13T10:00:00Z', endedAt: '2026-07-13T10:30:00Z' }),
      session({ linkedElementId: 'z', startedAt: '2026-07-14T10:00:00Z', endedAt: '2026-07-14T10:30:00Z' }),
      session({ linkedElementId: 'z', startedAt: '2026-07-15T10:00:00Z', endedAt: '2026-07-15T10:30:00Z' }),
    ];
    const suggestions = suggestForElement(zeroEl, sessions, { now: new Date(2026, 6, 16) });
    for (const s of suggestions) {
      expect(s.scheduledMinutes).not.toContain(1440);
      expect(s.message).not.toContain('1440');
    }
  });

  it('FINDING: applying a 24h-median suggestion yields a schedule the dashboard scores as 0 planned hours', () => {
    const day = (n: number) => ({
      startedAt: new Date(Date.UTC(2026, 6, n, 0, 0, 0)).toISOString(),
      endedAt: new Date(Date.UTC(2026, 6, n + 1, 0, 0, 0)).toISOString(), // exactly 24h
    });
    const sessions = [
      session({ linkedElementId: 'commute', ...day(6) }),
      session({ linkedElementId: 'commute', ...day(8) }),
      session({ linkedElementId: 'commute', ...day(10) }),
    ];
    const suggestions = suggestForElement(el, sessions, { now: new Date(2026, 6, 14) });
    expect(suggestions).toHaveLength(1);
    const applied = applySuggestion(el, suggestions[0]);
    // 3 tracked 24h sessions on a Monday-only schedule → planned week should be 24h, not 0.
    expect(plannedWeeklyHours(applied)).toBeCloseTo(24);
  });

  it('reversed clock ranges wrap overnight consistently (sanity)', () => {
    expect(rangeMinutes({ startTime: '22:00', endTime: '06:00' })).toBe(480);
    expect(rangeMinutes(resizeRange({ startTime: '10:00', endTime: '09:00' }, 30))).toBe(30);
  });
});

// ===========================================================================
// 5. analyzePerfectWeek — division-by-zero score paths, DST week boundaries
// ===========================================================================

describe('analyzePerfectWeek vs degenerate schedules and DST', () => {
  it('FINDING: a 2-minute schedule makes the whole score NaN (0/0 after rounding)', async () => {
    const tiny = element({
      id: 'micro',
      name: 'Micro-habit',
      schedules: [
        // 2 min/week: idealWeeklyHours = 0.033 (> 0, passes the filter),
        // but r1() rounds idealHours to 0.0 → actual 0 / ideal 0 = NaN.
        { id: 's', activeDays: ['Mo'], timeRanges: [{ startTime: '09:00', endTime: '09:02' }] },
      ],
    });
    const res = await analyzePerfectWeek({ elements: [tiny], events: [], weekStart });
    expect(res).not.toBeNull();
    expect(Number.isNaN(res!.score)).toBe(false); // renders as "NaN%" today
  });

  it('FINDING: one degenerate element poisons the score for every other element', async () => {
    const good = element({
      id: 'work',
      name: 'Work',
      schedules: [
        { id: 'w', activeDays: ['Mo'], timeRanges: [{ startTime: '09:00', endTime: '17:00' }] },
      ],
    });
    const tiny = element({
      id: 'micro',
      name: 'Micro',
      schedules: [
        { id: 's', activeDays: ['Mo'], timeRanges: [{ startTime: '09:00', endTime: '09:02' }] },
      ],
    });
    const res = await analyzePerfectWeek({
      elements: [good, tiny],
      events: [{ id: 'e1', title: 'work', date: '2026-07-13', startTime: 9, duration: 8, color: '', elementId: 'work' }],
      weekStart,
    });
    expect(Number.isFinite(res!.score)).toBe(true);
  });

  it('FINDING: DST fall-back week drops Saturday-evening events (168h window vs 169h local week)', async () => {
    // US DST ends Sun Nov 1 2026; that local week is 169 hours long, but
    // eventsInWeek uses a fixed weekStart + 7*24h window.
    const dstWeekStart = new Date(2026, 10, 1, 0, 0, 0, 0); // Sun Nov 1 2026 00:00 EDT
    expect(dstWeekStart.getDay()).toBe(0);
    const el = element({
      id: 'social',
      name: 'Social',
      schedules: [
        { id: 's', activeDays: ['Sa'], timeRanges: [{ startTime: '22:00', endTime: '23:59' }] },
      ],
    });
    const res = await analyzePerfectWeek({
      elements: [el],
      events: [
        {
          id: 'e1',
          title: 'Dinner',
          // Saturday Nov 7, 23:30 local — squarely inside the displayed week.
          date: '2026-11-07T23:30:00-05:00',
          startTime: 23.5,
          duration: 2,
          color: '',
          elementId: 'social',
        },
      ],
      weekStart: dstWeekStart,
    });
    expect(res!.gaps[0].actualHours).toBeCloseTo(2);
  });

  it('FINDING: DST spring-forward week double-counts next Monday\'s events (167h local week)', async () => {
    // US DST starts Sun Mar 8 2026. Week Mon Mar 2 → Mon Mar 9 is 167 real
    // hours, so weekStart + 7*24h reaches 01:00 into the NEXT week and an
    // event dated Mon Mar 9 is counted in both weeks.
    const springWeekStart = new Date(2026, 2, 2, 0, 0, 0, 0); // Mon Mar 2 2026
    const el = element({
      id: 'work',
      name: 'Work',
      schedules: [
        { id: 's', activeDays: ['Mo'], timeRanges: [{ startTime: '09:00', endTime: '10:00' }] },
      ],
    });
    const res = await analyzePerfectWeek({
      elements: [el],
      events: [{ id: 'e1', title: 'w', date: '2026-03-09', startTime: 9, duration: 1, color: '', elementId: 'work' }],
      weekStart: springWeekStart,
    });
    expect(res!.gaps[0].actualHours).toBe(0); // belongs to the week of Mar 9, not Mar 2
  });

  it('no scheduled elements returns null (sanity)', async () => {
    expect(await analyzePerfectWeek({ elements: [element({})], events: [], weekStart })).toBeNull();
  });
});

// ===========================================================================
// 6. summarizeEnvironment — bare-date UTC parsing at the window edge
// ===========================================================================

describe('summarizeEnvironment vs bare-date timezone handling', () => {
  it('FINDING: bare yyyy-mm-dd events at the window edge are parsed as UTC and dropped', async () => {
    debriefCompleteJSON.mockResolvedValue({ themes: ['t'], summary: 'ok' });
    // now = Jul 17 2026 00:00 local (America/New_York) = 04:00Z.
    const now = new Date(2026, 6, 17, 0, 0, 0, 0).getTime();
    jest.spyOn(Date, 'now').mockReturnValue(now);
    // Window: last 14 days → since = Jul 3 00:00 local.
    // "2026-07-03" as a LOCAL day (the convention localDateMs establishes for
    // this file) is exactly at the boundary → should be included.
    // summarizeEnvironment parses it with new Date() → Jul 3 00:00 UTC =
    // Jul 2 20:00 local → silently excluded → returns null.
    const res = await summarizeEnvironment({
      events: [
        { id: 'e1', title: 'Gym', date: '2026-07-03', startTime: 9, duration: 1, color: '', elementId: 'g' },
      ],
      elements: [element({ id: 'g', name: 'Gym' })],
      journal: [],
      days: 14,
    });
    expect(res).not.toBeNull();
  });
});

// ===========================================================================
// 7. sessionKindTotalsInWeek + soundWaveMath — sanity sweeps
// ===========================================================================

describe('remaining surfaces', () => {
  it('sessionKindTotalsInWeek survives hostile kinds and orders by hours (sanity)', () => {
    const rows = sessionKindTotalsInWeek(
      [
        session({ kind: 'workout', startedAt: '2026-07-13T10:00:00.000Z', endedAt: '2026-07-13T13:00:00.000Z' }),
        session({ kind: '‮study' as any, startedAt: '2026-07-13T10:00:00.000Z', endedAt: '2026-07-13T11:00:00.000Z' }),
      ],
      weekStart,
      weekEnd,
    );
    expect(rows[0].kind).toBe('workout');
  });

  it('normalizeMetering clamps NaN/±Infinity/absurd dB (sanity)', () => {
    expect(normalizeMetering(NaN)).toBe(0);
    expect(normalizeMetering(-Infinity)).toBe(0);
    expect(normalizeMetering(Infinity)).toBe(0); // non-finite meter reading → treated as silence
    expect(normalizeMetering(9999)).toBe(1);
    expect(normalizeMetering(null)).toBe(0);
  });

  it('barPhase/barHeight/barOpacity stay finite and in range for hostile clocks/levels (sanity)', () => {
    for (const t of [-1e9, -0.001, 0, 1e9]) {
      const p = barPhase(t, 7);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
      expect(Number.isFinite(barHeight(p, -5))).toBe(true);
      expect(Number.isFinite(barHeight(p, Infinity))).toBe(true);
      expect(barOpacity(p)).toBeGreaterThanOrEqual(0.3);
    }
    expect(triangleWave(-3.5)).toBeCloseTo(0.5);
  });
});
