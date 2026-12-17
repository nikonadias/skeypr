import {
  cleanTitle,
  DAY_AND_DAY_RE,
  defaultTitle,
  hasExplicitDate,
  heuristicCapture,
  hourToHHMM,
  nextNineAmDate,
  ALARM_RE,
  nextWeekdayDate,
  parseDate,
  parseDaypartHour,
  parseHour,
  parseInterval,
  parseRelativeMoment,
  parseRecurrence,
  parseTimeRange,
  parseWeekdaySet,
  reminderSchedule,
  TASK_CUE,
  type CaptureIntent,
  type CaptureKind,
  type RecurrenceType,
} from './captureText';
import { detectNameList, detectSingleContact } from './nameList';
import { expandShorthand, isEditRequest } from './shorthand';

/**
 * The Add tab: turn one free-form line into structured calendar/reminder/journal
 * entries. The deterministic parser decides whether it's an event, a reminder,
 * a task, a ramble note — or several at once — and extracts the fields. The Add
 * screen shows a preview the user confirms, so a wrong guess is one tap to fix.
 *
 * This module is PURE: no storage, no network, no native modules. That is what
 * lets `scripts/capture-audit.mjs` run it under plain node and print what every
 * phrase turns into. The cloud-backed wrapper lives in ./classifyCloud.
 *
 * Two entry points:
 *  - `classifyEntry`   — multi-item preview flow (Add tab typed text).
 *  - `classifyCapture` — voice-capture pipeline: ONE intent (task|event|reminder|note)
 *    that gets created immediately with an undo, never losing the capture.
 *
 * Deterministic parsing lives in ./captureText (pure, unit-tested).
 */

export { type CaptureIntent, type RecurrenceType } from './captureText';

export type Detected =
  | { type: 'event'; title: string; date: string; startTime: number; duration: number; weekdays?: number[] }
  | {
      type: 'reminder';
      title: string;
      date: string;
      time: string;
      recurrence?: RecurrenceType;
      /** Interval cadences ("every 5 minutes") carry their own size and unit. */
      customInterval?: number;
      customUnit?: 'minutes' | 'hours' | 'days' | 'weeks' | 'months';
      /** ISO datetime the repeat stops at. Required for sub-hourly cadences. */
      until?: string;
      /** 0=Sun…6=Sat, for a weekly repeat landing on several days. */
      weekdays?: number[];
      tone?: 'alarm';
    }
  /**
   * A to-do with no fixed time. Before this existed, "buy groceries" had
   * nowhere to go and fell through to the journal — which is most of why the
   * Add tab felt like it turned everything into a note.
   */
  | { type: 'task'; title: string; date?: string }
  | { type: 'ramble'; content: string }
  // A person — met while networking, or one line of a typed list of names.
  // `title` is their job title; `list` is a contact list the entry named.
  | { type: 'contact'; name: string; company?: string; title?: string; phone?: string; email?: string; note?: string; list?: string };

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Duration inference — events that plainly take longer than an hour should be
// suggested longer than an hour (and land on the calendar with that span).
// ---------------------------------------------------------------------------

/** Explicit duration in the text ("for 2 hours", "90 min", "all day"). */
function parseExplicitDuration(text: string): number | null {
  const t = text.toLowerCase();
  if (/\ball[- ]day\b/.test(t)) return 8;
  if (/\b(half an hour|half[- ]hour)\b/.test(t)) return 0.5;
  const hours = t.match(/\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/);
  if (hours) return Math.min(24, Math.max(0.5, parseFloat(hours[1])));
  const mins = t.match(/\b(\d+)\s*(?:minutes?|mins?)\b/);
  if (mins) return Math.min(24, Math.max(0.5, parseInt(mins[1], 10) / 60));
  return null;
}

/** Typical lengths by activity — first match wins; 1 hour when nothing matches. */
const DURATION_HINTS: [RegExp, number][] = [
  [/\b(wedding|conference|expo|festival|tournament)\b/i, 5],
  [/\b(flight|fly(?:ing)? to|road trip|drive to)\b/i, 3],
  [/\b(party|birthday|bbq|barbecue|cookout|game night|hike|hiking|golf|beach|concert|ballgame)\b/i, 3],
  [/\b(movie|show|theater|theatre|museum|date night)\b/i, 2.5],
  [/\b(dinner|shopping)\b/i, 2],
  [/\b(brunch|lunch|class|lecture|gym|workout|training|practice|session|study)\b/i, 1.5],
];

/** Best duration guess for an event described by `text` (hours). */
export function suggestDuration(text: string): number {
  const explicit = parseExplicitDuration(text);
  if (explicit !== null) return explicit;
  const range = parseTimeRange(text);
  if (range) return range.duration;
  for (const [re, hours] of DURATION_HINTS) if (re.test(text)) return hours;
  return 1;
}

// ---------------------------------------------------------------------------
// Heuristic classifier (always available, no model needed)
// ---------------------------------------------------------------------------

const REMINDER_RE = /\b(remind me|reminder|don'?t forget|remember to|deadline|due|pay |renew|call |email |text |follow up|set an alarm|alarm|wake me( up)?|despi[eé]rtame|alarma)\b/i;
const EVENT_RE = /\b(meeting|appointment|appt|lunch|dinner|brunch|breakfast|coffee|drinks|happy hour|call with|interview|class|gym|workout|flight|party|date|session|standup|sync|visit|doctor|dentist|haircut|demo|zoom|webinar|trip|movie|concert|game|rehearsal|lesson|(?<=[a-z] )practice|1:1|one on one|block (?:off |out )?(?:\d|an? |some |time))\b/i;
/** The cues that ask for a reminder in so many words, as opposed to a verb that merely suggests one. */
const STRONG_REMINDER_RE = /\b(remind me|reminder|don'?t forget|remember to|set an alarm|alarm|wake me( up)?|despi[eé]rtame|alarma|recu[eé]rdame)\b/i;
/**
 * Looking back, not planning: "missed the gym", "didn't sleep", "today was
 * rough". These are journal lines. Without this, "missed the gym" booked a gym
 * session.
 */
const PAST_RE =
  /\b(yesterday|last night|last week|earlier today|missed|skipped|forgot to|didn'?t|did not|couldn'?t|wasn'?t|was|were|went|felt|just (?:talked|met|got|finished|had|spoke|left|came|did))\b/i;
const RAMBLE_RE = /\b(i feel|i'?m feeling|today i|today was|idea:|grateful|thinking about|i think|i want to|reflecting|mood|tired|anxious|excited|happy|sad|note:|journal)\b/i;

// Networking capture: a cue phrase followed by a capitalized name ("met Sarah Chen
// at the mixer", "connected with Luis from Stripe"). The name requirement keeps
// plain "met with the team" from becoming a bogus contact.
// The cue's first letter is case-flexible (so a sentence starting "Met Sarah…"
// is caught), but the rest and the NAME stay case-SENSITIVE — the capitalized
// name requirement keeps "met with the team" from becoming a bogus contact.
const CONTACT_CUE_RE =
  /\b(?:[Jj]ust met|[Mm]et|[Cc]onnected with|[Ii]ntroduced (?:myself )?to|[Ee]xchanged (?:numbers|cards|info) with|[Cc]onocí a|[Hh]ablé con)\s+([A-ZÀ-Ú][\wà-ú'’-]+(?:\s+[A-ZÀ-Ú][\wà-ú'’-]+){0,2})/;
const CONTACT_COMPANY_RE = /\b(?:from|works at|with|de)\s+([A-ZÀ-Ú][\w&.à-ú'’-]*(?:\s+[A-ZÀ-Ú][\w&.à-ú'’-]*){0,2})/;
const EMAIL_RE = /\b[\w.+-]+@[\w-]+\.[\w.]{2,}\b/;

/**
 * First phone number in the text ("305-555-0100", "(415) 555 0100", "+52 55 1234 5678",
 * "her number is 3055550100"), normalized to digits with a leading + preserved.
 */
export function detectPhone(text: string): string | undefined {
  // Strip ISO / slash / dash calendar dates first so "met Sarah on 2026-12-25"
  // or "12-25-2026" doesn't get scooped up as the phone number 20261225.
  const cleaned = text
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
    .replace(/\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b/g, ' ');
  const m = cleaned.match(/\+?\d[\d\s().-]{5,}\d/);
  if (!m) return undefined;
  const digits = m[0].replace(/[^\d]/g, '');
  if (digits.length < 7 || digits.length > 15) return undefined;
  return (m[0].trim().startsWith('+') ? '+' : '') + digits;
}

/** Extract a networking contact from free text, or null when no cue+name found. */
export function detectContact(text: string): Extract<Detected, { type: 'contact' }> | null {
  const m = text.match(CONTACT_CUE_RE);
  if (!m) return null;
  const name = m[1].trim();
  // Company: look only AFTER the name so "met Sarah from Stripe" doesn't grab "Sarah".
  const rest = text.slice((m.index ?? 0) + m[0].length);
  const cm = rest.match(CONTACT_COMPANY_RE);
  return {
    type: 'contact',
    name,
    company: cm?.[1]?.trim(),
    phone: detectPhone(text),
    email: text.match(EMAIL_RE)?.[0],
    note: text.trim(),
  };
}

// ---------------------------------------------------------------------------
// Multi-entry splitting — "remind me to call John tomorrow and also pay rent
// on the 15th" is TWO items with two dates, not one title with noise.
// ---------------------------------------------------------------------------

/** Conjunctions that can separate independent items inside one sentence. */
const SOFT_SPLIT_RE = /,?\s+(?:and then|and also|then|also|plus|y también|y luego)\s+|,?\s+and\s+/gi;

/**
 * A fragment can be its own entry when it names its own action (reminder/event
 * cue, repeat cadence) — or carries its own date/time AND enough words to be a
 * real clause (so a stray "tomorrow" split off a sentence never becomes an
 * empty reminder).
 */
function standsAlone(seg: string): boolean {
  if (REMINDER_RE.test(seg) || EVENT_RE.test(seg) || parseRecurrence(seg) !== null || parseInterval(seg) !== null) {
    return true;
  }
  const words = seg.trim().split(/\s+/).length;
  return words >= 3 && (hasExplicitDate(seg) || parseHour(seg) !== null);
}

/**
 * Split one free-form entry into independently-classifiable segments.
 * Conservative by design: fragments that can't stand alone are merged back
 * into the previous segment ("buy milk and eggs" stays one item), and
 * journal-style text is never split at all ("tired and grateful" is one
 * thought). Returns the original text as a single segment when in doubt.
 *
 * "and" between two weekday names ("gym mon and wed at 6") is a set, not a
 * second item — it is protected before the split runs.
 */
export function splitEntrySegments(input: string): string[] {
  const text = input.trim();
  if (!text) return [];
  if (RAMBLE_RE.test(text) && !REMINDER_RE.test(text) && !EVENT_RE.test(text)) return [text];

  const pieces = text
    .replace(DAY_AND_DAY_RE, '$1 & $2')
    .split(/[;\n]+|[.!?]+\s+/)
    .flatMap((hard) => hard.split(SOFT_SPLIT_RE))
    .map((s) => (s ?? '').trim().replace(/[.!?;,]+$/, '').trim())
    .filter(Boolean);
  if (pieces.length <= 1) return [text];

  const segments: string[] = [pieces[0]];
  for (const piece of pieces.slice(1)) {
    if (standsAlone(piece) && segments.length < 6) segments.push(piece);
    else segments[segments.length - 1] += ` and ${piece}`;
  }
  return segments.length > 1 ? segments : [text];
}

/**
 * Segment-aware heuristic: each stand-alone part of the statement is
 * classified with ITS OWN date/time. When the statement opens with a reminder
 * cue ("remind me to…"), that intent carries into later segments that would
 * otherwise fall through to the journal.
 */
export function heuristicClassifyMulti(input: string): Detected[] {
  // A list of people whose instruction says they are contacts is the one list
  // the parser can answer by itself. Any other list is left for the cloud:
  // parserOutOfDepth() below reports it, whatever this returns.
  const listed = detectNameList(input);
  if (listed?.wantsContacts) {
    return listed.people.map((p) => ({ type: 'contact', ...p, ...(listed.list ? { list: listed.list } : {}) }));
  }
  // One person, said outright: "add John Smith 305 555 0101 to my contacts".
  const one = detectSingleContact(input);
  if (one) return [{ type: 'contact', ...one }];
  // A request to change something that already exists creates nothing.
  if (isEditRequest(input)) return [{ type: 'ramble', content: input.trim() }];

  const text = expandShorthand(input);
  const segments = splitEntrySegments(text);
  if (segments.length <= 1) return heuristicClassify(text);

  const parentReminder = REMINDER_RE.test(segments[0]);
  return mergeNotes(segments.flatMap((seg) => {
    const items = heuristicClassify(seg);
    if (!parentReminder) return items;
    return items.map((it): Detected => {
      // A journal fallback, or a bare dated phrase with no verb of its own.
      if (it.type !== 'ramble' && !(it.type === 'task' && !TASK_CUE.test(seg))) return it;
      const hour = parseHour(seg);
      return {
        type: 'reminder',
        title: cleanTitle(seg) || seg,
        date: hour === null && !hasExplicitDate(seg) ? nextNineAmDate() : parseDate(seg),
        time: hour !== null ? hourToHHMM(hour) : '09:00',
      };
    });
  }));
}

/** Neighbouring journal fragments are one thought: "today was rough" + "missed the gym". */
function mergeNotes(items: Detected[]): Detected[] {
  const out: Detected[] = [];
  for (const it of items) {
    const prev = out[out.length - 1];
    if (it.type === 'ramble' && prev?.type === 'ramble') prev.content = `${prev.content}. ${it.content}`;
    else out.push(it.type === 'ramble' ? { ...it } : it);
  }
  return out;
}

const interval0 = (text: string) => parseInterval(text) !== null;
const dayKeyOf = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function heuristicClassify(input: string): Detected[] {
  const raw = input.trim();
  if (!raw) return [];
  const text = expandShorthand(raw);
  const out: Detected[] = [];
  // "in 2 hours" is a moment, and a moment is a reminder.
  const soon = interval0(text) ? null : parseRelativeMoment(text);
  if (soon) {
    return [{
      type: 'reminder',
      title: cleanTitle(text) || defaultTitle(text),
      date: dayKeyOf(soon),
      time: hourToHHMM(soon.getHours() + soon.getMinutes() / 60),
      ...(ALARM_RE.test(text) ? { tone: 'alarm' as const } : {}),
    }];
  }
  const range = parseTimeRange(text);
  const hour = range ? range.start : parseHour(text);
  const date = parseDate(text);
  const hasTimeOrDate = hour !== null || /\b(today|tomorrow|tonight|next|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{1,2}\/\d{1,2})\b/i.test(text);
  const strongReminder = STRONG_REMINDER_RE.test(text);

  // Looking back with nothing ahead in the sentence is a journal line, whatever
  // nouns it mentions. "today" does not count as something ahead.
  const ahead = hour !== null || hasExplicitDate(text.replace(/\b(today|this (morning|afternoon|evening))\b/gi, ' '));
  if (PAST_RE.test(text) && !ahead && !strongReminder) return [{ type: 'ramble', content: raw }];

  const interval = parseInterval(text);
  const weekdays = parseWeekdaySet(text);
  const eventCue = EVENT_RE.test(text);
  // An action at a clock time is something to be reminded of, not a block on
  // the calendar: "pick up the kids at 3:30", "submit lab 3 sunday 11:59pm". A
  // span ("study saturday 2 to 4") is still time set aside, so it stays an event.
  const timedAction = hour !== null && !range && !eventCue && TASK_CUE.test(text);
  // An interval cadence is a reminder by nature — "every 5 minutes" is a
  // series of pings whatever the verb — so it can never read as an event.
  // "call with Dana at 11" is the call itself, not a nudge to make one.
  const looksReminder =
    (REMINDER_RE.test(text) && (strongReminder || !/\bcall with\b/i.test(text))) || interval !== null || timedAction;
  const looksEvent = interval === null && (eventCue || (hour !== null && !looksReminder));
  const looksRamble = RAMBLE_RE.test(text.replace(/\bhappy (birthday|anniversary|hour)\b/gi, ' '));
  // A part of the day stands in for a time that was not given.
  const slot = hour ?? parseDaypartHour(text);

  const contact = detectContact(text);
  if (contact) out.push(contact);

  if (looksEvent) {
    out.push({
      type: 'event',
      title: cleanTitle(text) || text,
      // "gym mon wed fri 6am" lands on the first named day still ahead, and
      // carries the whole set so the save can fan it out.
      date: weekdays ? nextWeekdayDate(weekdays, slot ?? 9) : date,
      startTime: slot ?? 9,
      duration: suggestDuration(text),
      ...(weekdays ? { weekdays } : {}),
    });
  }
  const recurrence = parseRecurrence(text) ?? undefined;
  // A repeat cadence or weekday set without an event reads as a recurring
  // reminder even when no "remind me" was typed ("pay rent every month on the
  // 1st", "meds mon wed fri").
  if (looksReminder || ((recurrence || weekdays) && !looksEvent && !contact)) {
    const { assumedUntil: _assumed, ...schedule } = reminderSchedule(text, { hour: slot, date, range });
    out.push({
      type: 'reminder',
      title: cleanTitle(text) || defaultTitle(text),
      ...schedule,
    });
  }
  // A to-do: an action verb with nothing scheduling it. This branch is why
  // "buy groceries" typed into Add is a task and not a journal note.
  if (out.length === 0 && !looksRamble && TASK_CUE.test(text)) {
    out.push({
      type: 'task',
      title: cleanTitle(text) || text,
      ...(hasExplicitDate(text) ? { date } : {}),
    });
  }
  // A short phrase that names a day but no kind of thing: "movie friday night",
  // "take out trash tonight". With a part of the day it is time set aside;
  // with only a day it is something to get done by then. Long sentences are
  // left for the journal (and the cloud).
  if (out.length === 0 && !looksRamble && hasExplicitDate(text) && text.split(/\s+/).length <= 7) {
    const title = cleanTitle(text);
    const part = /\b(morning|afternoon|evening|night)\b/i.test(text) ? parseDaypartHour(text) : null;
    if (title && part !== null) out.push({ type: 'event', title, date, startTime: part, duration: suggestDuration(text) });
    else if (title) out.push({ type: 'task', title, date });
  }
  if (looksRamble || out.length === 0) {
    // Anything we can't confidently place becomes a journal note (capture-first).
    out.push({ type: 'ramble', content: raw });
  }

  // De-dupe identical event+reminder titles when there's no real reminder cue.
  if (!hasTimeOrDate && out.some((i) => i.type === 'event') && !looksReminder) {
    return out.filter((i) => i.type !== 'reminder');
  }
  return out;
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/**
 * Classify a free-form entry into one or more structured items. Always resolves
 * (never throws): deterministic parsing in ./captureText does the whole job.
 * The cloud-assisted variant is classifyEntryWithCloud in ./classifyCloud.
 */
export async function classifyEntry(input: string): Promise<Detected[]> {
  const text = input.trim();
  if (!text) return [];

  return heuristicClassifyMulti(text);
}

/**
 * True when the deterministic parser gave up — every item it produced is a
 * journal note. That is the signal to spend a cloud call, and only then.
 *
 * Measured on 2026-08-26 against twenty realistic phrasings: five landed here.
 * Those five are the ones worth paying a model for; the other fifteen the
 * regexes already handle for free, instantly, and offline.
 */
export function parserGaveUp(items: Detected[]): boolean {
  return items.length === 0 || items.every((i) => i.type === 'ramble');
}

/**
 * Constructs that used to be beyond the deterministic parser, measured against
 * real phrasings on 2026-08-26. Each one produced a CONFIDENTLY WRONG answer
 * rather than no answer, which is worse — "alarm every 5 minutes for the rest
 * of the day" became a single 09:00 reminder that had already passed.
 *
 * So "the parser gave up" is not a sufficient trigger for reaching out. "The
 * parser cannot express what was asked" has to be one too.
 */
const WANTS_INTERVAL_RE =
  /\b(?:every|each|cada)\s+(?:\S+\s+)?(?:minutes?|mins?|hours?|hrs?|minutos?|horas?)\b|\bhourly\b|\bevery\s+other\s+hour\b/i;
const WANTS_BOUND_RE =
  /\b(?:until|till|til|through|thru|hasta)\b|\brest of the (?:day|night|afternoon|evening|morning)\b|\bfor the next\b/i;
const WANTS_WEEKDAYS_RES: RegExp[] = [
  /\b(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\b[\s,/&-]+(?:and\s+)?\b(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\b/i,
  /\bevery\s+(?:weekday|weekend)s?\b/i,
  /\bweekdays\b/i,
];

/**
 * True when the phrase asked for something the parser did not deliver.
 *
 * With `items` (what the parser produced for `text`) the check is RESULT-aware:
 * an interval word with no item carrying `customInterval`, a bound word with no
 * `until`, two-plus weekdays with no `weekdays` set — or nothing but notes. The
 * parser handles all of those now for ordinary phrasings, so the cloud is only
 * consulted for the ones it still gets wrong, not for every sentence that
 * mentions a minute.
 *
 * Without `items` it is the older text-only test: does the phrase contain one
 * of those constructs at all.
 */
export function parserOutOfDepth(input: string, items?: Detected[]): boolean {
  const text = expandShorthand(input);
  const wantsInterval = WANTS_INTERVAL_RE.test(text);
  // "9am until noon" is a range the event already spans, not a bound.
  const wantsBound = WANTS_BOUND_RE.test(text) && parseTimeRange(text) === null;
  const wantsWeekdays = WANTS_WEEKDAYS_RES.some((re) => re.test(text));
  // A list of people asks for one item per person. One blob — a single note,
  // or a single reminder titled with every name — is confidently wrong.
  const listed = detectNameList(input);
  if (!items) return wantsInterval || wantsBound || wantsWeekdays || listed !== null;

  const has = (pred: (i: Detected) => boolean) => items.some(pred);
  if (listed && items.filter((i) => i.type !== 'ramble').length < listed.people.length) return true;
  if (wantsInterval && !has((i) => i.type === 'reminder' && !!i.customInterval)) return true;
  if (wantsBound && !has((i) => i.type === 'reminder' && !!i.until)) return true;
  if (
    wantsWeekdays &&
    !has((i) => (i.type === 'reminder' || i.type === 'event') && (i.weekdays?.length ?? 0) > 1)
  ) {
    return true;
  }
  return parserGaveUp(items);
}

const RECURRENCE_TYPES: RecurrenceType[] = ['daily', 'weekly', 'bi-weekly', 'monthly', 'quarterly', 'semi-annually', 'yearly'];

/** A named cadence when valid, else parsed from the text. 'once' → undefined. */
function normalizeRecurrence(raw: string | undefined, sourceText: string): RecurrenceType | undefined {
  if (raw && RECURRENCE_TYPES.includes(raw as RecurrenceType)) return raw as RecurrenceType;
  return parseRecurrence(sourceText) ?? undefined;
}

function hhmmToHour(time?: string): number | null {
  if (!time) return null;
  const m = time.match(/(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return Math.min(23.5, parseInt(m[1], 10) + parseInt(m[2], 10) / 60);
}

/** The loose shape normalizeCapture defends against — kept as the coercion's contract. */
interface RawCapture {
  kind?: string;
  title?: string;
  date?: string;
  time?: string;
  durationHours?: number;
  notes?: string;
  content?: string;
  recurrence?: string;
}

export type CaptureResult = {
  intent: CaptureIntent;
  /** Kept so callers can still branch on provenance; v1 only ever produces 'heuristic'. */
  source: 'model' | 'heuristic';
};

const CAPTURE_KINDS: CaptureKind[] = ['task', 'event', 'reminder', 'note'];

/** Coerce a raw model object into a valid CaptureIntent, filling gaps deterministically. */
export function normalizeCapture(raw: RawCapture, sourceText: string): CaptureIntent {
  const kind = CAPTURE_KINDS.includes(raw.kind as CaptureKind) ? (raw.kind as CaptureKind) : 'note';
  if (kind === 'note') {
    const content = (raw.content || raw.notes || sourceText).trim();
    return { kind: 'note', content: content || sourceText };
  }

  const title = (raw.title || cleanTitle(sourceText) || sourceText).trim();
  if (!title) return { kind: 'note', content: sourceText };
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw.date || '') ? (raw.date as string) : parseDate(sourceText);
  const rawHour = hhmmToHour(raw.time) ?? parseHour(sourceText);
  const notes = raw.notes?.trim() || undefined;

  if (kind === 'event') {
    const duration =
      Number.isFinite(raw.durationHours) && (raw.durationHours as number) > 0
        ? Math.min(24, raw.durationHours as number)
        : 1;
    return { kind: 'event', title, date, startTime: rawHour ?? 9, duration, notes };
  }
  if (kind === 'reminder') {
    // Neither the model nor the text gave a date or time: aim at the NEXT
    // 09:00 — defaulting to today's may leave the alarm in the past.
    const dateGiven = /^\d{4}-\d{2}-\d{2}$/.test(raw.date || '') || hasExplicitDate(sourceText);
    return {
      kind: 'reminder',
      title,
      date: rawHour === null && !dateGiven ? nextNineAmDate() : date,
      time: rawHour !== null ? hourToHHMM(rawHour) : '09:00',
      notes,
      recurrence: normalizeRecurrence(raw.recurrence, sourceText),
    };
  }
  // task — time optional (no time = to-do without an alarm)
  return {
    kind: 'task',
    title,
    date,
    time: rawHour !== null ? hourToHHMM(rawHour) : undefined,
    notes,
    recurrence: normalizeRecurrence(raw.recurrence, sourceText),
  };
}

/**
 * Classify one voice transcript into a single capture intent. Always resolves,
 * never throws, never returns nothing for a non-empty transcript: when the model
 * is missing or fails, the deterministic heuristic answers, and its own floor is
 * "save as note" — a capture is never lost. Returns null only for empty input.
 */
export async function classifyCapture(input: string): Promise<CaptureResult | null> {
  const text = input.trim();
  if (!text) return null;

  return { intent: heuristicCapture(text), source: 'heuristic' };
}
