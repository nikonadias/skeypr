/**
 * RED TEAM: recurrence + calendar math.
 * Targets: src/lib/reminderOccurrences.ts, src/lib/calendarUtils.ts, src/lib/elementBands.ts
 *
 * FAILING tests in this file are the point — each documents a real defect.
 * Passing tests are boundary probes that the code survived.
 */

// Run with `TZ=America/New_York npx jest src/__redteam__/recurrence.test.ts`.
// The suite only requires a US timezone (west of UTC with standard US DST dates);
// the guard below verifies that. In-process TZ pinning is unreliable (V8 caches).
import {
  firstOccurrenceInRange,
  parseDayKey,
  reminderOccursOn,
} from '../lib/reminderOccurrences';
import {
  computeStreak,
  dayKey,
  eventsForDay,
  getMonthMatrix,
  getWeekStart,
} from '../lib/calendarUtils';
import {
  hhmmToHour,
  pyramidBandsForDay,
  rangesForDay,
  splitRange,
  sundialBandsFromEvents,
} from '../lib/elementBands';
import type { Element, Reminder, ReminderRecurrence } from '../lib/types';

process.env.TZ = process.env.TZ || 'America/New_York';

function rem(date: string, recurrence?: ReminderRecurrence, endDate?: string): Reminder {
  return { id: 'r1', title: 't', date, completed: false, recurrence, endDate };
}

beforeAll(() => {
  // Sanity: must run west of UTC (US timezone) or the eventsForDay tests are meaningless.
  expect(new Date(2026, 6, 15).getTimezoneOffset()).toBeGreaterThan(0);
});

// ────────────────────────────────────────────────────────────────────────────
// reminderOccurrences.ts
// ────────────────────────────────────────────────────────────────────────────

describe('reminderOccurrences: hostile recurrence config', () => {
  test('BUG: customInterval NaN makes the reminder silently vanish (Math.max(1, NaN) === NaN)', () => {
    const r = rem('2026-07-15', { type: 'custom', customInterval: NaN, customUnit: 'days' });
    // On its own base date a custom-days reminder must occur (diff 0 is a multiple of anything).
    expect(reminderOccursOn(r, parseDayKey('2026-07-15'))).toBe(true);
  });

  test('BUG: customInterval NaN also kills weeks-unit reminders', () => {
    const r = rem('2026-07-15', { type: 'custom', customInterval: NaN, customUnit: 'weeks' });
    expect(reminderOccursOn(r, parseDayKey('2026-07-15'))).toBe(true);
  });

  test('probe: customInterval 0 and negative are clamped to 1 (survives)', () => {
    const zero = rem('2026-07-15', { type: 'custom', customInterval: 0, customUnit: 'days' });
    expect(reminderOccursOn(zero, parseDayKey('2026-07-16'))).toBe(true);
    const neg = rem('2026-07-15', { type: 'custom', customInterval: -3, customUnit: 'days' });
    expect(reminderOccursOn(neg, parseDayKey('2026-07-16'))).toBe(true);
  });

  test('BUG: unknown persisted customUnit returns undefined, not a boolean — reminder silently never occurs', () => {
    const r = rem('2026-07-15', {
      type: 'custom',
      customInterval: 1,
      customUnit: 'minutes' as any, // plausible stale persisted value
    });
    // Whatever the fallback, on the base day it should occur (or at minimum return a boolean).
    expect(reminderOccursOn(r, parseDayKey('2026-07-15'))).toBe(true);
  });

  test('BUG: unknown persisted recurrence type returns undefined — reminder drops out of every view', () => {
    const r = rem('2026-07-15', { type: 'fortnightly' as any });
    const res = reminderOccursOn(r, parseDayKey('2026-07-15'));
    // Should degrade to at least "occurs on its own base date"; instead undefined (falsy).
    expect(res).toBe(true);
  });

  test('probe: endDate before base date → never occurs (reasonable)', () => {
    const r = rem('2026-07-15', { type: 'daily' }, '2026-07-01');
    expect(reminderOccursOn(r, parseDayKey('2026-07-15'))).toBe(false);
  });

  test('BUG(degraded): corrupt empty base date resolves to 1970 — daily reminder floods every day of every view', () => {
    const r = rem('', { type: 'daily' });
    // A reminder with an unparseable date should not occur anywhere; it occurs EVERYWHERE.
    expect(reminderOccursOn(r, parseDayKey('2026-07-15'))).toBe(false);
  });

  test('BUG(degraded): malformed endDate ("07/15/2026") parses as year 7 AD and kills the reminder entirely', () => {
    const r = rem('2026-07-15', { type: 'once' }, '07/15/2026');
    // endDate is the same day in US format; the reminder should still occur on its base day.
    expect(reminderOccursOn(r, parseDayKey('2026-07-15'))).toBe(true);
  });

  test('probe: DST spring-forward (2026-03-08 America/New_York) does not break daily/weekly cadence', () => {
    const daily = rem('2026-03-07', { type: 'daily' });
    expect(reminderOccursOn(daily, parseDayKey('2026-03-08'))).toBe(true);
    expect(reminderOccursOn(daily, parseDayKey('2026-03-09'))).toBe(true);
    const weekly = rem('2026-03-04', { type: 'weekly' }); // Wednesday before spring-forward
    expect(reminderOccursOn(weekly, parseDayKey('2026-03-11'))).toBe(true); // Wednesday after
    expect(reminderOccursOn(weekly, parseDayKey('2026-03-10'))).toBe(false);
  });

  test('probe: DST fall-back (2026-11-01) keeps bi-weekly cadence', () => {
    const bi = rem('2026-10-27', { type: 'bi-weekly' });
    expect(reminderOccursOn(bi, parseDayKey('2026-11-10'))).toBe(true);
    expect(reminderOccursOn(bi, parseDayKey('2026-11-03'))).toBe(false);
  });

  test('probe: leap-day yearly fires only on real Feb 29 (documented iOS semantics)', () => {
    const r = rem('2024-02-29', { type: 'yearly' });
    expect(reminderOccursOn(r, parseDayKey('2028-02-29'))).toBe(true);
    expect(reminderOccursOn(r, parseDayKey('2027-02-28'))).toBe(false);
  });

  test('probe: monthly on the 31st skips February; Feb 30 base rolls over to Mar 2', () => {
    const r = rem('2026-01-31', { type: 'monthly' });
    expect(firstOccurrenceInRange(r, parseDayKey('2026-02-01'), parseDayKey('2026-02-28'))).toBeNull();
    // Rollover behavior (documented, not asserted as a bug): '2026-02-30' → Mar 2.
    expect(dayKey(parseDayKey('2026-02-30'))).toBe('2026-03-02');
  });

  test('probe: year-boundary weekly cadence across 2026→2027', () => {
    const r = rem('2026-12-30', { type: 'weekly' });
    expect(reminderOccursOn(r, parseDayKey('2027-01-06'))).toBe(true);
  });

  test('probe: extreme years do not crash', () => {
    expect(() => reminderOccursOn(rem('9999-12-31', { type: 'daily' }), parseDayKey('9999-12-31'))).not.toThrow();
    expect(reminderOccursOn(rem('1969-12-31', { type: 'daily' }), parseDayKey('1970-01-02'))).toBe(true);
  });

  test('probe: firstOccurrenceInRange with end before start returns null', () => {
    const r = rem('2026-07-01', { type: 'daily' });
    expect(firstOccurrenceInRange(r, parseDayKey('2026-07-20'), parseDayKey('2026-07-10'))).toBeNull();
  });

  test('BUG: a daily reminder "occurs" on an Invalid Date (NaN diff slips past the diff<0 guard)', () => {
    const r = rem('2026-07-01', { type: 'daily' });
    // daysBetween → NaN; `NaN < 0` is false, so 'daily' returns true for garbage days.
    expect(reminderOccursOn(r, new Date('nope'))).toBe(false);
  });

  test('probe: firstOccurrenceInRange with Invalid start/end returns null without hanging', () => {
    const r = rem('2026-07-01', { type: 'daily' });
    expect(firstOccurrenceInRange(r, new Date('x'), parseDayKey('2026-07-10'))).toBeNull();
    expect(firstOccurrenceInRange(r, parseDayKey('2026-07-01'), new Date('x'))).toBeNull();
  });

  test('probe: Feb-29 yearly reminder is findable in a leap-year month view', () => {
    const r = rem('2024-02-29', { type: 'yearly' });
    expect(firstOccurrenceInRange(r, parseDayKey('2028-02-01'), parseDayKey('2028-02-29'))).toBe('2028-02-29');
  });
});

describe('parseDayKey: hostile date strings', () => {
  test('BUG: 4-digit year 0005 parses as 1905 (two-digit-year Date constructor trap)', () => {
    // new Date(5, 2, 1) maps years 0–99 to 1900+y; parseDayKey never corrects it.
    expect(parseDayKey('0005-03-01').getFullYear()).toBe(5);
  });

  test('BUG: year 0000 hits the `y || 1970` fallback (0 is falsy)', () => {
    expect(parseDayKey('0000-06-15').getFullYear()).toBe(0);
  });

  test('probe: year 9999 round-trips through dayKey', () => {
    expect(dayKey(parseDayKey('9999-12-31'))).toBe('9999-12-31');
  });

  test('probe: 100k-char string and hostile unicode do not hang or throw', () => {
    expect(() => parseDayKey('1'.repeat(100_000))).not.toThrow();
    expect(() => parseDayKey('💣‮2026-07-15​')).not.toThrow();
  });
});

// ────────────────────────────────────────────────────────────────────────────
// calendarUtils.ts
// ────────────────────────────────────────────────────────────────────────────

describe('calendarUtils: timezone + boundary attacks', () => {
  test('BUG: eventsForDay parses day-key dates as UTC — events land on the WRONG day in America/New_York', () => {
    // Events store date as 'yyyy-mm-dd' (see src/ai/autofill.ts addEvent({date: key})).
    const events = [{ id: 'e1', date: '2026-07-15', startTime: 9, duration: 1 }];
    const july15 = new Date(2026, 6, 15); // local July 15
    // new Date('2026-07-15') = UTC midnight = July 14 20:00 EDT → matches July 14 instead.
    expect(eventsForDay(events, july15).map((e) => e.id)).toEqual(['e1']);
  });

  test('BUG: eventsForDay shows the event under the previous local day', () => {
    const events = [{ id: 'e1', date: '2026-07-15', startTime: 9, duration: 1 }];
    const july14 = new Date(2026, 6, 14);
    // This SHOULD be empty; the UTC-shift makes the July-15 event appear on July 14.
    expect(eventsForDay(events, july14)).toHaveLength(0);
  });

  test('probe: getWeekStart across DST fall-back still lands on Sunday local midnight', () => {
    const ws = getWeekStart(new Date(2026, 10, 4)); // Wed Nov 4 2026, fall-back was Nov 1
    expect([ws.getFullYear(), ws.getMonth(), ws.getDate(), ws.getHours()]).toEqual([2026, 10, 1, 0]);
  });

  test('probe: getMonthMatrix is always 6×7 with consecutive days across DST + year boundary', () => {
    for (const d of [new Date(2026, 2, 1), new Date(2026, 10, 1), new Date(2026, 11, 15)]) {
      const m = getMonthMatrix(d);
      expect(m).toHaveLength(6);
      const flat = m.flat();
      expect(flat).toHaveLength(42);
      for (let i = 1; i < flat.length; i++) {
        const prev = flat[i - 1];
        const expectNext = new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + 1);
        expect(dayKey(flat[i])).toBe(dayKey(expectNext));
      }
    }
  });

  test('probe: computeStreak with NaN target returns 0 (no hang)', () => {
    expect(computeStreak({ [dayKey(new Date())]: 5 }, NaN)).toBe(0);
  });

  // BUG (code-read, NOT executed — it would hang jest forever):
  // computeStreak(log, 0) or any target <= 0 loops infinitely: `(log[k] ?? 0) >= 0`
  // is true for every day back to the beginning of time (and stays true even after
  // Date overflows to Invalid Date, since dayKey then yields "NaN-NaN-NaN" and
  // log["NaN-NaN-NaN"] ?? 0 === 0 >= 0). src/lib/calendarUtils.ts:102-114.
  test.skip('BUG(code-read): computeStreak(log, 0) hangs forever — do not run', () => {
    computeStreak({}, 0);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// elementBands.ts
// ────────────────────────────────────────────────────────────────────────────

const mkElement = (over: Partial<Element>): Element =>
  ({
    id: 'el1',
    color: '#fff',
    name: 'x',
    desc: '',
    schedules: [],
    ...over,
  }) as Element;

describe('elementBands: hostile events + schedules', () => {
  const sunday = new Date(2026, 6, 12); // Sun Jul 12 2026

  test('BUG: NaN duration paints the entire rest of the day instead of being dropped', () => {
    const bands = sundialBandsFromEvents(
      [{ id: 'e1', date: '2026-07-13', startTime: 5, duration: NaN, color: '#f00' }],
      sunday,
    );
    // end = min(24, NaN) = NaN; start >= end is false for NaN so the guard misses,
    // then splitRange treats {5, NaN} as overnight wrap → bands 5–12 AM and 12–24 PM.
    expect(bands).toHaveLength(0);
  });

  test('probe: NaN startTime yields no bands (survives by accident)', () => {
    const bands = sundialBandsFromEvents(
      [{ id: 'e1', date: '2026-07-13', startTime: NaN, duration: 2, color: '#f00' }],
      sunday,
    );
    expect(bands).toHaveLength(0);
  });

  test('probe: negative duration and startTime 25 are dropped; negative startTime clamps to 0', () => {
    const bands = sundialBandsFromEvents(
      [
        { id: 'neg', date: '2026-07-13', startTime: 10, duration: -3, color: '#f00' },
        { id: 'h25', date: '2026-07-13', startTime: 25, duration: 1, color: '#f00' },
        { id: 'negStart', date: '2026-07-13', startTime: -2, duration: 4, color: '#f00' },
      ],
      sunday,
    );
    expect(bands.every((b) => b.startFrac >= 0 && b.endFrac <= 1 && b.startFrac < b.endFrac)).toBe(true);
    expect(bands.filter((b) => b.key.startsWith('ev-neg-'))).toHaveLength(0);
    expect(bands.filter((b) => b.key.startsWith('ev-h25-'))).toHaveLength(0);
  });

  test('probe: event crossing midnight (22:00 + 6h) is clipped at 24:00 (deliberate clamp)', () => {
    const bands = sundialBandsFromEvents(
      [{ id: 'e1', date: '2026-07-13', startTime: 22, duration: 6, color: '#f00' }],
      sunday,
    );
    expect(bands).toHaveLength(1);
    expect(bands[0]).toMatchObject({ side: 'pm', dayIndex: 1 });
  });

  test('probe: DST fall-back week — dayIndex stays integral via Math.round', () => {
    const dstSunday = new Date(2026, 10, 1); // Sun Nov 1 2026, fall-back day
    const bands = sundialBandsFromEvents(
      [{ id: 'e1', date: '2026-11-05', startTime: 9, duration: 1, color: '#f00' }],
      dstSunday,
    );
    expect(bands).toHaveLength(1);
    expect(bands[0].dayIndex).toBe(4); // Thursday
  });

  test('probe: weekStart passed as a non-Sunday mid-day Date still buckets by calendar day', () => {
    const wonky = new Date(2026, 6, 12, 17, 45); // Sunday 17:45
    const bands = sundialBandsFromEvents(
      [{ id: 'e1', date: '2026-07-12', startTime: 9, duration: 1, color: '#f00' }],
      wonky,
    );
    expect(bands).toHaveLength(1);
    expect(bands[0].dayIndex).toBe(0);
  });

  test('BUG: schedule missing activeDays/timeRanges (stale persisted shape) crashes rangesForDay', () => {
    const el = mkElement({ schedules: [{} as any] });
    expect(() => rangesForDay(el, 'Mo')).not.toThrow();
  });

  test('BUG: pyramidBandsForDay crashes on an element with a malformed schedule', () => {
    const el = mkElement({ schedules: [{ activeDays: null, timeRanges: null } as any] });
    expect(() => pyramidBandsForDay([el], new Date(2026, 6, 13))).not.toThrow();
  });

  test('probe: hhmmToHour hostile strings degrade to 0 / partial values without crashing', () => {
    expect(hhmmToHour('')).toBe(0);
    expect(hhmmToHour('٧:٣٠')).toBe(0); // Arabic-Indic digits
    expect(hhmmToHour('7‎:30')).toBe(7.5); // LRM after hour digits is ignored by parseInt
    expect(hhmmToHour('25:00')).toBe(25); // unclamped, but downstream clips it out
  });

  test('probe: splitRange with 25:00→26:00 emits nothing (silently clipped out)', () => {
    expect(splitRange({ start: 25, end: 26 })).toHaveLength(0);
  });

  test('BUG: invalid weekStart leaks bands with dayIndex NaN instead of dropping them', () => {
    // `dayIndex < 0 || dayIndex > 6` is false for NaN, so the guard lets NaN through
    // and the sundial gets bands positioned at face NaN (NaN SVG geometry downstream).
    const bands = sundialBandsFromEvents(
      [{ id: 'e1', date: '2026-07-12', startTime: 9, duration: 1, color: '#f00' }],
      new Date('garbage'),
    );
    expect(bands).toHaveLength(0);
  });

  test('probe: invalid pyramid date yields no bands rather than crashing', () => {
    const el = mkElement({
      schedules: [{ activeDays: ['Mo'], timeRanges: [{ startTime: '09:00', endTime: '10:00' }] } as any],
    });
    expect(pyramidBandsForDay([el], new Date('nonsense'))).toHaveLength(0);
  });
});
