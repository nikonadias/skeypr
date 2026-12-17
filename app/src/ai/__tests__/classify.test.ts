/**
 * Pure-logic tests for the voice-capture classification pipeline. Every path
 * under test is deterministic TypeScript; the one mock is AsyncStorage, pulled
 * in transitively because the cloud classifier now checks stored AI consent
 * before it sends anything.
 */

import { dayKey } from '@/lib/calendarUtils';

import {
  cleanTitle,
  describeCapture,
  heuristicCapture,
  parseDate,
  parseDurationHours,
  parseHour,
  parseRecurrence,
} from '../captureText';
import {
  classifyCapture,
  detectContact,
  detectPhone,
  heuristicClassify,
  heuristicClassifyMulti,
  normalizeCapture,
  splitEntrySegments,
} from '../classify';
// Freeze time: Friday 2026-07-03, 10:00 local.
const NOW = new Date(2026, 6, 3, 10, 0, 0);
const TODAY = '2026-07-03';
const TOMORROW = '2026-07-04';

beforeAll(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  jest.setSystemTime(NOW);
});
afterAll(() => {
  jest.useRealTimers();
});
// ---------------------------------------------------------------------------
// Date / time / duration parsing
// ---------------------------------------------------------------------------

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

describe('parseDate', () => {
  it('defaults to today', () => {
    expect(parseDate('buy milk')).toBe(TODAY);
  });
  it('resolves tomorrow / today / tonight', () => {
    expect(parseDate('call mom tomorrow')).toBe(TOMORROW);
    expect(parseDate('gym today')).toBe(TODAY);
    expect(parseDate('movie tonight')).toBe(TODAY);
  });
  it('resolves a named weekday to the upcoming one', () => {
    // NOW is a Friday; "tuesday" = next Tuesday, Jul 7.
    expect(parseDate('dentist on tuesday')).toBe('2026-07-07');
    // Saying the current weekday means NEXT week's, not today.
    expect(parseDate('party on friday')).toBe('2026-07-10');
  });
  it('resolves "in N days"', () => {
    expect(parseDate('renew passport in 3 days')).toBe('2026-07-06');
  });
  it('parses explicit dates', () => {
    expect(parseDate('trip on 2026-12-25')).toBe('2026-12-25');
    expect(parseDate('trip on 12/25')).toBe('2026-12-25');
  });

  // NOW is Friday 2026-07-03 for all of these.
  it('"later this month" lands ~two weeks out, not today', () => {
    expect(parseDate('remind me later this month to renew the lease')).toBe('2026-07-17');
  });
  it('"end of the month" is the last day of the month', () => {
    expect(parseDate('invoice at the end of the month')).toBe('2026-07-31');
    expect(parseDate('end of month report')).toBe('2026-07-31');
  });
  it('"next month" is the same day next month', () => {
    expect(parseDate('remind me next month about the car')).toBe('2026-08-03');
  });
  it('bare "next week" is Monday of next week', () => {
    expect(parseDate('follow up next week')).toBe('2026-07-06');
  });
  it('"in N weeks/months" and word counts', () => {
    expect(parseDate('check in in two weeks')).toBe('2026-07-17');
    expect(parseDate('renew in a couple of weeks')).toBe('2026-07-17');
    expect(parseDate('review in a month')).toBe('2026-08-03');
    expect(parseDate('plan in 10 days')).toBe('2026-07-13');
  });
  it('weekend phrases', () => {
    expect(parseDate('bbq this weekend')).toBe('2026-07-04');
    expect(parseDate('trip next weekend')).toBe('2026-07-11');
  });
  it('"later this week" heads for the end of the week', () => {
    // Friday already → Sunday.
    expect(parseDate('circle back later this week')).toBe('2026-07-05');
  });
  it('a concrete day beats a vague phrase in the same sentence', () => {
    expect(parseDate('later this month, on the 23rd')).toBe('2026-07-23');
  });
});

describe('parseHour', () => {
  it('parses am/pm, 24h, noon, midnight', () => {
    expect(parseHour('at 3pm')).toBe(15);
    expect(parseHour('at 3:30 pm')).toBe(15.5);
    expect(parseHour('at 15:00')).toBe(15);
    expect(parseHour('meet at noon')).toBe(12);
    expect(parseHour('leave at midnight')).toBe(0);
  });
  it('biases bare small "at N" toward evening with an evening cue', () => {
    expect(parseHour('dinner tonight at 7')).toBe(19);
  });
  it('returns null when no time is present', () => {
    expect(parseHour('buy milk')).toBeNull();
  });
});

describe('parseDurationHours', () => {
  it('parses hour and minute durations', () => {
    expect(parseDurationHours('meeting for 2 hours')).toBe(2);
    expect(parseDurationHours('block for 90 minutes')).toBe(1.5);
    expect(parseDurationHours('for 30 minutes')).toBe(0.5);
    expect(parseDurationHours('for an hour')).toBe(1);
    expect(parseDurationHours('for two hours')).toBe(2);
  });
  it('returns null when no duration is spoken', () => {
    expect(parseDurationHours('dentist at 3pm')).toBeNull();
  });
});

describe('cleanTitle', () => {
  it('strips reminder lead-ins and time noise', () => {
    expect(cleanTitle('remind me to call mom tomorrow at 5pm')).toBe('call mom');
    expect(cleanTitle("don't forget to pay rent on friday")).toBe('pay rent');
  });
  it('strips scheduling lead-ins and durations', () => {
    expect(cleanTitle('schedule a dentist appointment on tuesday at 3pm for 2 hours')).toBe(
      'dentist appointment',
    );
  });
  it('strips task lead-ins', () => {
    expect(cleanTitle('i need to buy groceries')).toBe('buy groceries');
    expect(cleanTitle('add a task to submit the report')).toBe('submit the report');
  });
});

// ---------------------------------------------------------------------------
// heuristicCapture — the deterministic fallback classifier
// ---------------------------------------------------------------------------

describe('heuristicCapture', () => {
  it('"remind me" → reminder with resolved date + time', () => {
    const intent = heuristicCapture('remind me to call mom tomorrow at 5pm');
    expect(intent).toEqual({
      kind: 'reminder',
      title: 'call mom',
      date: TOMORROW,
      time: '17:00',
    });
  });

  it('reminder without a time defaults to 09:00', () => {
    const intent = heuristicCapture('remind me to water the plants tomorrow');
    expect(intent).toMatchObject({ kind: 'reminder', date: TOMORROW, time: '09:00' });
  });

  it('reminder with neither date nor time lands on the NEXT 09:00, not a past one', () => {
    // NOW is 10:00 — today's 09:00 is already gone, so default to tomorrow.
    const intent = heuristicCapture('remind me to take out the trash');
    expect(intent).toMatchObject({ kind: 'reminder', date: TOMORROW, time: '09:00' });
  });

  it('"schedule" → event with start time and duration', () => {
    const intent = heuristicCapture('schedule a dentist appointment on tuesday at 3pm for 2 hours');
    expect(intent).toEqual({
      kind: 'event',
      title: 'dentist appointment',
      date: '2026-07-07',
      startTime: 15,
      duration: 2,
    });
  });

  it('a bare clock time reads as an event', () => {
    const intent = heuristicCapture('haircut at 3pm tomorrow');
    expect(intent).toMatchObject({ kind: 'event', date: TOMORROW, startTime: 15, duration: 1 });
  });

  it('action verbs without a time → task (no alarm time)', () => {
    const intent = heuristicCapture('i need to buy groceries');
    expect(intent).toEqual({ kind: 'task', title: 'buy groceries', date: TODAY, time: undefined });
  });

  it('a dated task keeps its date', () => {
    const intent = heuristicCapture('need to submit the report tomorrow');
    expect(intent).toMatchObject({ kind: 'task', date: TOMORROW });
  });

  it('plain feelings/thoughts → note with the full text preserved', () => {
    const text = "i'm feeling pretty tired today, long week";
    expect(heuristicCapture(text)).toEqual({ kind: 'note', content: text });
  });

  it('unclassifiable speech falls back to a note (never lose a capture)', () => {
    const text = 'lorem ipsum dolor sit amet';
    expect(heuristicCapture(text)).toEqual({ kind: 'note', content: text });
  });

  it('journal cues beat event/task cues ("i think" + verb)', () => {
    const text = 'thinking about whether to buy a new bike';
    expect(heuristicCapture(text).kind).toBe('note');
  });

  it('"remind me" wins over event nouns', () => {
    const intent = heuristicCapture('remind me about the meeting tomorrow at 9am');
    expect(intent.kind).toBe('reminder');
  });
});

// ---------------------------------------------------------------------------
// classifyCapture — deterministic capture pipeline
// ---------------------------------------------------------------------------

describe('classifyCapture', () => {
  it('returns null for empty input', async () => {
    expect(await classifyCapture('')).toBeNull();
    expect(await classifyCapture('   ')).toBeNull();
  });

  it('parses a spoken reminder deterministically', async () => {
    const result = await classifyCapture('remind me to call mom tomorrow at 5pm');
    expect(result?.source).toBe('heuristic');
    expect(result?.intent.kind).toBe('reminder');
  });

  it('never loses a capture: anything unparseable still becomes a note', async () => {
    const text = 'aubergine thoughts about nothing in particular';
    const result = await classifyCapture(text);
    expect(result?.intent).toEqual({ kind: 'note', content: text });
  });
});

// ---------------------------------------------------------------------------
// normalizeCapture — coercing raw model JSON into a valid intent
// ---------------------------------------------------------------------------

describe('normalizeCapture', () => {
  const src = 'remind me to call mom tomorrow at 5pm';

  it('fills a missing/invalid date from the source text', () => {
    const intent = normalizeCapture({ kind: 'reminder', title: 'call mom', date: 'someday' }, src);
    expect(intent).toMatchObject({ kind: 'reminder', date: TOMORROW, time: '17:00' });
  });

  it('fills a missing title deterministically', () => {
    const intent = normalizeCapture({ kind: 'reminder' }, src);
    expect(intent).toMatchObject({ kind: 'reminder', title: 'call mom' });
  });

  it('unknown kind demotes to a note carrying the source text', () => {
    expect(normalizeCapture({ kind: 'banana' }, 'hello there')).toEqual({
      kind: 'note',
      content: 'hello there',
    });
  });

  it('clamps nonsense durations to the default', () => {
    const intent = normalizeCapture({ kind: 'event', title: 'X', durationHours: -3 }, 'x at 2pm');
    expect(intent).toMatchObject({ kind: 'event', duration: 1 });
  });

  it('tasks keep an optional time; none invented', () => {
    const intent = normalizeCapture({ kind: 'task', title: 'buy milk' }, 'buy milk');
    expect(intent).toMatchObject({ kind: 'task', time: undefined, date: TODAY });
  });

  it('a dateless, timeless reminder defaults to the NEXT 09:00 (never in the past)', () => {
    // NOW is 10:00 — today's 09:00 already passed, so the default is tomorrow.
    const intent = normalizeCapture({ kind: 'reminder' }, 'remind me to take out the trash');
    expect(intent).toMatchObject({ kind: 'reminder', date: TOMORROW, time: '09:00' });
  });
});

// ---------------------------------------------------------------------------
// describeCapture + regression guard for the existing multi-item classifier
// ---------------------------------------------------------------------------

describe('describeCapture', () => {
  it('renders one line per kind', () => {
    expect(
      describeCapture({ kind: 'event', title: 'Dentist', date: TODAY, startTime: 15, duration: 1 }),
    ).toBe(`Event · Dentist · ${TODAY} 15:00`);
    expect(describeCapture({ kind: 'reminder', title: 'Call mom', date: TODAY, time: '17:00' })).toBe(
      `Reminder · Call mom · ${TODAY} 17:00`,
    );
    expect(describeCapture({ kind: 'task', title: 'Buy milk', date: TODAY })).toBe('Task · Buy milk');
    expect(describeCapture({ kind: 'note', content: 'hi' })).toBe('Note saved to your journal');
  });
});

describe('heuristicClassify (existing Add-tab flow still works)', () => {
  it('still detects a reminder line', () => {
    const items = heuristicClassify('remind me to pay rent tomorrow at 9am');
    expect(items.some((i) => i.type === 'reminder')).toBe(true);
  });
  it('still falls back to ramble for plain thoughts', () => {
    const items = heuristicClassify('grateful for a quiet morning');
    expect(items).toEqual([{ type: 'ramble', content: 'grateful for a quiet morning' }]);
  });
  it('dayKey sanity under fake timers', () => {
    expect(dayKey(new Date())).toBe(TODAY);
  });
});

// ---------------------------------------------------------------------------
// Multi-entry statements — one line, several items, each with its own date
// ---------------------------------------------------------------------------

describe('splitEntrySegments', () => {
  it('splits on "and also" when both sides stand alone', () => {
    expect(splitEntrySegments('remind me to call John tomorrow and also pay rent on the 15th')).toEqual([
      'remind me to call John tomorrow',
      'pay rent on the 15th',
    ]);
  });
  it('keeps a compound object together ("milk and eggs")', () => {
    expect(splitEntrySegments('buy milk and eggs')).toEqual(['buy milk and eggs']);
  });
  it('never splits journal-style text', () => {
    expect(splitEntrySegments('tired and grateful and thinking about the week')).toEqual([
      'tired and grateful and thinking about the week',
    ]);
  });
  it('splits sentences when each stands alone', () => {
    expect(splitEntrySegments('Dentist on tuesday at 3pm. Remind me to renew the lease next month.')).toEqual([
      'Dentist on tuesday at 3pm',
      'Remind me to renew the lease next month',
    ]);
  });
  it('a dangling date fragment is merged back, not made an item', () => {
    expect(splitEntrySegments('remind me to call mom and dad tomorrow')).toEqual([
      'remind me to call mom and dad tomorrow',
    ]);
  });
});

describe('heuristicClassifyMulti', () => {
  it('two reminders from one statement, each with its own date', () => {
    const items = heuristicClassifyMulti(
      'remind me to call John tomorrow and also pay rent on the 15th',
    );
    const reminders = items.filter((i) => i.type === 'reminder');
    expect(reminders).toHaveLength(2);
    expect(reminders[0]).toMatchObject({ title: 'call John', date: TOMORROW });
    expect(reminders[1]).toMatchObject({ title: 'pay rent', date: '2026-07-15' });
  });
  it('event + reminder mix from one statement', () => {
    const items = heuristicClassifyMulti(
      'schedule dinner with Ana on tuesday at 7pm and remind me to send the invoice next week',
    );
    expect(items.some((i) => i.type === 'event' && i.date === '2026-07-07')).toBe(true);
    expect(items.some((i) => i.type === 'reminder' && i.date === '2026-07-06')).toBe(true);
  });
  it('a leading "remind me" carries into later cue-less segments', () => {
    const items = heuristicClassifyMulti(
      'remind me to water the plants tomorrow and also feed the fish in two weeks',
    );
    const reminders = items.filter((i) => i.type === 'reminder');
    expect(reminders).toHaveLength(2);
    expect(reminders[1]).toMatchObject({ date: '2026-07-17' });
    expect(items.some((i) => i.type === 'ramble')).toBe(false);
  });
  it('single-item statements are untouched', () => {
    expect(heuristicClassifyMulti('grateful for a quiet morning')).toEqual([
      { type: 'ramble', content: 'grateful for a quiet morning' },
    ]);
  });
});

describe('vague dates end-to-end (the "later this month → next day" bug)', () => {
  it('heuristicCapture "remind me later this month" is ~two weeks out at 09:00', () => {
    const intent = heuristicCapture('remind me later this month to follow up with the vendor');
    expect(intent).toMatchObject({ kind: 'reminder', date: '2026-07-17', time: '09:00' });
    if (intent.kind === 'reminder') expect(intent.title).toBe('follow up with the vendor');
  });
  it('heuristicClassify "remind me next week" is Monday, not today', () => {
    const items = heuristicClassify('remind me next week to check the mail');
    expect(items[0]).toMatchObject({ type: 'reminder', date: '2026-07-06' });
  });
});

describe('detectContact (networking capture)', () => {
  it('picks up a met-name cue with a company after the name', () => {
    const c = detectContact('met Sarah Chen from Stripe at the fintech mixer');
    expect(c).toMatchObject({ type: 'contact', name: 'Sarah Chen', company: 'Stripe' });
  });
  it('works without a company', () => {
    expect(detectContact('just met Luis at the gym')?.name).toBe('Luis');
  });
  it('supports the Spanish cue', () => {
    expect(detectContact('conocí a María López de Bancolombia')?.name).toBe('María López');
  });
  it('ignores "met with the team" (no capitalized name)', () => {
    expect(detectContact('met with the team about roadmap')).toBeNull();
  });
  it('flows through heuristicClassify as a contact item', () => {
    const items = heuristicClassify('connected with Ana Ruiz from Nubank at the conference');
    expect(items.some((i) => i.type === 'contact' && i.name === 'Ana Ruiz')).toBe(true);
  });
  it('captures a phone number and email with the contact', () => {
    const c = detectContact('met Sarah Chen from Stripe, her number is 305-555-0100 and email sarah@stripe.com');
    expect(c?.phone).toBe('3055550100');
    expect(c?.email).toBe('sarah@stripe.com');
  });
});

describe('detectPhone', () => {
  it('normalizes formatted US numbers', () => {
    expect(detectPhone('call me at (415) 555-0100')).toBe('4155550100');
  });
  it('keeps a leading + for international numbers', () => {
    expect(detectPhone('mi número es +52 55 1234 5678')).toBe('+525512345678');
  });
  it('does not read dates as phone numbers', () => {
    expect(detectPhone('dinner on 12/25')).toBeUndefined();
  });
});

describe('recurrence parsing (monthly reminder bug)', () => {
  it('parses monthly cues in English and Spanish', () => {
    expect(parseRecurrence('remind me every month on the same date')).toBe('monthly');
    expect(parseRecurrence('pay rent monthly')).toBe('monthly');
    expect(parseRecurrence('recuérdame cada mes')).toBe('monthly');
  });
  it('keeps every-other-week distinct from weekly', () => {
    expect(parseRecurrence('every other week')).toBe('bi-weekly');
    expect(parseRecurrence('every week')).toBe('weekly');
  });
  it('heuristicClassify emits a recurring reminder for "every month on the 15th"', () => {
    const items = heuristicClassify('remind me to pay rent every month on the 15th');
    const rem = items.find((i) => i.type === 'reminder');
    expect(rem && rem.type === 'reminder' && rem.recurrence).toBe('monthly');
    expect(rem && rem.type === 'reminder' && rem.date.endsWith('-15')).toBe(true);
  });
  it('a bare repeat phrase with no reminder verb still becomes a reminder', () => {
    const items = heuristicClassify('water the plants every week');
    expect(items.some((i) => i.type === 'reminder' && i.recurrence === 'weekly')).toBe(true);
  });
});
