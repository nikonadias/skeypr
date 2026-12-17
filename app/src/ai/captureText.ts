import { dayKey } from '@/lib/calendarUtils';
import type { ReminderRecurrence } from '@/lib/types';

import { expandShorthand, isEditRequest } from './shorthand';

/**
 * Deterministic text-parsing for the voice-capture pipeline. Pure functions only —
 * no model, no native modules — so a capture can ALWAYS be classified even when the
 * on-device LLM isn't downloaded, and everything here is unit-testable.
 *
 * A capture resolves to exactly ONE intent (unlike the Add tab's multi-item
 * `classifyEntry`): a spoken thought becomes the single most likely object, and the
 * confirmation UI gives the user an immediate undo if the guess is wrong. Anything
 * that doesn't confidently match a task/event/reminder becomes a journal note —
 * capture-first, never lose the words.
 */

/** Repeat cadence parsed from phrases like "every month on the 15th". */
export type RecurrenceType = ReminderRecurrence['type'];

/** Fields shared by every scheduled reminder, however it was phrased. */
export interface RepeatFields {
  recurrence?: RecurrenceType;
  /** Interval cadences ("every 5 minutes") carry their own size and unit. */
  customInterval?: number;
  customUnit?: 'minutes' | 'hours';
  /** ISO datetime the repeat stops at. Always present for a sub-hourly cadence. */
  until?: string;
  /** 0=Sun…6=Sat, for a weekly repeat landing on several days. */
  weekdays?: number[];
  tone?: 'alarm';
}

export type CaptureIntent =
  | {
      kind: 'event';
      title: string;
      date: string;
      startTime: number;
      duration: number;
      notes?: string;
      /** "gym mon wed fri" — one event per named day, not one on the first. */
      weekdays?: number[];
    }
  | ({ kind: 'reminder'; title: string; date: string; time: string; notes?: string } & RepeatFields)
  | { kind: 'task'; title: string; date: string; time?: string; notes?: string; recurrence?: RecurrenceType }
  /**
   * Someone you met. Reachable from voice as of 2026-09-12 — it was typed-only
   * before, so "met Dana at the expo" spoken into the mic became a journal note.
   *
   * `list` names the contact list to file them under, created if it does not
   * exist. Without it the capture lands in the default networking list; with it,
   * "add Dana to my investors list" works, which it could not when the target
   * list was a hard-coded string.
   *
   * `followUpDate` (YYYY-MM-DD) schedules a real follow-up reminder alongside
   * the contact, because "follow up Tuesday" is the half of the sentence that
   * actually has a deadline in it.
   */
  | {
      kind: 'contact';
      name: string;
      company?: string;
      phone?: string;
      email?: string;
      note?: string;
      list?: string;
      followUpDate?: string;
    }
  | { kind: 'note'; content: string };

export type CaptureKind = CaptureIntent['kind'];

// ---------------------------------------------------------------------------
// Date / time / duration parsing (relative phrases -> absolute values)
// ---------------------------------------------------------------------------

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** Word → count for small spoken quantities ("in two weeks"). */
const COUNT_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  couple: 2, 'couple of': 2, few: 3, 'few of': 3,
};

/** Last calendar day of the month containing `d`. */
function endOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth() + 1, 0);
}

/** `d` plus `n` months, day-of-month clamped (Jan 31 + 1mo → Feb 28, not Mar 3). */
function addMonthsClamped(d: Date, n: number): Date {
  const target = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const day = Math.min(d.getDate(), endOfMonth(target).getDate());
  target.setDate(day);
  return target;
}

/** Resolve a date phrase in `text` to a yyyy-mm-dd, defaulting to today. */
export function parseDate(text: string): string {
  const t = text.toLowerCase();
  const now = new Date();

  if (/\btomorrow\b/.test(t)) {
    now.setDate(now.getDate() + 1);
    return dayKey(now);
  }
  if (/\b(today|tonight|this (morning|afternoon|evening))\b/.test(t)) return dayKey(now);

  // "next monday", "on friday", "this tuesday"
  const wd = WEEKDAYS.findIndex((d) => new RegExp(`\\b${d}s?\\b`).test(t));
  if (wd >= 0) {
    const isNext = /\bnext\b/.test(t);
    const cur = now.getDay();
    let delta = (wd - cur + 7) % 7;
    if (delta === 0) delta = 7; // a named weekday means the upcoming one, not today
    if (isNext && delta <= 7) delta += 0; // "next" already lands on the upcoming week
    now.setDate(now.getDate() + delta);
    return dayKey(now);
  }

  // "in 3 days"
  const inDays = t.match(/\bin (\d+) days?\b/);
  if (inDays) {
    now.setDate(now.getDate() + parseInt(inDays[1], 10));
    return dayKey(now);
  }

  // "on the 15th" / "every month on the 3rd" → the NEXT occurrence of that
  // day-of-month (today counts; roll into next month when it already passed).
  const dom = t.match(/\bthe (\d{1,2})(?:st|nd|rd|th)\b/);
  if (dom) {
    const day = parseInt(dom[1], 10);
    if (day >= 1 && day <= 31) {
      const d = new Date(now.getFullYear(), now.getMonth(), day);
      if (d.getDate() === day && d >= new Date(now.getFullYear(), now.getMonth(), now.getDate())) return dayKey(d);
      // Passed already (or invalid like Feb 30): first month ahead that has the day.
      for (let add = 1; add <= 12; add++) {
        const n = new Date(now.getFullYear(), now.getMonth() + add, day);
        if (n.getDate() === day) return dayKey(n);
      }
    }
  }

  // Explicit "2026-06-30" — validated: an impossible date (Feb 30, month 99)
  // must fall back to today, not silently roll over to a different real day.
  const iso = t.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) {
    const key = validDayKey(+iso[1], +iso[2], +iso[3]);
    if (key) return key;
  }
  // "12/25" or "12/25/2026" (US m/d)
  const slash = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (slash) {
    const month = parseInt(slash[1], 10);
    const day = parseInt(slash[2], 10);
    const year = slash[3] ? parseInt(slash[3].length === 2 ? `20${slash[3]}` : slash[3], 10) : now.getFullYear();
    const key = validDayKey(year, month, day);
    if (key) return key;
  }

  // --- Vague forward-looking phrases (checked LAST so a concrete date wins).
  // These used to fall through to "today", which turned "remind me later this
  // month" into a next-morning alarm.

  // "in a week", "in two weeks", "in a couple of weeks", "in 3 months"
  const inSpan = t.match(
    /\bin (a couple(?: of)?|a few(?: of)?|an?|one|two|three|four|five|six|\d+) (day|week|month)s?\b/,
  );
  if (inSpan) {
    const word = inSpan[1].replace(/^a couple( of)?$/, 'couple').replace(/^a few( of)?$/, 'few');
    const n = COUNT_WORDS[word] ?? parseInt(word, 10);
    if (Number.isFinite(n) && n >= 1 && n <= 60) {
      if (inSpan[2] === 'day') now.setDate(now.getDate() + n);
      else if (inSpan[2] === 'week') now.setDate(now.getDate() + n * 7);
      else return dayKey(addMonthsClamped(now, Math.min(n, 24)));
      return dayKey(now);
    }
  }

  // "end of the month" → the month's last day; "later this month" → about two
  // weeks out, capped at the month's last day.
  if (/\b(end of (the |this )?month|fin de(l)? mes)\b/.test(t)) return dayKey(endOfMonth(now));
  if (/\b(later (this|in the) month|más adelante este mes)\b/.test(t)) {
    const eom = endOfMonth(now);
    const twoWeeks = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 14);
    return dayKey(twoWeeks <= eom ? twoWeeks : eom);
  }

  // "next month" → same day next month (clamped); "el mes que viene".
  if (/\b(next month|el (mes que viene|pr[oó]ximo mes))\b/.test(t)) {
    return dayKey(addMonthsClamped(now, 1));
  }

  // "later this week" / "end of the week" → this week's Friday, or Sunday once
  // Friday has passed. "this weekend" → the upcoming Saturday (today if it IS
  // the weekend); "next weekend" → the Saturday after that.
  if (/\b(later (this|in the) week|end of (the |this )?week|fin de semana laboral)\b/.test(t)) {
    const day = now.getDay();
    const delta = day >= 5 || day === 0 ? ((7 - day) % 7 || 0) : 5 - day;
    now.setDate(now.getDate() + delta);
    return dayKey(now);
  }
  if (/\b(this weekend|este fin de semana)\b/.test(t)) {
    const day = now.getDay();
    if (day !== 6 && day !== 0) now.setDate(now.getDate() + ((6 - day + 7) % 7));
    return dayKey(now);
  }
  if (/\b(next weekend|el pr[oó]ximo fin de semana)\b/.test(t)) {
    const day = now.getDay();
    const toSat = day === 6 || day === 0 ? (day === 6 ? 7 : 6) : ((6 - day + 7) % 7) + 7;
    now.setDate(now.getDate() + toSat);
    return dayKey(now);
  }

  // Bare "next week" (no weekday named) → Monday of next week. Before this,
  // "remind me next week" counted as having a date (the word "next") yet
  // parsed to TODAY.
  if (/\b(next week|la (semana que viene|pr[oó]xima semana))\b/.test(t)) {
    now.setDate(now.getDate() + ((8 - now.getDay()) % 7 || 7));
    return dayKey(now);
  }

  return dayKey(now);
}

/** yyyy-mm-dd for (y,m,d) only if it is a REAL calendar date (components round-trip); else null. */
function validDayKey(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || year < 1000 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(2000, 0, 1);
  d.setFullYear(year, month - 1, day);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  return dayKey(d);
}

/**
 * True if the text names a date (concrete or vague-but-parseable, so we know a
 * default wasn't silently used). A bare "next" only counts when it names a
 * period — "for the next hour" is a duration, not a date, and reading it as one
 * used to suppress the next-09:00 fallback.
 */
export function hasExplicitDate(text: string): boolean {
  return /\b(today|tonight|tomorrow|this (morning|afternoon|evening)|next (week|month|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?|in \d+ days?|the \d{1,2}(st|nd|rd|th)|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|in (a couple( of)?|a few( of)?|an?|one|two|three|four|five|six|\d+) (day|week|month)s?|end of (the |this )?(week|month)|later (this|in the) (week|month)|this weekend|el (mes que viene|pr[oó]ximo mes)|la (semana que viene|pr[oó]xima semana)|fin de(l)? mes|este fin de semana)\b/i.test(
    text,
  );
}

/**
 * Repeat cadence in the text ("every month", "monthly", "every other week",
 * "cada mes"…), or null when the request is one-shot. Longer cadences are
 * matched first so "every other week" never reads as plain weekly.
 */
export function parseRecurrence(text: string): RecurrenceType | null {
  const t = text.toLowerCase();
  if (/\b(every year|yearly|annually|each year|cada año|anual(?:mente)?)\b/.test(t)) return 'yearly';
  if (/\b(every quarter|quarterly|cada trimestre|trimestral)\b/.test(t)) return 'quarterly';
  if (/\b(every month|monthly|once a month|each month|same (?:date|day) (?:each|every) month|of (?:the|each|every) month|cada mes|mensual(?:mente)?|todos los meses)\b/.test(t)) return 'monthly';
  if (/\b(every other week|every two weeks|every 2 weeks|bi-?weekly|cada dos semanas|quincenal)\b/.test(t)) return 'bi-weekly';
  if (/\b(every week|weekly|once a week|each week|cada semana|semanal(?:mente)?|todas las semanas|every (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)s)\b/.test(t)) return 'weekly';
  if (/\b(every day|daily|each day|every (?:morning|night|evening)|cada día|diario|todos los días|todas las (?:mañanas|noches))\b/.test(t)) return 'daily';
  return null;
}

/** Resolve a clock time -> decimal hour (0–23.5). Returns null if none found. */
export function parseHour(text: string): number | null {
  const t = text.toLowerCase();

  // "3pm", "3:30 pm", "at 3", "15:00", "noon", "midnight"
  if (/\bnoon\b/.test(t)) return 12;
  if (/\bmidnight\b/.test(t)) return 0;

  const ampm = t.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/);
  if (ampm) {
    const rawH = parseInt(ampm[1], 10);
    const min = ampm[2] ? parseInt(ampm[2], 10) : 0;
    // Reject impossible clock values ("3:75pm", "13pm") rather than clamping
    // them to 11:30pm — a silently-wrong alarm is worse than falling back.
    if (rawH >= 1 && rawH <= 12 && min <= 59) {
      let h = rawH % 12;
      if (ampm[3] === 'pm') h += 12;
      return h + min / 60;
    }
  }
  const h24 = t.match(/\b(\d{1,2}):(\d{2})\b/);
  if (h24) {
    const h = parseInt(h24[1], 10);
    const m = parseInt(h24[2], 10);
    // A leading zero ("03:30") is somebody writing the 24-hour clock on purpose.
    if (h <= 23 && m <= 59) return (h24[1].length === 2 ? h : bareHour(h, t)) + m / 60; // "25:99" → skip, not clamp
  }

  const at = t.match(/\bat (\d{1,2})\b/);
  if (at) {
    const h = parseInt(at[1], 10);
    if (h > 23) return null; // "meet at 99" → no time, not 23.5
    return Math.min(23.5, bareHour(h, t));
  }
  // A number straight after the day, the way people text it: "zoom fri 4",
  // "breakfast tomorrow 8". Not "the 20th", "10/20" or "in 2 days".
  const afterDay = t.match(
    /\b(?:today|tomorrow|tonight|(?:mon|tues|wednes|thurs|fri|satur|sun)days?)\s+(\d{1,2})\b(?!\s*(?:[/:.-]\s*\d|st\b|nd\b|rd\b|th\b|days?\b|weeks?\b|months?\b|hours?\b|hrs?\b|minutes?\b|mins?\b|people\b|times\b|x\b|%))/,
  );
  if (afterDay) {
    const h = parseInt(afterDay[1], 10);
    if (h >= 1 && h <= 12) return bareHour(h, t);
  }
  return null;
}

/**
 * "in 2 hours", "in 20 minutes", "in half an hour" — a moment measured from
 * now. Null when the phrase has none. Before this, "remind me in 2 hours to
 * check the oven" was a reminder for nine the next morning titled "in to check
 * the oven".
 */
export function parseRelativeMoment(text: string, now: Date = new Date()): Date | null {
  const m = text
    .toLowerCase()
    .match(/\bin\s+(half an|half a|an?|one|two|three|four|five|six|ten|fifteen|twenty|thirty|\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|min)\b/);
  if (!m) return null;
  const words: Record<string, number> = { 'half an': 0.5, 'half a': 0.5, a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, ten: 10, fifteen: 15, twenty: 20, thirty: 30 };
  const n = words[m[1]] ?? parseFloat(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const minutes = /^(?:h|hr|hour)/.test(m[2]) ? n * 60 : n;
  if (minutes > 72 * 60) return null;
  const at = new Date(now.getTime() + Math.round(minutes) * 60_000);
  at.setSeconds(0, 0);
  return at;
}

const MORNING_CUE_RE = /\b(morning|breakfast|wake|alarms?|sunrise|early|dawn|a\.m\.?|mañana|desayuno|despi[eé]rtame|alarma)\b/;
const EVENING_CUE_RE = /\b(evening|night|tonight|pm|dinner|drinks|happy hour|noche|cena)\b/;

/**
 * An hour with no am/pm, read the way a person means it. "Meeting at 3" is
 * three in the afternoon: nobody books 03:00, and before this every bare
 * "at 3" landed there. One to six is the afternoon unless the phrase says
 * morning (or is an alarm); seven to eleven is the morning unless it says
 * evening.
 */
function bareHour(h: number, lowered: string): number {
  if (h >= 1 && h <= 6) return MORNING_CUE_RE.test(lowered) ? h : h + 12;
  if (h >= 7 && h <= 11 && EVENING_CUE_RE.test(lowered)) return h + 12;
  return h;
}

/**
 * "tomorrow afternoon", "this evening" — a part of the day standing in for a
 * clock time. Null when the phrase names none. Callers use it only when there
 * is no real time: it sets the hour, never the kind of thing being made.
 */
export function parseDaypartHour(text: string): number | null {
  const t = text.toLowerCase();
  if (/\b(afternoon|after lunch|tarde)\b/.test(t)) return 14;
  if (/\b(evening|after work)\b/.test(t)) return 18;
  if (/\b(tonight|night|noche)\b/.test(t)) return 20;
  if (/\b(morning)\b/.test(t)) return 9;
  return null;
}

/**
 * Date of the next 09:00 (today if it is still ahead, otherwise tomorrow).
 * Used when a reminder names neither a date nor a time, so the default alarm
 * can always be scheduled instead of landing silently in the past.
 */
export function nextNineAmDate(now: Date = new Date()): string {
  const d = new Date(now.getTime());
  if (d.getHours() >= 9) d.setDate(d.getDate() + 1);
  return dayKey(d);
}

export function hourToHHMM(h: number): string {
  const hh = Math.floor(h);
  const mm = Math.round((h - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/** Parse a spoken duration ("for two hours", "for 45 minutes") -> hours, or null. */
export function parseDurationHours(text: string): number | null {
  const t = text.toLowerCase();
  if (/\bfor (half an hour|thirty minutes|30 minutes)\b/.test(t)) return 0.5;
  if (/\bfor an hour\b/.test(t)) return 1;
  const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
  const wh = t.match(/\bfor (one|two|three|four|five|six) hours?\b/);
  if (wh) return words[wh[1]];
  const h = t.match(/\bfor (\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/);
  if (h) return Math.min(24, Math.max(0.5, parseFloat(h[1])));
  const m = t.match(/\bfor (\d+)\s*(?:minutes?|mins?)\b/);
  if (m) return Math.min(24, Math.max(0.25, parseInt(m[1], 10) / 60));
  return null;
}

// ---------------------------------------------------------------------------
// Time ranges, interval cadences, bounds and weekday sets
// ---------------------------------------------------------------------------

/**
 * A time RANGE like "3-5pm", "from 2 to 4:30", "9am until noon" pins both the
 * start and the duration. "from 9 to 5" with no am/pm reads as a working day
 * (an end at or before the start rolls to the afternoon). Returns null when the
 * text has no range.
 */
export function parseTimeRange(text: string): { start: number; duration: number } | null {
  const t = text.toLowerCase().replace(/\bnoon\b/g, '12pm').replace(/\bmidnight\b/g, '12am');
  const m = t.match(
    /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|–|—|to|until|till|through)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/,
  );
  if (m) {
    const rawStart = parseInt(m[1], 10);
    const rawEnd = parseInt(m[4], 10);
    if (rawStart > 12 && m[3]) return null; // nonsense like "14pm"
    const endMer = m[6] as 'am' | 'pm';
    const startMer = (m[3] as 'am' | 'pm' | undefined) ?? endMer; // "3-5pm" → both pm
    const start = (rawStart % 12) + (startMer === 'pm' ? 12 : 0) + (m[2] ? parseInt(m[2], 10) / 60 : 0);
    let end = (rawEnd % 12) + (endMer === 'pm' ? 12 : 0) + (m[5] ? parseInt(m[5], 10) / 60 : 0);
    // "11am-2pm" style is already fine; wrap "10pm to 1am" past midnight.
    if (end <= start) end += end < start - 12 ? 24 : 12;
    const duration = Math.min(24, Math.max(0.5, end - start));
    return { start: Math.min(23.5, Math.max(0, start)), duration };
  }

  // Meridiem-less, so only trusted behind "from"/"between": "from 9 to 5".
  const bare = t.match(
    /\b(?:from|between|de|desde)\s+(\d{1,2})(?::(\d{2}))?\s*(?:to|until|till|thru|and|-|–|a|hasta)\s*(\d{1,2})(?::(\d{2}))?\b/,
  );
  // Or with nothing in front at all, when the phrase is plainly about a day:
  // "study saturday 2 to 4", "investors thursday 10-11:30". A dash needs no
  // such company unless it could be part of a phone number or a date.
  const loose =
    bare ??
    t.match(/(?<![\d\-–/.:])\b(\d{1,2})(?::(\d{2}))?\s*[-–]\s*(\d{1,2})(?::(\d{2}))?\b(?![\d\-–/.:]|\s*(?:days?|weeks?|months?|years?|people|times|x\b))/) ??
    (hasExplicitDate(t) ? t.match(/(?<![\d\-–/.:])\b(\d{1,2})(?::(\d{2}))?\s+to\s+(\d{1,2})(?::(\d{2}))?\b(?![\d\-–/.:]|\s*(?:days?|weeks?|months?|years?|people|times))/) : null);
  if (!loose) return null;
  if (!bare && (parseInt(loose[1], 10) > 12 || parseInt(loose[3], 10) > 12 || parseInt(loose[1], 10) === 0)) return null;
  let start = parseInt(loose[1], 10) + (loose[2] ? parseInt(loose[2], 10) / 60 : 0);
  let end = parseInt(loose[3], 10) + (loose[4] ? parseInt(loose[4], 10) / 60 : 0);
  if (start > 23 || end > 23) return null;
  if (end <= start) end += 12; // "9 to 5" is a working day, not a night shift
  if (end <= start) return null;
  // "from 1 to 3" is far more likely to be the afternoon than the small hours.
  if (start < 7 && end <= 12) {
    start += 12;
    end += 12;
  }
  return { start: Math.min(23.5, start), duration: Math.min(24, Math.max(0.5, end - start)) };
}

export interface IntervalSpec {
  every: number;
  unit: 'minutes' | 'hours';
}

/** Small spoken quantities, in both languages ("every five minutes", "cada quince minutos"). */
const SMALL_COUNTS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fortyfive: 45, sixty: 60, ninety: 90,
  un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9,
  diez: 10, doce: 12, quince: 15, veinte: 20, treinta: 30, cuarenta: 40, sesenta: 60, noventa: 90,
};

function countWord(raw: string | undefined, fallback = 1): number | null {
  if (raw === undefined) return fallback;
  const w = raw.toLowerCase().replace(/[\s-]/g, '');
  if (/^\d+$/.test(w)) return parseInt(w, 10);
  if (w === 'a' || w === 'an') return 1;
  return SMALL_COUNTS[w] ?? null;
}

/**
 * An interval cadence — "every 5 minutes", "every other hour", "cada media
 * hora" — or null. Named cadences (daily, weekly…) stay with parseRecurrence;
 * these are the ones that fan out as a dated series.
 */
export function parseInterval(text: string): IntervalSpec | null {
  const t = text.toLowerCase();
  if (/\b(?:every|each|cada)\s+(?:half\s+an?\s+hour|half[- ]hour|media\s+hora)\b/.test(t)) {
    return { every: 30, unit: 'minutes' };
  }
  if (/\b(?:every|each)\s+other\s+(?:hour|hr)\b/.test(t)) return { every: 2, unit: 'hours' };
  if (/\bhourly\b/.test(t)) return { every: 1, unit: 'hours' };
  const m = t.match(/\b(?:every|each|cada)\s+(?:(\d+|[a-z]+)\s+)?(minutes?|mins?|hours?|hrs?|minutos?|horas?)\b/);
  if (!m) return null;
  const every = countWord(m[1]);
  if (every === null || every <= 0) return null;
  const unit = /^(?:min|minuto)/.test(m[2]) ? 'minutes' : 'hours';
  return { every: Math.min(unit === 'minutes' ? 24 * 60 : 24 * 7, every), unit };
}

export interface UntilSpec {
  until: Date;
  /** True when the text gave no bound and one was inferred (end of the day). */
  assumed: boolean;
}

const MERIDIEM_ES: Record<string, 'am' | 'pm'> = { tarde: 'pm', noche: 'pm', manana: 'am' };

/**
 * A clock fragment ("3pm", "15:00", "3", "noon") as a decimal hour, read
 * relative to the hour the series starts: a bare "until 3" asked at 10 in the
 * morning means 15:00, "until 11" means 11:00.
 */
function resolveClock(fragment: string, anchorHour: number): number | null {
  const f = fragment.toLowerCase().trim();
  if (/^(?:noon|mediod[ií]a)$/.test(f)) return 12;
  if (/^(?:midnight|medianoche)$/.test(f)) return 24;
  const m = f.match(
    /^(\d{1,2})(?::(\d{2}))?(?:\s*(am|pm|a\.m\.|p\.m\.))?(?:\s+(?:de\s+la|de|en\s+la|por\s+la)\s+(tarde|noche|ma[ñn]ana))?$/,
  );
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  if (h > 24 || min > 59) return null;
  const mer = m[3] ? (m[3].startsWith('p') ? 'pm' : 'am') : m[4] ? MERIDIEM_ES[m[4].replace('ñ', 'n')] : undefined;
  if (mer) {
    if (h > 12) return null;
    h = (h % 12) + (mer === 'pm' ? 12 : 0);
  } else if (h <= 12 && h <= anchorHour) {
    h += 12;
  }
  return h + min / 60;
}

function atHour(hour: number, base: Date): Date {
  const d = new Date(base);
  d.setHours(0, 0, 0, 0);
  d.setMinutes(Math.round(hour * 60));
  return d;
}

/** "until 3pm", "till noon", "through 5", "hasta las 3 de la tarde" — the bound clause, capturing the clock. */
export const UNTIL_PHRASE_RE =
  /\b(?:until|till|til|through|thru|up\s+to|hasta(?:\s+las?)?)\s+(noon|midnight|mediod[ií]a|medianoche|\d{1,2}(?::\d{2})?(?:\s*(?:am|pm|a\.m\.|p\.m\.))?(?:\s+(?:de\s+la|de|en\s+la|por\s+la)\s+(?:tarde|noche|ma[ñn]ana))?)\b/i;

/**
 * Where a repeat stops: "for the next hour", "until 3pm", "for the rest of the
 * day", "hasta las 3 de la tarde". `anchor` is when the series starts, so a
 * span is measured from it and a clock time that has already passed rolls to
 * tomorrow. Null when the text names no bound.
 */
export function parseUntil(text: string, now: Date, anchor: Date = now): UntilSpec | null {
  const t = text.toLowerCase();

  // "for the next hour", "for 2 hours", "for the next 30 minutes", "durante la próxima hora"
  const span = t.match(
    /\b(?:for|durante|por)\s+(?:the\s+next\s+|the\s+following\s+|la\s+pr[oó]xima\s+|las\s+pr[oó]ximas\s+|los\s+pr[oó]ximos\s+|el\s+pr[oó]ximo\s+)?(?:(half\s+an?|half|media|\d+|[a-z]+)\s+)?(hours?|hrs?|minutes?|mins?|horas?|minutos?)\b/,
  );
  if (span) {
    const q = span[1];
    const n = q === undefined ? 1 : /^(?:half\s+an?|half|media)$/.test(q) ? 0.5 : countWord(q);
    if (n !== null && n > 0) {
      const minutes = /^(?:min|minuto)/.test(span[2]) ? n : n * 60;
      return { until: new Date(anchor.getTime() + Math.round(minutes * 60_000)), assumed: false };
    }
  }

  const bound = t.match(UNTIL_PHRASE_RE);
  if (bound) {
    const hour = resolveClock(bound[1], anchor.getHours() + anchor.getMinutes() / 60);
    if (hour !== null) {
      let until = atHour(hour, anchor);
      if (until.getTime() <= anchor.getTime()) until = atHour(hour, new Date(anchor.getTime() + 86_400_000));
      return { until, assumed: false };
    }
  }

  // "for the rest of the day / afternoon / evening / night / morning", "all day", "el resto del día"
  const rest = t.match(
    /\brest\s+of\s+(?:the\s+|this\s+)?(day|afternoon|evening|night|morning|today|tonight)\b|\ball\s+day(?:\s+long)?\b|\bel\s+resto\s+de(?:l|\s+la)\s+(d[ií]a|tarde|noche|ma[ñn]ana)\b|\btodo\s+el\s+d[ií]a\b/,
  );
  if (rest) {
    const word = (rest[1] ?? rest[2] ?? 'day').replace('í', 'i').replace('ñ', 'n');
    const hour = word === 'morning' || word === 'manana' ? 12 : word === 'afternoon' || word === 'tarde' ? 18 : 23 + 59 / 60;
    return { until: atHour(hour, anchor), assumed: false };
  }

  return null;
}

/** End of `d`'s calendar day (23:59 local) — the bound assumed for a sub-hourly repeat with none given. */
export function endOfDay(d: Date): Date {
  return atHour(23 + 59 / 60, d);
}

const DAY_TOKENS: [RegExp, number][] = [
  [/\b(?:sun(?:day)?s?|domingos?)\b/, 0],
  [/\b(?:mon(?:day)?s?|lunes)\b/, 1],
  [/\b(?:tue(?:s|sday)?s?|martes)\b/, 2],
  [/\b(?:wed(?:nesday)?s?|mi[eé]rcoles)\b/, 3],
  [/\b(?:thu(?:r|rs|rsday)?s?|jueves)\b/, 4],
  [/\b(?:fri(?:day)?s?|viernes)\b/, 5],
  [/\b(?:sat(?:urday)?s?|s[aá]bados?)\b/, 6],
];

/** "and" between two day names, which must not split the sentence into two items. */
export const DAY_AND_DAY_RE =
  /\b((?:sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:[a-z]*)|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bados?|domingos?)\s+(?:and|y)\s+((?:sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:[a-z]*)|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bados?|domingos?)\b/gi;

/**
 * Two or more weekdays in one phrase — "mon wed fri", "tuesdays and thursdays",
 * "every weekday", "weekends" — as sorted 0=Sun…6=Sat indices, or null. A single
 * named day is a date, not a set, and stays with parseDate.
 */
export function parseWeekdaySet(text: string): number[] | null {
  const t = text.toLowerCase();
  if (
    /\b(?:every|each|on|all|cada|los|entre)\s+(?:weekdays?|weeknights?|d[ií]as?\s+de\s+semana|semana)\b|\bweekdays\b|\b(?:mon(?:day)?)\s*(?:through|thru|to|-|–|a)\s*(?:fri(?:day)?)\b|\blunes\s+a\s+viernes\b/.test(
      t,
    )
  ) {
    return [1, 2, 3, 4, 5];
  }
  if (/\b(?:every|each|on|all|cada|los)\s+(?:weekends?|fines?\s+de\s+semana)\b|\bweekends\b/.test(t)) return [0, 6];
  const found = DAY_TOKENS.filter(([re]) => re.test(t)).map(([, i]) => i);
  return found.length >= 2 ? found : null;
}

/** The first date on or after `now` whose weekday is in the set and whose `hour` is still ahead. */
export function nextWeekdayDate(weekdays: number[], hour: number, now: Date = new Date()): string {
  for (let add = 0; add < 8; add++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + add);
    if (!weekdays.includes(d.getDay())) continue;
    if (add === 0 && now.getHours() + now.getMinutes() / 60 >= hour) continue;
    return dayKey(d);
  }
  return dayKey(now);
}

/** "set an alarm", "wake me up", "despiértame" — the loud tone, not a polite ping. */
export const ALARM_RE = /\b(alarms?|wake me( up)?|despi[eé]rtame|alarma)\b/i;

const SPANISH_CUE_RE = /\b(alarma|despi[eé]rtame|recu[eé]rdame|cada|hasta|durante|minutos?|horas?|pon(me)?)\b/i;

/**
 * What a reminder is called when every word of the phrase was scheduling —
 * "set an alarm every 5 minutes for the next hour" has no subject left once
 * the cadence and bound are stripped. Before this the whole sentence became
 * the title.
 */
export function defaultTitle(text: string): string {
  const es = SPANISH_CUE_RE.test(text) && !/\b(alarm|remind|every|until|minutes?|hours?)\b/i.test(text);
  if (ALARM_RE.test(text)) return es ? 'Alarma' : 'Alarm';
  return es ? 'Recordatorio' : 'Reminder';
}

/**
 * Everything about WHEN a reminder fires, from one phrase: the first date and
 * time, and any repeat — an interval series with its bound, a weekday set, or
 * a named cadence. Shared by the typed and spoken paths so the two cannot
 * disagree about the same sentence.
 *
 * Interval series anchor on the given clock time when there is one, otherwise
 * on `now` (so "every 5 minutes for the next hour" starts ticking immediately).
 * A sub-hourly cadence with no bound gets end-of-day, marked `assumed`, and the
 * confirm step downstream asks before scheduling that many.
 */
export function reminderSchedule(
  text: string,
  opts: { hour: number | null; date: string; range?: { start: number; duration: number } | null; now?: Date },
): RepeatFields & { date: string; time: string; assumedUntil?: boolean } {
  const now = opts.now ?? new Date();
  const tone = ALARM_RE.test(text) ? ('alarm' as const) : undefined;
  const interval = parseInterval(text);
  const weekdays = parseWeekdaySet(text);

  if (interval) {
    const day = new Date(`${opts.date}T00:00:00`);
    // The clock in "until 3pm" is where the series ENDS. Read the start from
    // the text with that clause removed, or "every 10 minutes until 3pm" would
    // start at three and roll its own bound to tomorrow.
    const explicitHour = opts.range ? opts.range.start : parseHour(text.replace(UNTIL_PHRASE_RE, ' '));
    let anchor = explicitHour !== null ? atHour(explicitHour, day) : new Date(now);
    anchor.setSeconds(0, 0);

    let bound = parseUntil(text, now, anchor);
    let until: Date | null = bound?.until ?? null;
    let assumedUntil = false;
    if (!until && opts.range) until = new Date(anchor.getTime() + Math.round(opts.range.duration * 3_600_000));
    if (!until && interval.unit === 'minutes') {
      until = endOfDay(anchor);
      assumedUntil = true;
    }
    // A bound already behind us means the whole series was meant for tomorrow.
    if (until && until.getTime() <= now.getTime()) {
      anchor = new Date(anchor.getTime() + 86_400_000);
      until = new Date(until.getTime() + 86_400_000);
      bound = null;
    }
    return {
      date: dayKey(anchor),
      time: hourToHHMM(anchor.getHours() + anchor.getMinutes() / 60),
      recurrence: 'custom',
      customInterval: interval.every,
      customUnit: interval.unit,
      ...(until ? { until: until.toISOString() } : {}),
      ...(weekdays ? { weekdays } : {}),
      ...(tone ? { tone } : {}),
      ...(assumedUntil ? { assumedUntil } : {}),
    };
  }

  if (weekdays) {
    const hour = opts.hour ?? 9;
    return {
      date: nextWeekdayDate(weekdays, hour, now),
      time: hourToHHMM(hour),
      recurrence: 'weekly',
      weekdays,
      ...(tone ? { tone } : {}),
    };
  }

  const recurrence = parseRecurrence(text) ?? undefined;
  // With neither a date nor a time given, aim at the NEXT 09:00 — defaulting
  // to today's 09:00 when it's already afternoon would be in the past.
  const date = opts.hour === null && !hasExplicitDate(text) ? nextNineAmDate(now) : opts.date;
  return {
    date,
    time: opts.hour !== null ? hourToHHMM(opts.hour) : '09:00',
    ...(recurrence ? { recurrence } : {}),
    ...(tone ? { tone } : {}),
  };
}

/**
 * Strip leading command words / trailing date-time-duration noise to get a
 * clean title. Date phrases are stripped BEFORE the leading command so
 * "remind me later this month to do X" still reduces to "do X".
 *
 * Cadences, bounds and ranges come out too ("every 5 minutes", "for the next
 * hour", "until 3pm", "from 9 to 5"), so a pure scheduling sentence reduces to
 * nothing and the caller falls back to defaultTitle().
 */
const DAY_THEN_HOUR_RE = /\b(?:today|tomorrow|tonight|(?:mon|tues|wednes|thurs|fri|satur|sun)days?)\s+\d{1,2}\s*$/i;

export function cleanTitle(text: string): string {
  return text
    // A part of the day that is only scheduling: "tomorrow afternoon", "in the
    // morning". A bare "morning run" keeps its word.
    .replace(/\b(?:in the|this|early|late)\s+(?:morning|afternoon|evening)\b/gi, ' ')
    .replace(/\b(today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)days?)\s+(?:morning|afternoon|evening|night)\b/gi, '$1')
    .replace(/(?<![\d\-–/.:])\b\d{1,2}(?::\d{2})?\s*[-–]\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b(?![\d\-–/.:])/gi, ' ')
    .replace(/\b(today|tonight|tomorrow|next week|next month|next weekend|this weekend|later (this|in the) (week|month)|end of (the |this )?(week|month)|in (a couple( of)?|a few( of)?|an?|one|two|three|four|five|six|\d+) (day|week|month)s?)\b/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(
      /^(please\s+)?(remind me(?: to| about)?|remember to|don'?t forget to|don'?t forget|add a task to|add a task:?|new task:?|to-?do:?|schedule an?|schedule|set up|set a reminder to|set a reminder for|set an? (?:alarm|timer)(?: for| to| at)?|set alarm|alarms?(?: me)?|wake me(?: up)?(?: at)?|pon(?:me)? una alarma(?: a las)?|alarma|despi[eé]rtame(?: a las)?|recu[eé]rdame(?: de| que)?|book an?|book|note that|i need to|i have to|i want to|i gotta|gotta|need to|have to|got to|i have an?|i have|i'?ve got an?|i'?ve got|pls|plz|block (?:off|out)(?: time)?(?: for)?|block(?: time)?(?: for)?|add)\s+/i,
      '',
    )
    .replace(/\b(every (day|week|month|quarter|year|other week|two weeks|2 weeks|morning|night|evening|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|daily|weekly|bi-?weekly|monthly|quarterly|yearly|annually|once a (day|week|month|year)|on the same (date|day))\b/gi, '')
    .replace(/\b(?:every|each|cada)\s+(?:(?:\d+|other|half\s+an?|media|[a-z]+)\s+)?(?:minutes?|mins?|hours?|hrs?|minutos?|horas?)\b|\bhourly\b/gi, '')
    .replace(/\b(?:for|durante|por)\s+(?:the\s+next\s+|the\s+following\s+|la\s+pr[oó]xima\s+|las\s+pr[oó]ximas\s+|los\s+pr[oó]ximos\s+|el\s+pr[oó]ximo\s+)?(?:(?:\d+|an?|one|two|three|four|five|six|una?|dos|tres|cuatro|cinco|seis|half\s+an?|media)\s+)?(?:hours?|hrs?|minutes?|mins?|horas?|minutos?)\b/gi, '')
    .replace(/\b(?:for\s+)?(?:the\s+)?rest\s+of\s+(?:the\s+|this\s+)?(?:day|afternoon|evening|night|morning|today|tonight)\b|\ball\s+day(?:\s+long)?\b|\bel\s+resto\s+de(?:l|\s+la)\s+(?:d[ií]a|tarde|noche|ma[ñn]ana)\b|\btodo\s+el\s+d[ií]a\b/gi, '')
    .replace(new RegExp(UNTIL_PHRASE_RE.source, 'gi'), '')
    .replace(/\b(?:from|between|de|desde)\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?\s*(?:to|until|till|thru|and|-|–|a|hasta)\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b/gi, '')
    .replace(/\b(?:every|each|on|all|cada|los)\s+(?:weekdays?|weeknights?|weekends?|fines?\s+de\s+semana|d[ií]as?\s+de\s+semana)\b|\bweekdays\b|\bweekends\b|\bentre\s+semana\b|\b(?:mon(?:day)?)\s*(?:through|thru|to|-|–)\s*(?:fri(?:day)?)\b|\blunes\s+a\s+viernes\b/gi, '')
    .replace(/\b(?:(?:sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:[a-z]*)(?:\s*[/,&+]\s*|\s+and\s+|\s+y\s+|\s+)){1,6}(?:sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:[a-z]*)\b/gi, '')
    .replace(/\b(on |this |next |el |los |cada )?(lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bados?|domingos?)\b/gi, '')
    .replace(/\b(on )?the \d{1,2}(st|nd|rd|th)\b/gi, '')
    .replace(/\bat \d{1,2}(:\d{2})?\s*(am|pm)?\b/gi, '')
    .replace(/\b\d{1,2}(:\d{2})?\s*(am|pm)\b/gi, '')
    .replace(/\b(?:at\s+|a\s+las?\s+)?(?:noon|midnight|mediod[ií]a|medianoche)\b/gi, '')
    .replace(/\bfor (half an hour|an hour|\d+(\.\d+)?\s*(hours?|hrs?|minutes?|mins?)|(one|two|three|four|five|six) hours?)\b/gi, '')
    .replace(/\b(on |this |next )?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?\b/gi, '')
    .replace(/\bin\s+(?:half an|half a|an?|one|two|three|four|five|six|ten|fifteen|twenty|thirty|\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h|minutes?|mins?|min)\b/gi, '')
    .replace(/\b(?:at\s+)?\d{1,2}:\d{2}\b/g, '')
    .replace(/\b\d+(?:\.\d+)?\s*(?:hours?|hrs?|minutes?|mins?|min)\b/gi, '')
    .replace(/\b\d{1,2}\s+to\s+\d{1,2}\b(?=\s*$)/i, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/[,.\s]+$/, '')
    .replace(/^[,.\s]+/, '')
    // A preposition left dangling once its date was removed: "send it by", "block for".
    .replace(/\s+(?:by|on|at|for|until|till|before|next|this)$/i, '')
    .replace(/^(?:for|to)\s+/i, '')
    .replace(/^(.*[a-z].*?)\s+\d{1,2}$/i, (whole, head: string) => (DAY_THEN_HOUR_RE.test(text) ? head : whole))
    .replace(/^(?:at|a las?)\s+\d{1,2}(?::\d{2})?$/i, '')
    .replace(/^\d{1,2}(?::\d{2})?$/, '')
    .trim();
}

// ---------------------------------------------------------------------------
// Heuristic capture classifier (deterministic; the model-free baseline)
// ---------------------------------------------------------------------------

const REMINDER_CUE =
  /\b(remind me|set a reminder|reminder|don'?t forget|remember to|set an? alarm|alarms?|wake me( up)?|alarma|despi[eé]rtame|recu[eé]rdame)\b/i;
const EVENT_CUE =
  /\b(schedule|book|meeting|appointment|appt|lunch|dinner|coffee|call with|interview|class|gym|workout|flight|party|date with|session|standup|sync|visit|doctor|dentist|haircut|demo|brunch|breakfast|drinks|happy hour|zoom|webinar)\b/i;
/**
 * Action verbs that make a to-do. Shared with the typed path (classify.ts) so
 * "buy groceries" is a task whether it was spoken or typed — it used to be a
 * task by voice and a journal note by keyboard.
 */
export const TASK_CUE =
  /\b(i need to|i have to|need to|to-?do|task|buy|pick up|drop off|finish|submit|send|pay|renew|follow up|call|email|text|clean|fix|order|return|cancel|sign up|apply|study|read|write|review|practice|prepare|prep|research|homework|hw|essay|draft|outline|memorize|work on|grocer(?:y|ies)|laundry|dishes)\b/i;
const NOTE_CUE =
  /\b(i feel|i'?m feeling|felt|today i|today was|grateful|thinking about|i think|reflecting|mood|tired|anxious|excited|happy|sad|note:|journal|idea:|was rough|yesterday|last night)\b/i;

/**
 * Classify one transcript into a single capture intent. Deterministic, always
 * succeeds: when nothing matches, the words become a journal note.
 */
export function heuristicCapture(input: string): CaptureIntent {
  const raw = input.trim();
  // Asking to change something that exists is not a new event. Keep the words.
  if (isEditRequest(raw)) return { kind: 'note', content: raw };
  const text = expandShorthand(raw);
  const soon = parseRelativeMoment(text);
  if (soon) {
    return { kind: 'reminder', title: cleanTitle(text) || defaultTitle(text), date: dayKey(soon), time: hourToHHMM(soon.getHours() + soon.getMinutes() / 60), ...(ALARM_RE.test(text) ? { tone: 'alarm' as const } : {}) };
  }
  const range = parseTimeRange(text);
  const hour = range ? range.start : parseHour(text);
  const date = parseDate(text);
  const journal = NOTE_CUE.test(text.replace(/\bhappy (birthday|anniversary|hour)\b/gi, ' '));

  // Reminder wins when explicitly asked for one, and an interval cadence is a
  // reminder by nature — "every 5 minutes" is a series of pings, whatever the
  // verb. A named cadence or a weekday set with no event noun reads the same
  // way ("pay rent every month on the 1st", "meds mon wed fri").
  const recurrence = parseRecurrence(text) ?? undefined;
  const interval = parseInterval(text);
  const weekdays = parseWeekdaySet(text);
  const eventNoun = EVENT_CUE.test(text);

  if (REMINDER_CUE.test(text) || interval || (recurrence && !eventNoun) || (weekdays && !eventNoun)) {
    const { assumedUntil: _assumed, ...schedule } = reminderSchedule(text, { hour, date, range });
    return { kind: 'reminder', title: cleanTitle(text) || defaultTitle(text), ...schedule };
  }

  // Events: scheduling verbs / calendar nouns, or a bare clock time ("haircut at 3pm").
  if (!journal && (eventNoun || hour !== null)) {
    return {
      kind: 'event',
      title: cleanTitle(text) || text,
      date: weekdays ? nextWeekdayDate(weekdays, hour ?? 9) : date,
      startTime: hour ?? parseDaypartHour(text) ?? 9,
      duration: range ? range.duration : (parseDurationHours(text) ?? 1),
      ...(weekdays ? { weekdays } : {}),
    };
  }

  // Tasks: action verbs without a clock time ("I need to buy groceries").
  if (!journal && TASK_CUE.test(text)) {
    return {
      kind: 'task',
      title: cleanTitle(text) || text,
      date,
      time: hour !== null ? hourToHHMM(hour) : undefined,
      recurrence,
    };
  }

  // Everything else (feelings, thoughts, unmatched speech) → note. Never lose a capture.
  return { kind: 'note', content: raw };
}

/** One-line human description of an intent, for confirmation toasts. */
export function describeCapture(intent: CaptureIntent): string {
  switch (intent.kind) {
    case 'event':
      return `Event · ${intent.title} · ${intent.date} ${hourToHHMM(intent.startTime)}`;
    case 'reminder': {
      let repeat = '';
      if (intent.customInterval && intent.customUnit) {
        const until = intent.until ? new Date(intent.until) : null;
        const untilLabel =
          until && !Number.isNaN(until.getTime())
            ? ` until ${hourToHHMM(until.getHours() + until.getMinutes() / 60)}`
            : '';
        repeat = ` · every ${intent.customInterval} ${intent.customUnit === 'hours' ? 'h' : 'min'}${untilLabel}`;
      } else if (intent.weekdays?.length) {
        const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        repeat = ` · ${intent.weekdays.map((d) => names[d]).join(' ')}`;
      } else if (intent.recurrence) {
        repeat = ` · ${intent.recurrence}`;
      }
      return `Reminder · ${intent.title} · ${intent.date} ${intent.time}${repeat}`;
    }
    case 'task':
      return `Task · ${intent.title}${intent.time ? ` · ${intent.date} ${intent.time}` : ''}${intent.recurrence ? ` · ${intent.recurrence}` : ''}`;
    case 'contact':
      return `Contact · ${intent.name}${intent.company ? ` · ${intent.company}` : ''}${
        intent.list ? ` · ${intent.list}` : ''
      }${intent.followUpDate ? ` · follow up ${intent.followUpDate}` : ''}`;
    case 'note':
      return 'Note saved to your journal';
  }
}
