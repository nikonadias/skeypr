/**
 * RED TEAM — view-layer pure logic.
 *
 * Targets:
 *  - src/components/geometry/polygon.ts   (lerpHex, polygonPoints)
 *  - src/lib/translations.ts              (translate, monthName/monthShort, dayName/dayShort, weekRange)
 *  - src/lib/calendarUtils.ts             (eventsForDay, computeStreak — the libs EventsView/DayView lean on)
 *  - src/lib/reminderOccurrences.ts       (reminderOccursOn, firstOccurrenceInRange — EventsView's week list)
 *
 * FAILING TESTS ARE THE LOG — each failure demonstrates a real defect.
 * Run: npx jest src/__redteam__/ui-logic.test.ts
 * NOTE: the eventsForDay tests demonstrate a timezone bug; they fail in any
 * TZ west of UTC (e.g. America/Los_Angeles / New_York) and would "pass" only in UTC.
 */

import { lerpHex, polygonPoints } from '@/components/geometry/polygon';
import {
  dayName,
  dayShort,
  monthName,
  monthShort,
  translate,
  weekRange,
  type Language,
} from '@/lib/translations';
import { computeStreak, eventsForDay, getWeekEnd, getWeekStart } from '@/lib/calendarUtils';
import { firstOccurrenceInRange, reminderOccursOn } from '@/lib/reminderOccurrences';
import type { Reminder } from '@/lib/types';

const VALID_HEX = /^#[0-9a-f]{6}$/i;

// ---------------------------------------------------------------------------
// lerpHex
// ---------------------------------------------------------------------------
describe('polygon.lerpHex', () => {
  test('sanity: midpoint of black→white', () => {
    expect(lerpHex('#000000', '#ffffff', 0.5)).toBe('#808080');
  });

  test('3-digit hex is expanded', () => {
    expect(lerpHex('#fff', '#000', 0)).toBe('#ffffff');
  });

  test('BUG: garbage color name yields "#NaNNaNNaN" instead of a safe color', () => {
    // 'red'.length === 3 so it takes the shorthand-hex path → parseInt('rr',16) = NaN
    const out = lerpHex('red', '#00ff00', 0.5);
    expect(out).toMatch(VALID_HEX); // FAILS: '#NaNNaNNaN'
  });

  test('BUG: empty string input yields an invalid color', () => {
    const out = lerpHex('', '#00ff00', 0.5);
    expect(out).toMatch(VALID_HEX); // FAILS: '#NaNNaNNaN'
  });

  test('BUG: t = NaN yields an invalid color', () => {
    const out = lerpHex('#ff0000', '#0000ff', NaN);
    expect(out).toMatch(VALID_HEX); // FAILS: '#NaNNaNNaN'
  });

  test('BUG: t outside [0,1] produces negative channels → invalid color "#-80-80-80"', () => {
    // No clamping: 0x80 + (0 - 0x80) * 2 = -128 → (-128).toString(16) = '-80'
    const out = lerpHex('#808080', '#000000', 2);
    expect(out).toMatch(VALID_HEX); // FAILS: '#-80-80-80'
  });

  test('BUG: t > 1 overflows 255 → 3-digit channel corrupts the string', () => {
    // 0x80 + (0xff - 0x80) * 2 = 334 → '14e' → '#14e14e14e' (9 hex digits)
    const out = lerpHex('#808080', '#ffffff', 2);
    expect(out).toMatch(VALID_HEX); // FAILS: '#14e14e14e'
  });

  test('hostile unicode color input does not produce a fake-valid color', () => {
    const out = lerpHex('#‮ff0000', '#00ff00', 0.5);
    expect(out).toMatch(VALID_HEX); // FAILS: NaN channels
  });
});

// ---------------------------------------------------------------------------
// polygonPoints (documentation of degenerate behavior — not asserted as bugs)
// ---------------------------------------------------------------------------
describe('polygon.polygonPoints', () => {
  test('sanity: 7 points for the heptagon', () => {
    expect(polygonPoints(50, 50, 40).split(' ')).toHaveLength(7);
  });

  test('BUG: NaN radius produces an SVG-invalid points string', () => {
    const out = polygonPoints(50, 50, NaN);
    expect(out).not.toContain('NaN'); // FAILS: "NaN,NaN NaN,NaN …"
  });
});

// ---------------------------------------------------------------------------
// translations — translate / month / day helpers (boundary probing)
// ---------------------------------------------------------------------------
describe('translations.translate', () => {
  test('unknown key falls back to the raw key (documented)', () => {
    expect(translate('en', 'no.such.key' as never)).toBe('no.such.key');
  });

  test('unknown language falls back to English', () => {
    expect(translate('fr' as Language, 'common.save')).toBe('Save');
  });

  test('100k-char hostile key does not throw and echoes back', () => {
    const k = '‮​'.repeat(50_000);
    expect(translate('en', k as never)).toBe(k);
  });

  test('BUG: prototype-chain key "constructor" returns a FUNCTION, not a string', () => {
    // translations[lang]?.[key] is an unguarded property lookup on an object
    // literal, so inherited Object.prototype members leak straight through.
    // A data-driven key (e.g. RECURRENCE_LABEL_KEY[persistedValue] in AddView)
    // that resolves to 'constructor' hands React a function as a Text child.
    expect(typeof translate('en', 'constructor' as never)).toBe('string'); // FAILS: 'function'
  });

  test('BUG: prototype-chain key "hasOwnProperty" also leaks a function', () => {
    expect(typeof translate('es', 'hasOwnProperty' as never)).toBe('string'); // FAILS: 'function'
  });
});

describe('translations month/day helpers — out-of-range indexes', () => {
  test('monthName(-1, 12, NaN) → empty string, never crash', () => {
    expect(monthName('en', -1)).toBe('');
    expect(monthName('en', 12)).toBe('');
    expect(monthName('es', NaN)).toBe('');
  });

  test('dayShort(7, -1, NaN) → empty string, never crash', () => {
    expect(dayShort('en', 7)).toBe('');
    expect(dayShort('es', -1)).toBe('');
    expect(dayShort('en', NaN)).toBe('');
  });

  test('dayName fractional index → empty string', () => {
    expect(dayName('en', 2.5)).toBe('');
  });

  test('monthShort with unknown language falls back to English', () => {
    expect(monthShort('de' as Language, 0)).toBe('JAN');
  });
});

describe('translations.weekRange', () => {
  test('sanity: same-month week', () => {
    expect(weekRange('en', new Date(2026, 6, 12), new Date(2026, 6, 18))).toBe('JUL 12 - 18');
  });

  test('year-boundary week (Dec→Jan) renders both months', () => {
    expect(weekRange('es', new Date(2026, 11, 27), new Date(2027, 0, 2))).toBe('DIC 27 - ENE 2');
  });

  test('BUG: same month in DIFFERENT years collapses into one nonsense range', () => {
    // Jan 30 2025 → Jan 5 2026: both "JAN" so it prints "JAN 30 - 5"
    const out = weekRange('en', new Date(2025, 0, 30), new Date(2026, 0, 5));
    expect(out).not.toBe('JAN 30 - 5'); // FAILS
  });

  test('BUG: Invalid Date leaks "NaN" into the screen title', () => {
    // EventsView renders weekRange(getWeekStart(date), …) straight into <ScreenTitle>.
    const bad = new Date('garbage');
    const out = weekRange('en', getWeekStart(bad), getWeekEnd(bad));
    expect(out).not.toContain('NaN'); // FAILS: " NaN - NaN"
  });
});

// ---------------------------------------------------------------------------
// calendarUtils.eventsForDay — the DayView data source
// ---------------------------------------------------------------------------
describe('calendarUtils.eventsForDay', () => {
  const ev = (date: string, startTime = 9) => ({ date, startTime });

  test('BUG: date-only ISO strings drift a day in western timezones (DayView loses events)', () => {
    // Events persist date as 'yyyy-mm-dd'. eventsForDay does `new Date(e.date)`,
    // which parses date-only ISO as UTC midnight → previous local day anywhere
    // west of UTC. EventsView ships its own parseLocalDate to dodge exactly
    // this; DayView (and ai/rambleContext) do not.
    const events = [ev('2026-07-04')];
    const july4Local = new Date(2026, 6, 4);
    expect(eventsForDay(events, july4Local)).toHaveLength(1); // FAILS in TZ < UTC
  });

  test('BUG (mirror): the event surfaces on the WRONG local day instead', () => {
    const events = [ev('2026-07-04')];
    const july3Local = new Date(2026, 6, 3);
    expect(eventsForDay(events, july3Local)).toHaveLength(0); // FAILS in TZ < UTC
  });

  test('garbage date strings are silently dropped (documented degradation)', () => {
    expect(eventsForDay([ev('')], new Date(2026, 6, 4))).toHaveLength(0);
    expect(eventsForDay([ev('💣‮')], new Date(2026, 6, 4))).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// calendarUtils.computeStreak — hang probe (run in a worker so jest survives)
// ---------------------------------------------------------------------------
describe('calendarUtils.computeStreak', () => {
  test('sanity: empty log, positive target → 0', () => {
    expect(computeStreak({}, 1)).toBe(0);
  });

  test('undefined-shaped persisted target (NaN) → 0, no hang', () => {
    expect(computeStreak({}, NaN)).toBe(0);
  });

  test('BUG: target = 0 spins forever — proven in a killable worker thread', async () => {
    // computeStreak's loop condition is `(log[dayKey(cursor)] ?? 0) >= target`;
    // with target <= 0 that is ALWAYS true, so it decrements the cursor one day
    // per iteration until the heat death of the Date type. HabitsView calls
    // computeStreak(habit.log, habit.target) with persisted data, so a habit
    // whose stored target is 0 freezes the UI thread. We transpile the real
    // source and race it against a 1.5s deadline in a worker we can terminate.
    const fs = require('fs') as typeof import('fs');
    const path = require('path') as typeof import('path');
    const ts = require('typescript') as typeof import('typescript');
    const { Worker } = require('worker_threads') as typeof import('worker_threads');

    const src = fs.readFileSync(path.join(__dirname, '../lib/calendarUtils.ts'), 'utf8');
    const js = ts.transpileModule(src, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    const workerCode = `
      const exports = {}; const module = { exports };
      ${js}
      const _cs = module.exports.computeStreak || exports.computeStreak || computeStreak;
      _cs({}, 0); // ← the probe
      require('worker_threads').parentPort.postMessage('finished');
    `;
    const worker = new Worker(workerCode, { eval: true });
    const outcome = await new Promise<string>((resolve) => {
      const timer = setTimeout(() => resolve('HANG: still spinning after 1.5s'), 1500);
      worker.once('message', () => {
        clearTimeout(timer);
        resolve('finished');
      });
      worker.once('error', (e) => {
        clearTimeout(timer);
        resolve(`worker-error (probe inconclusive): ${e.message}`);
      });
    });
    await worker.terminate();
    expect(outcome).toBe('finished'); // FAILS: computeStreak({}, 0) never returns
  }, 10_000);
});

// ---------------------------------------------------------------------------
// reminderOccurrences — EventsView's week list
// ---------------------------------------------------------------------------
describe('reminderOccurrences.reminderOccursOn', () => {
  const rem = (over: Partial<Reminder>): Reminder => ({
    id: 'r1',
    title: 'x',
    date: '2026-07-01',
    completed: false,
    ...over,
  });

  test('sanity: daily reminder occurs after its base date', () => {
    expect(reminderOccursOn(rem({ recurrence: { type: 'daily' } }), new Date(2026, 6, 10))).toBe(true);
  });

  test('BUG: malformed endDate silently hides the reminder forever', () => {
    // parseDayKey('not a date') → 1970-01-01, so "endDate is in the past" is
    // true for every day since 1970 and the reminder vanishes from every view.
    const r = rem({ recurrence: { type: 'daily' }, endDate: 'not a date' });
    expect(reminderOccursOn(r, new Date(2026, 6, 10))).toBe(true); // FAILS: false
  });

  test('BUG: empty-object recurrence type (undefined-shaped persisted data) drops the reminder', () => {
    // recurrence: {} — a truthy object whose .type is undefined hits no switch
    // case → implicit undefined → treated as "never occurs", not as 'once'.
    const r = rem({ recurrence: {} as never });
    expect(reminderOccursOn(r, new Date(2026, 6, 1))).toBe(true); // FAILS: undefined
  });

  test('BUG: custom recurrence with unknown persisted customUnit never occurs', () => {
    const r = rem({
      recurrence: { type: 'custom', customInterval: 2, customUnit: 'fortnights' as never },
    });
    expect(reminderOccursOn(r, new Date(2026, 6, 1))).toBe(true); // FAILS: undefined (base date itself!)
  });

  test('BUG: yearly reminder based on Feb 29 fires only 1 year in 4', () => {
    // A birthday saved on 2024-02-29 with yearly recurrence never occurs in
    // 2025/2026/2027 — iOS fires these on Mar 1 in off-years.
    const r = rem({ date: '2024-02-29', recurrence: { type: 'yearly' } });
    const occursIn2026 =
      firstOccurrenceInRange(r, new Date(2026, 1, 1), new Date(2026, 2, 31)) !== null;
    expect(occursIn2026).toBe(true); // FAILS: skipped for 3 straight years
  });

  test('monthly on the 31st skips short months (documented iOS semantics)', () => {
    const r = rem({ date: '2026-01-31', recurrence: { type: 'monthly' } });
    expect(firstOccurrenceInRange(r, new Date(2026, 1, 1), new Date(2026, 1, 28))).toBeNull();
    expect(firstOccurrenceInRange(r, new Date(2026, 2, 1), new Date(2026, 2, 31))).toBe('2026-03-31');
  });

  test('Feb 30 base date rolls over instead of crashing (documented)', () => {
    const r = rem({ date: '2026-02-30' });
    expect(firstOccurrenceInRange(r, new Date(2026, 2, 1), new Date(2026, 2, 7))).toBe('2026-03-02');
  });

  test('BUG: parseDayKey maps years 0–99 into the 1900s (boundary-date corruption)', () => {
    // new Date(y, m, d) treats 0 <= y <= 99 as 1900+y, so a persisted or
    // AI-normalized date like '0050-01-01' silently becomes 1950-01-01 and the
    // reminder occurs ~1900 years away from where it was stored.
    const { parseDayKey } = require('@/lib/reminderOccurrences');
    expect(parseDayKey('0050-01-01').getFullYear()).toBe(50); // FAILS: 1950
  });

  test('inverted / invalid ranges return null, never throw', () => {
    const r = rem({ recurrence: { type: 'daily' } });
    expect(firstOccurrenceInRange(r, new Date(2026, 6, 10), new Date(2026, 6, 1))).toBeNull();
    expect(firstOccurrenceInRange(r, new Date('garbage'), new Date(2026, 6, 1))).toBeNull();
  });
});
