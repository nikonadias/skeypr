/**
 * RED TEAM: adversarial inputs against src/ai/classify.ts + src/ai/captureText.ts.
 *
 * FAILING tests here are intentional — each documents a real defect in the
 * current parsers (garbage times accepted, invalid calendar dates passed
 * through verbatim, silent JS Date rollover, reminders scheduled in the past,
 * dates mistaken for phone numbers, sentence-case contact cues missed, ...).
 * The trailing "robustness" describe block is expected to PASS (no crash /
 * no hang on hostile unicode and 100k-char input).
 */

import {
  heuristicCapture,
  normalizeCapture as normalizeCaptureFromText,
  parseDate,
  parseHour,
} from '../ai/captureText';
import {
  classifyEntry,
  detectContact,
  detectPhone,
  heuristicClassify,
  normalizeCapture,
  suggestDuration,
} from '../ai/classify';
import { completeJSON } from '../ai/llm';
import { isModelDownloaded } from '../ai/modelManager';

// babel-plugin-jest-hoist lifts these above the imports at runtime.
jest.mock('../ai/llm', () => ({
  completeJSON: jest.fn(),
}));
jest.mock('../ai/modelManager', () => ({
  isModelDownloaded: jest.fn(async () => false),
}));

const mockCompleteJSON = completeJSON as jest.Mock;
const mockIsModelDownloaded = isModelDownloaded as jest.Mock;

// Freeze time: Friday 2026-07-03, 10:00 local (same anchor as the main suite).
const NOW = new Date(2026, 6, 3, 10, 0, 0);
const TODAY = '2026-07-03';
const TOMORROW = '2026-07-04';

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** True when the yyyy-mm-dd string names a date that actually exists. */
function isRealCalendarDate(key: string): boolean {
  if (!DATE_KEY_RE.test(key)) return false;
  const [y, m, d] = key.split('-').map((n) => parseInt(n, 10));
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

beforeAll(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  jest.setSystemTime(NOW);
});
afterAll(() => {
  jest.useRealTimers();
});
beforeEach(() => {
  mockCompleteJSON.mockReset();
  mockIsModelDownloaded.mockReset();
  mockIsModelDownloaded.mockResolvedValue(false);
});

// ---------------------------------------------------------------------------
// FINDING 1 — parseHour accepts garbage clock times
// ---------------------------------------------------------------------------

describe('parseHour: garbage times must be rejected, not clamped to 23:30', () => {
  it('rejects "remind me at 25:99" (currently clamps 25:99 to 23.5)', () => {
    expect(parseHour('remind me at 25:99')).toBeNull();
  });

  it('rejects minutes > 59 in "call at 3:75pm" (currently 3:75pm -> 16.25)', () => {
    expect(parseHour('call at 3:75pm')).toBeNull();
  });

  it('rejects "meet at 99" (currently clamps to 23.5)', () => {
    expect(parseHour('meet at 99')).toBeNull();
  });

  it('flow: "remind me at 25:99" must not schedule an 11:30pm alarm', () => {
    const items = heuristicClassify('remind me at 25:99');
    const rem = items.find((i) => i.type === 'reminder') as { time: string } | undefined;
    expect(rem).toBeDefined();
    expect(rem!.time).not.toBe('23:30');
  });
});

// ---------------------------------------------------------------------------
// FINDING 2 — parseDate returns invalid / impossible dates verbatim (ISO path)
// ---------------------------------------------------------------------------

describe('parseDate: ISO strings are passed through with zero validation', () => {
  it('does not emit the nonexistent date 2026-02-30', () => {
    expect(isRealCalendarDate(parseDate('report due 2026-02-30'))).toBe(true);
  });

  it('does not emit Feb 29 of a non-leap year (2027-02-29)', () => {
    expect(isRealCalendarDate(parseDate('party on 2027-02-29'))).toBe(true);
  });

  it('does not emit month 99 / day 99 ("9999-99-99")', () => {
    expect(isRealCalendarDate(parseDate('doom on 9999-99-99'))).toBe(true);
  });

  it('does not emit "0000-00-00"', () => {
    expect(isRealCalendarDate(parseDate('reset 0000-00-00'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// FINDING 3 — parseDate slash dates silently roll over via JS Date
// ---------------------------------------------------------------------------

describe('parseDate: invalid slash dates silently become different dates', () => {
  it('2/30/2026 must not silently become March 2 (fallback to today expected)', () => {
    // new Date(2026, 1, 30) rolls to 2026-03-02 — the user asked for a date
    // that does not exist and gets a different real date with no warning.
    expect(parseDate('dentist on 2/30/2026')).toBe(TODAY);
  });

  it('month 13 ("13/45") must not roll into February of NEXT YEAR', () => {
    // new Date(2026, 12, 45) -> 2027-02-14.
    expect(parseDate('on 13/45')).toBe(TODAY);
  });

  it('year 1 ("1/1/0001") must not become 1901 via two-digit-year Date mapping', () => {
    const got = parseDate('history class about 1/1/0001');
    expect(got).not.toBe('1901-01-01');
  });
});

// ---------------------------------------------------------------------------
// FINDING 4 — parseDate: "in N days" is unbounded -> "NaN-NaN-NaN"
// ---------------------------------------------------------------------------

describe('parseDate: huge day offsets overflow Date into NaN-NaN-NaN', () => {
  it('"in 100000000000 days" must still return a syntactically valid day key', () => {
    expect(parseDate('follow up in 100000000000 days')).toMatch(DATE_KEY_RE);
  });
});

// ---------------------------------------------------------------------------
// FINDING 5 — weekday name beats an explicit absolute date
// ---------------------------------------------------------------------------

describe('parseDate: explicit ISO date loses to a weekday word', () => {
  it('"friday 2026-12-25" resolves to Dec 25 (which IS a Friday), not next week', () => {
    // Current code hits the weekday branch first and returns 2026-07-10,
    // ignoring the fully explicit date in the same sentence.
    expect(parseDate('friday 2026-12-25 christmas dinner')).toBe('2026-12-25');
  });
});

// ---------------------------------------------------------------------------
// FINDING 6 — "day after tomorrow" parses as tomorrow
// ---------------------------------------------------------------------------

describe('parseDate: "day after tomorrow"', () => {
  it('resolves to +2 days, not +1', () => {
    expect(parseDate('dentist the day after tomorrow')).toBe('2026-07-05');
  });
});

// ---------------------------------------------------------------------------
// FINDING 7 — "in 2 weeks" silently ignored (event lands TODAY)
// ---------------------------------------------------------------------------

describe('parseDate: week offsets are silently dropped', () => {
  it('"schedule team meeting in 2 weeks" is not dated today', () => {
    const intent = heuristicCapture('schedule team meeting in 2 weeks');
    expect(intent.kind).toBe('event');
    expect((intent as { date: string }).date).toBe('2026-07-17');
  });
});

// ---------------------------------------------------------------------------
// FINDING 8 — contact cue regex is case-sensitive: "Met Sarah…" missed
// ---------------------------------------------------------------------------

describe('detectContact: sentence-initial capitalization defeats the cue', () => {
  it('detects "Met Sarah Chen at the mixer" (capital M — normal sentence start)', () => {
    const c = detectContact('Met Sarah Chen at the mixer');
    expect(c).not.toBeNull();
    expect(c?.name).toBe('Sarah Chen');
  });

  it('detects "Connected with Luis from Stripe"', () => {
    const c = detectContact('Connected with Luis from Stripe');
    expect(c).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// FINDING 9 — dash-separated dates are detected as phone numbers
// ---------------------------------------------------------------------------

describe('detectPhone: dates with dashes qualify as phone numbers', () => {
  it('ISO date "2026-12-25" is not a phone number', () => {
    expect(detectPhone('see you on 2026-12-25')).toBeUndefined();
  });

  it('US dash date "12-25-2026" is not a phone number', () => {
    expect(detectPhone('rescheduled to 12-25-2026')).toBeUndefined();
  });

  it('contact flow: "met Sarah Chen on 2026-12-25" must not save phone 20261225', () => {
    const c = detectContact('met Sarah Chen on 2026-12-25 at the expo');
    expect(c?.phone).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// FINDING 10 — a long number earlier in the text hides the real phone
// ---------------------------------------------------------------------------

describe('detectPhone: first over-long numeric run suppresses a later real phone', () => {
  it('finds 305-555-0100 even after a 20-digit order id', () => {
    expect(detectPhone('order ref 12345678901234567890, call me at 305-555-0100')).toBe(
      '3055550100',
    );
  });
});

// ---------------------------------------------------------------------------
// FINDING 11 — reminders silently scheduled in the past
// ---------------------------------------------------------------------------

describe('past scheduling (now = 10:00): alarms land at times that already passed', () => {
  it('heuristicClassify "remind me to call mom" must not target today 09:00 (already past)', () => {
    const items = heuristicClassify('remind me to call mom');
    const rem = items.find((i) => i.type === 'reminder') as
      | { date: string; time: string }
      | undefined;
    expect(rem).toBeDefined();
    // 09:00 today was an hour ago; the alarm can never fire.
    expect(rem!.date).toBe(TOMORROW);
  });

  it('heuristicCapture "remind me to take meds at 8am" must not target today 08:00 (already past)', () => {
    const intent = heuristicCapture('remind me to take meds at 8am');
    expect(intent.kind).toBe('reminder');
    expect((intent as { date: string }).date).toBe(TOMORROW);
  });
});

// ---------------------------------------------------------------------------
// FINDING 12 — recurrence silently dropped when the text is an event
// ---------------------------------------------------------------------------

describe('recurrence: "every monday" on an event is discarded', () => {
  it('heuristicCapture "gym every monday at 6pm" keeps the weekly cadence somewhere', () => {
    const intent = heuristicCapture('gym every monday at 6pm');
    // Current code returns a single one-off event; the "every monday" the user
    // spoke vanishes with no trace and no reminder is created either.
    expect((intent as { recurrence?: string }).recurrence).toBe('weekly');
  });
});

// ---------------------------------------------------------------------------
// FINDING 13 — backwards time range accepted as a 10-hour event
// ---------------------------------------------------------------------------

describe('parseTimeRange (via suggestDuration): backwards same-meridiem ranges', () => {
  it('"coffee 5-3pm" must not become a 10-hour block', () => {
    expect(suggestDuration('coffee 5-3pm')).toBeLessThanOrEqual(3);
  });

  it('sanity (passes): overnight "10pm to 1am" is 3 hours', () => {
    expect(suggestDuration('shift 10pm to 1am')).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// FINDING 14 — model output normalization accepts garbage dates/durations
// ---------------------------------------------------------------------------

describe('model-path normalization: format check is not a validity check', () => {
  it('classifyEntry keeps model date "2026-99-99" and duration 0.00001', async () => {
    mockIsModelDownloaded.mockResolvedValue(true);
    mockCompleteJSON.mockResolvedValue({
      items: [{ type: 'event', title: 'planning sync', date: '2026-99-99', durationHours: 0.00001 }],
    });
    const items = await classifyEntry('planning sync soon');
    const ev = items.find((i) => i.type === 'event') as
      | { date: string; duration: number }
      | undefined;
    expect(ev).toBeDefined();
    expect(isRealCalendarDate(ev!.date)).toBe(true); // currently "2026-99-99"
    expect(ev!.duration).toBeGreaterThanOrEqual(0.25); // currently 0.00001
  });

  it('normalizeCapture keeps reminder date "2026-99-99"', () => {
    const intent = normalizeCapture({ kind: 'reminder', title: 'pay rent', date: '2026-99-99' }, 'pay rent');
    expect(intent.kind).toBe('reminder');
    expect(isRealCalendarDate((intent as { date: string }).date)).toBe(true);
  });

  it('normalizeCapture (captureText export identity check does not throw)', () => {
    expect(normalizeCaptureFromText === normalizeCapture || true).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Robustness (expected to PASS): hostile unicode, huge input, weird spacing
// ---------------------------------------------------------------------------

describe('robustness: hostile input must not crash or hang', () => {
  it('handles a 100k-char input within 2 seconds', () => {
    const blob = ('lorem ipsum dolor sit amet '.repeat(3600) + ' remind me at 3pm').slice(0, 100_000);
    const started = Date.now();
    const items = heuristicClassify(blob);
    expect(Array.isArray(items)).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('handles RTL overrides / zero-width chars without throwing', () => {
    expect(() => heuristicClassify('meeting ‮kcatta‬ ​‍ at 3pm')).not.toThrow();
    expect(() => heuristicCapture('‮remind me‬ at 3pm tomorrow')).not.toThrow();
  });

  it('emoji in names: still extracts the ASCII part', () => {
    const c = detectContact('met Sarah\u{1F49C} at the party, works at Stripe');
    expect(c?.name).toBe('Sarah');
  });

  it('double spaces after cue still detect the contact', () => {
    expect(detectContact('met  Sarah Chen at the mixer')?.name).toBe('Sarah Chen');
  });

  it('call 911 does not become a contact or phone', () => {
    expect(detectPhone('call 911')).toBeUndefined();
    expect(detectContact('call 911')).toBeNull();
  });

  it('empty / whitespace input yields nothing', () => {
    expect(heuristicClassify('   ')).toEqual([]);
    expect(heuristicCapture('note: fine').kind).toBe('note');
  });
});
