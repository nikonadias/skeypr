import {
  aggregateWeekHours,
  eventDayInWeek,
  meetsInWeek,
  plannedWeeklyHours,
  round1,
  sessionKindTotalsInWeek,
} from '@/services/weekHours';
import type { Element } from '@/lib/types';
import type { Session } from '@/types/sessions';

// A fixed week: Sunday 2026-07-12 00:00 → Saturday 2026-07-18 23:59:59.999 (local).
const weekStart = new Date(2026, 6, 12, 0, 0, 0, 0);
const weekEnd = new Date(2026, 6, 18, 23, 59, 59, 999);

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

describe('aggregateWeekHours', () => {
  it('merges event hours and session hours per element', () => {
    const events = [
      { date: '2026-07-13', elementId: 'gym', duration: 1 },
      { date: '2026-07-15', elementId: 'gym', duration: 1.5 },
      { date: '2026-07-14', elementId: 'work', duration: 8 },
    ];
    const sessions = [
      session({
        kind: 'workout',
        linkedElementId: 'gym',
        startedAt: '2026-07-14T18:00:00.000Z',
        endedAt: '2026-07-14T19:30:00.000Z',
      }),
    ];
    const agg = aggregateWeekHours({ events, sessions, weekStart, weekEnd });
    expect(agg.gym.eventHours).toBeCloseTo(2.5);
    expect(agg.gym.sessionHours).toBeCloseTo(1.5);
    expect(agg.gym.totalHours).toBeCloseTo(4);
    expect(agg.work.totalHours).toBeCloseTo(8);
  });

  it('excludes events outside the week and events without an element', () => {
    const events = [
      { date: '2026-07-11', elementId: 'gym', duration: 2 }, // Saturday before
      { date: '2026-07-19', elementId: 'gym', duration: 2 }, // Sunday after
      { date: '2026-07-13', duration: 2 }, // no elementId
      { date: '2026-07-18', elementId: 'gym', duration: 0.5 }, // last day counts
    ];
    const agg = aggregateWeekHours({ events, sessions: [], weekStart, weekEnd });
    expect(agg.gym.eventHours).toBeCloseTo(0.5);
    expect(Object.keys(agg)).toEqual(['gym']);
  });

  it('excludes open, out-of-week, unlinked and implausible sessions', () => {
    const sessions = [
      // open (still running)
      session({ linkedElementId: 'gym', endedAt: undefined }),
      // outside the week
      session({
        linkedElementId: 'gym',
        startedAt: '2026-07-20T10:00:00.000Z',
        endedAt: '2026-07-20T11:00:00.000Z',
      }),
      // no element link
      session({ linkedElementId: undefined }),
      // forgotten timer (> 24h) — statableSessions drops it
      session({
        linkedElementId: 'gym',
        startedAt: '2026-07-13T10:00:00.000Z',
        endedAt: '2026-07-15T10:00:01.000Z',
      }),
      // the one that counts: 45 minutes
      session({
        linkedElementId: 'gym',
        startedAt: '2026-07-16T10:00:00.000Z',
        endedAt: '2026-07-16T10:45:00.000Z',
      }),
    ];
    const agg = aggregateWeekHours({ events: [], sessions, weekStart, weekEnd });
    expect(agg.gym.sessionHours).toBeCloseTo(0.75);
    expect(agg.gym.eventHours).toBe(0);
  });

  it('returns an empty record when there is nothing in the week', () => {
    expect(aggregateWeekHours({ events: [], sessions: [], weekStart, weekEnd })).toEqual({});
  });
});

describe('plannedWeeklyHours', () => {
  it('sums schedules across active days, handling overnight wrap', () => {
    const el: Element = {
      id: '1',
      color: '#fff',
      name: 'Sleep',
      desc: '',
      schedules: [
        {
          id: 's1',
          activeDays: ['Mo', 'Tu', 'We'],
          timeRanges: [{ startTime: '22:00', endTime: '06:00' }], // 8h overnight
        },
        {
          id: 's2',
          activeDays: ['Sa'],
          timeRanges: [{ startTime: '09:00', endTime: '10:30' }], // 1.5h
        },
      ],
    };
    expect(plannedWeeklyHours(el)).toBeCloseTo(3 * 8 + 1.5);
  });

  it('falls back to legacy top-level ranges/days', () => {
    const el: Element = {
      id: '1',
      color: '#fff',
      name: 'Gym',
      desc: '',
      timeRanges: [{ startTime: '06:00', endTime: '07:00' }],
      activeDays: ['Mo', 'We', 'Fr'],
    };
    expect(plannedWeeklyHours(el)).toBeCloseTo(3);
  });
});

describe('sessionKindTotalsInWeek', () => {
  it('groups this week’s closed sessions by kind, most hours first', () => {
    const sessions = [
      session({ kind: 'study', startedAt: '2026-07-13T10:00:00.000Z', endedAt: '2026-07-13T11:00:00.000Z' }),
      session({ kind: 'study', startedAt: '2026-07-14T10:00:00.000Z', endedAt: '2026-07-14T10:30:00.000Z' }),
      session({ kind: 'workout', startedAt: '2026-07-15T10:00:00.000Z', endedAt: '2026-07-15T12:00:00.000Z' }),
      // outside week — ignored
      session({ kind: 'study', startedAt: '2026-07-05T10:00:00.000Z', endedAt: '2026-07-05T14:00:00.000Z' }),
    ];
    const totals = sessionKindTotalsInWeek(sessions, weekStart, weekEnd);
    expect(totals).toHaveLength(2);
    expect(totals[0]).toMatchObject({ kind: 'workout', count: 1 });
    expect(totals[0].hours).toBeCloseTo(2);
    expect(totals[1]).toMatchObject({ kind: 'study', count: 2 });
    expect(totals[1].hours).toBeCloseTo(1.5);
  });
});

describe('meetsInWeek', () => {
  it('counts meet touches this week and lists each person once', () => {
    const contacts = [
      {
        id: 'a',
        name: 'Ana',
        company: 'Acme',
        touches: [
          { kind: 'meet', at: '2026-07-13T15:00:00.000Z' },
          { kind: 'meet', at: '2026-07-16T15:00:00.000Z' },
          { kind: 'call', at: '2026-07-14T15:00:00.000Z' }, // not a meet
        ],
      },
      {
        id: 'b',
        name: 'Bo',
        touches: [{ kind: 'meet', at: '2026-07-05T15:00:00.000Z' }], // last week
      },
    ];
    const summary = meetsInWeek(contacts, weekStart, weekEnd);
    expect(summary.meetCount).toBe(2);
    expect(summary.people).toEqual([{ id: 'a', name: 'Ana', company: 'Acme' }]);
  });
});

describe('eventDayInWeek', () => {
  it('parses the day as a local date regardless of a UTC suffix', () => {
    expect(eventDayInWeek('2026-07-12T00:00:00.000Z', weekStart, weekEnd)).toBe(true);
    expect(eventDayInWeek('2026-07-11', weekStart, weekEnd)).toBe(false);
  });
});

describe('round1', () => {
  it('rounds to one decimal', () => {
    expect(round1(1.25)).toBe(1.3);
    expect(round1(2)).toBe(2);
  });
});
