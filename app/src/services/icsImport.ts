/**
 * Import an external calendar via its iCalendar (.ics) feed.
 *
 * This is how you bring in your Canvas calendar (Canvas LMS → Calendar → "Calendar
 * Feed" gives an .ics URL), and equally Google Calendar ("Secret address in iCal
 * format") or Apple Calendar (a published .ics). We fetch the feed and parse the
 * VEVENTs on-device — no account login, nothing leaves the phone except the request
 * to your own calendar provider.
 *
 * A subscribed feed is reconciled, not appended to: each event is keyed by feed
 * and UID, changed fields are applied on every sync, and what left the feed is
 * removed. Repeating events are expanded a year ahead, so a re-sync rolls the
 * window forward. A pasted file has no feed key and stays a one-off import.
 */

import { intakeActionable } from '@/ai/eventNotesRules';
import type { CalendarEvent } from '@/lib/types';
import { normalizeFeedUrl } from '@/services/calendarFeeds';

export const MAX_TITLE_CHARS = 200;
export const MAX_DESCRIPTION_CHARS = 2000;
/**
 * Lower than the 5000 of the finding on purpose: the sync engine stops all
 * outbound event sync at 5000 records, so one feed must not reach that alone.
 */
export const MAX_EVENTS_PER_FEED = 2000;
export const MAX_FEED_BYTES = 5 * 1024 * 1024;
export const FETCH_TIMEOUT_MS = 15_000;
const SERIES_WINDOW_DAYS = 366;
/** How far ahead a subscribed feed is imported. */
export const FEED_WINDOW_DAYS = 731;
/** Total days the recurrence walk may visit in one parse, so a hostile feed cannot stall the JS thread. */
const WALK_BUDGET_DAYS = 1_000_000;
const DAY_MS = 86_400_000;

/** External ids that belong to a direct calendar connection, never to a feed. */
const MIRROR_ID = /^(gcal|ek|notion|outlook):/;

interface Prop {
  value: string;
  /** Uppercased, for matching param names. */
  params: string;
  /** As sent: a TZID is case sensitive. */
  rawParams: string;
}

interface Component {
  props: Record<string, Prop>;
  exdates: Prop[];
}

/** A moment as the feed wrote it, before any conversion to this phone's zone. */
interface Stamp {
  y: number;
  mo: number; // 0 to 11
  d: number;
  h: number;
  mi: number;
  s: number;
  allDay: boolean;
  /** Set for a time in a named zone. */
  tz?: string;
  utc: boolean;
}

interface ParsedEvent {
  /** The id within the feed: the UID, plus the occurrence for a repeating event. */
  key: string;
  uid: string;
  title: string;
  date: string; // yyyy-mm-dd (local)
  startTime: number; // decimal hour 0–23.75
  duration: number; // hours
  description?: string;
  allDay: boolean;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}
function localKey(d: Date): string {
  return `${String(d.getFullYear()).padStart(4, '0')}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Outlook writes Windows zone names, which Intl does not know. */
const WINDOWS_ZONES: Record<string, string> = {
  'Eastern Standard Time': 'America/New_York',
  'Central Standard Time': 'America/Chicago',
  'Mountain Standard Time': 'America/Denver',
  'Pacific Standard Time': 'America/Los_Angeles',
  'GMT Standard Time': 'Europe/London',
  'Romance Standard Time': 'Europe/Paris',
  'W. Europe Standard Time': 'Europe/Berlin',
  'SA Pacific Standard Time': 'America/Bogota',
  'Central America Standard Time': 'America/Guatemala',
  UTC: 'UTC',
};

const zoneCache = new Map<string, Intl.DateTimeFormat | null>();
function zoneFormat(tz: string): Intl.DateTimeFormat | null {
  const cached = zoneCache.get(tz);
  if (cached !== undefined) return cached;
  let fmt: Intl.DateTimeFormat | null = null;
  try {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    fmt.formatToParts(new Date(0));
  } catch {
    fmt = null; // a custom VTIMEZONE name: the clock time is taken as local
  }
  zoneCache.set(tz, fmt);
  return fmt;
}

function zoneOfParams(rawParams: string): string | undefined {
  const m = rawParams.match(/(?:^|;)TZID=("[^"]*"|[^;]*)/i);
  if (!m) return undefined;
  const name = m[1].replace(/"/g, '').replace(/^\//, '').trim();
  const tz = WINDOWS_ZONES[name] ?? name;
  return zoneFormat(tz) ? tz : undefined;
}

function zoneOffsetMs(at: number, tz: string): number {
  const fmt = zoneFormat(tz);
  if (!fmt) return 0;
  const f: Record<string, number> = {};
  for (const p of fmt.formatToParts(new Date(at))) f[p.type] = Number(p.value);
  const shown = utcMs(f.year, f.month - 1, f.day, f.hour % 24, f.minute, f.second);
  return shown - Math.floor(at / 1000) * 1000;
}

function utcMs(y: number, mo: number, d: number, h: number, mi: number, s: number): number {
  const dt = new Date(0);
  dt.setUTCFullYear(y, mo, d);
  dt.setUTCHours(h, mi, s, 0);
  return dt.getTime();
}

function stampToDate(st: Stamp): Date {
  if (!st.allDay && st.utc) return new Date(utcMs(st.y, st.mo, st.d, st.h, st.mi, st.s));
  if (!st.allDay && st.tz) {
    const wall = utcMs(st.y, st.mo, st.d, st.h, st.mi, st.s);
    // Second pass settles a time next to a daylight saving change.
    const first = wall - zoneOffsetMs(wall, st.tz);
    return new Date(wall - zoneOffsetMs(first, st.tz));
  }
  // Built with setFullYear so years 0–99 aren't remapped to 1900–1999.
  const dt = new Date(2000, 0, 1);
  dt.setFullYear(st.y, st.mo, st.d);
  if (st.allDay) dt.setHours(9, 0, 0, 0);
  else dt.setHours(st.h, st.mi, st.s, 0);
  return dt;
}

/** Parse an ICS date or date time as the feed wrote it. */
function parseStamp(raw: string, params: string, rawParams: string): Stamp | null {
  const m = raw.match(/(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?/);
  if (!m) return null;
  const [, y, mo, d, hh, mi, ss, z] = m;
  const year = +y;
  const month = +mo - 1;
  const day = +d;
  // Reject impossible calendar dates (Feb 30) instead of letting the Date ctor
  // roll them into a different real day.
  const probe = new Date(2000, 0, 1);
  probe.setFullYear(year, month, day);
  if (probe.getFullYear() !== year || probe.getMonth() !== month || probe.getDate() !== day) return null;
  const base = { y: year, mo: month, d: day };
  if (isDateOnly(params) || hh === undefined) return { ...base, h: 9, mi: 0, s: 0, allDay: true, utc: false };
  return {
    ...base,
    h: +hh,
    mi: +mi,
    s: ss ? +ss : 0,
    allDay: false,
    utc: z === 'Z',
    tz: z === 'Z' ? undefined : zoneOfParams(rawParams),
  };
}

function stampOf(prop: Prop | undefined): Stamp | null {
  return prop ? parseStamp(prop.value, prop.params, prop.rawParams) : null;
}

/** Identifies one occurrence, so EXDATE and RECURRENCE-ID find it whatever zone they name. */
function occurrenceKey(st: Stamp): string {
  return st.allDay ? ymd(st) : String(stampToDate(st).getTime());
}
function ymd(st: Stamp): string {
  return `${String(st.y).padStart(4, '0')}${pad(st.mo + 1)}${pad(st.d)}`;
}

/** Parse raw ICS text into components. Tolerant of folding and common property params. */
function parseComponents(ics: string): Component[] {
  // Unfold: a CRLF/LF followed by space or tab continues the previous line.
  const text = ics.replace(/\r?\n[ \t]/g, '');
  const lines = text.split(/\r?\n/);

  const out: Component[] = [];
  let cur: Component | null = null;
  // Depth of any nested sub-component (VALARM etc.) inside the current VEVENT.
  // Their properties (ACTION/TRIGGER/DESCRIPTION) must NOT overwrite the event's.
  let subDepth = 0;

  for (const line of lines) {
    const upper = line.toUpperCase();
    if (upper === 'BEGIN:VEVENT') {
      cur = { props: {}, exdates: [] };
      subDepth = 0;
      continue;
    }
    if (upper === 'END:VEVENT') {
      if (cur) out.push(cur);
      cur = null;
      subDepth = 0;
      continue;
    }
    if (!cur) continue;
    // Track nested components (BEGIN:VALARM … END:VALARM) and ignore their lines.
    if (upper.startsWith('BEGIN:')) { subDepth++; continue; }
    if (upper.startsWith('END:')) { if (subDepth > 0) subDepth--; continue; }
    if (subDepth > 0) continue;
    // Split name/params from value at the first colon that is NOT inside a
    // quoted parameter (e.g. SUMMARY;ALTREP="cid:x":Title must split before
    // "Title", not inside the quoted "cid:x").
    let idx = -1;
    let inQuote = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') inQuote = !inQuote;
      else if (c === ':' && !inQuote) { idx = i; break; }
    }
    if (idx < 0) continue;
    const left = line.slice(0, idx);
    const value = line.slice(idx + 1);
    const [name, ...paramParts] = left.split(';');
    const rawParams = paramParts.join(';');
    const prop: Prop = { value, params: rawParams.toUpperCase(), rawParams };
    const key = name.toUpperCase();
    // EXDATE may repeat; every other property keeps its last value.
    if (key === 'EXDATE') cur.exdates.push(prop);
    else cur.props[key] = prop;
  }
  return out;
}

/** RFC-5545 TEXT unescape in ONE pass so an escaped backslash before 'n' (\\n)
 *  isn't mangled into a space by an earlier \n rule. */
function unescape(v: string): string {
  let out = '';
  for (let i = 0; i < v.length; i++) {
    if (v[i] === '\\' && i + 1 < v.length) {
      const c = v[++i];
      out += c === 'n' || c === 'N' ? '\n' : c; // \, \; \\ \n
    } else {
      out += v[i];
    }
  }
  return out.trim();
}

/** True only for an exact `VALUE=DATE` param — never `VALUE=DATE-TIME`. */
function isDateOnly(params: string): boolean {
  return /(^|;)VALUE=DATE(;|$)/.test(params);
}

/** ISO 8601 duration (PT1H30M, P1D) in hours, or null. */
function durationHours(value: string): number | null {
  const m = value.trim().match(/^\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return null;
  const [, w, d, h, mi, s] = m;
  return (+(w ?? 0)) * 168 + (+(d ?? 0)) * 24 + +(h ?? 0) + (+(mi ?? 0)) / 60 + (+(s ?? 0)) / 3600;
}

/** Whole quarter hours, floored at 15 min so a short event isn't an invisible block. */
function roundDuration(hrs: number): number {
  if (hrs > 0 && hrs <= 24) return Math.max(0.25, Math.round(hrs * 4) / 4);
  return 1; // missing, backwards or multi-day → keep a 1h marker on the start day
}

function spanHours(comp: Component, start: Stamp): number {
  const dtend = stampOf(comp.props.DTEND);
  if (dtend) return (stampToDate(dtend).getTime() - stampToDate(start).getTime()) / 3_600_000;
  const dur = comp.props.DURATION ? durationHours(comp.props.DURATION.value) : null;
  return dur ?? 0;
}

/** One calendar event from a component, placed at `at` (an occurrence), default its own DTSTART. */
function buildEvent(comp: Component, at?: Stamp, instance?: string): ParsedEvent | null {
  const start = at ?? stampOf(comp.props.DTSTART);
  if (!start) return null;
  const when = stampToDate(start);
  const own = stampOf(comp.props.DTSTART);
  // An all day event is a dot on the day, never a 24 hour block from 9am.
  const duration = own && !own.allDay ? roundDuration(spanHours(comp, own)) : 1;
  const title = unescape(comp.props.SUMMARY?.value ?? '(untitled)').slice(0, MAX_TITLE_CHARS);
  const startTime = start.allDay ? 9 : when.getHours() + when.getMinutes() / 60;
  const date = localKey(when);
  // Fallback id includes the time so two same-title, same-day events at
  // different times aren't deduped into one.
  const uid = comp.props.UID?.value?.trim() || `${title}_${date}_${startTime}`;
  return {
    key: instance ? `${uid}#${instance}` : uid,
    uid,
    title,
    date,
    startTime,
    duration,
    description: comp.props.DESCRIPTION ? unescape(comp.props.DESCRIPTION.value).slice(0, MAX_DESCRIPTION_CHARS) : undefined,
    allDay: start.allDay,
  };
}

interface Rule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count?: number;
  until?: Date;
  byDay?: { n: number; dow: number }[];
  byMonthDay?: number[];
  byMonth?: number[];
  weekStart: number;
}

const DOW: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

/** A rule, or null for one we cannot expand honestly, which then imports as its first date. */
function parseRule(value: string): Rule | null {
  const parts: Record<string, string> = {};
  for (const piece of value.split(';')) {
    const [k, v] = piece.split('=');
    if (k && v) parts[k.toUpperCase()] = v.toUpperCase();
  }
  const freq = parts.FREQ;
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return null;
  if (parts.BYSETPOS || parts.BYHOUR || parts.BYMINUTE || parts.BYSECOND || parts.BYWEEKNO || parts.BYYEARDAY) return null;
  const interval = parts.INTERVAL ? parseInt(parts.INTERVAL, 10) : 1;
  if (!Number.isInteger(interval) || interval < 1) return null;
  const rule: Rule = { freq, interval, weekStart: DOW[parts.WKST ?? 'MO'] ?? 1 };
  if (parts.COUNT) {
    const count = parseInt(parts.COUNT, 10);
    if (!Number.isInteger(count) || count < 1) return null;
    rule.count = count;
  }
  if (parts.UNTIL) {
    const until = parseStamp(parts.UNTIL, '', '');
    if (!until) return null;
    // A date only UNTIL includes that whole day.
    rule.until = until.allDay ? new Date(stampToDate(until).getTime() + 15 * 3_600_000) : stampToDate(until);
  }
  if (parts.BYDAY) {
    const days: { n: number; dow: number }[] = [];
    for (const piece of parts.BYDAY.split(',')) {
      const m = piece.match(/^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/);
      if (!m) return null;
      days.push({ n: m[1] ? parseInt(m[1], 10) : 0, dow: DOW[m[2]] });
    }
    rule.byDay = days;
  }
  const ints = (raw: string): number[] | null => {
    const list = raw.split(',').map((x) => parseInt(x, 10));
    return list.every(Number.isInteger) ? list : null;
  };
  if (parts.BYMONTHDAY) {
    const list = ints(parts.BYMONTHDAY);
    if (!list) return null;
    rule.byMonthDay = list;
  }
  if (parts.BYMONTH) {
    const list = ints(parts.BYMONTH);
    if (!list) return null;
    rule.byMonth = list;
  }
  return rule;
}

function dayNumber(y: number, mo: number, d: number): number {
  return Math.floor(utcMs(y, mo, d, 0, 0, 0) / DAY_MS);
}

function daysInMonth(y: number, mo: number): number {
  return new Date(utcMs(y, mo + 1, 0, 0, 0, 0)).getUTCDate();
}

function ruleMatches(rule: Rule, st: Stamp, startDay: number, y: number, mo: number, d: number, day: number): boolean {
  const dow = ((day + 4) % 7 + 7) % 7; // day 0 was a Thursday
  if (rule.byMonth && !rule.byMonth.includes(mo + 1)) return false;
  const dim = daysInMonth(y, mo);
  const monthDayOk = !rule.byMonthDay || rule.byMonthDay.some((md) => (md > 0 ? d === md : d === dim + md + 1));
  const dayOk =
    !rule.byDay ||
    rule.byDay.some((b) => {
      if (b.dow !== dow) return false;
      if (b.n === 0) return true;
      return b.n > 0 ? Math.floor((d - 1) / 7) + 1 === b.n : Math.floor((dim - d) / 7) + 1 === -b.n;
    });
  switch (rule.freq) {
    case 'DAILY':
      return (day - startDay) % rule.interval === 0 && dayOk && monthDayOk;
    case 'WEEKLY': {
      const weekOf = (n: number) => n - ((((n + 4) % 7 + 7) % 7 - rule.weekStart + 7) % 7);
      if (((weekOf(day) - weekOf(startDay)) / 7) % rule.interval !== 0) return false;
      return rule.byDay ? dayOk : dow === (((startDay + 4) % 7 + 7) % 7);
    }
    case 'MONTHLY': {
      if (((y - st.y) * 12 + mo - st.mo) % rule.interval !== 0) return false;
      if (rule.byDay || rule.byMonthDay) return dayOk && monthDayOk;
      return d === st.d;
    }
    case 'YEARLY': {
      if ((y - st.y) % rule.interval !== 0) return false;
      if (!rule.byMonth && !rule.byDay && !rule.byMonthDay) return mo === st.mo && d === st.d;
      if (rule.byDay || rule.byMonthDay) return dayOk && monthDayOk && (rule.byMonth !== undefined || mo === st.mo);
      return d === st.d;
    }
  }
}

/** The occurrences of a rule from `fromDay` to `toDay`, walked by calendar day in the feed's own zone. */
function expandRule(rule: Rule, st: Stamp, fromDay: number, toDay: number, budget: { days: number }): Stamp[] {
  const out: Stamp[] = [];
  const startDay = dayNumber(st.y, st.mo, st.d);
  // COUNT has to be counted from the start; anything else can skip the past.
  let day = rule.count !== undefined ? startDay : Math.max(startDay, fromDay);
  let seen = 0;
  for (; day <= toDay; day++) {
    if (budget.days-- <= 0) break;
    const at = new Date(day * DAY_MS);
    const y = at.getUTCFullYear();
    const mo = at.getUTCMonth();
    const d = at.getUTCDate();
    if (!ruleMatches(rule, st, startDay, y, mo, d, day)) continue;
    const occ: Stamp = { ...st, y, mo, d };
    if (rule.until && stampToDate(occ).getTime() > rule.until.getTime()) break;
    seen++;
    if (day >= fromDay) out.push(occ);
    if (rule.count !== undefined && seen >= rule.count) break;
    if (out.length >= MAX_EVENTS_PER_FEED) break;
  }
  return out;
}

function exdateKeys(comp: Component): Set<string> {
  const keys = new Set<string>();
  for (const prop of comp.exdates) {
    for (const value of prop.value.split(',')) {
      const st = parseStamp(value.trim(), prop.params, prop.rawParams);
      if (!st) continue;
      keys.add(ymd(st));
      if (!st.allDay) keys.add(String(stampToDate(st).getTime()));
    }
  }
  return keys;
}

const isCancelled = (comp: Component) => comp.props.STATUS?.value.trim().toUpperCase() === 'CANCELLED';

/**
 * Parse ICS text into concrete events: repeating ones expanded from `since`,
 * EXDATE removed, RECURRENCE-ID overrides applied, cancelled ones dropped.
 * Sorted by date, so a cap keeps the soonest.
 */
function parseICS(ics: string, since: Date, now: Date): ParsedEvent[] {
  const comps = parseComponents(ics);
  const events: ParsedEvent[] = [];
  const masters = new Map<string, Component>();
  const overrides = new Map<string, Map<string, Component>>();

  for (const comp of comps) {
    const first = buildEvent(comp);
    if (!first) continue;
    const recurrenceId = stampOf(comp.props['RECURRENCE-ID']);
    if (recurrenceId) {
      const forUid = overrides.get(first.uid) ?? new Map<string, Component>();
      forUid.set(occurrenceKey(recurrenceId), comp);
      overrides.set(first.uid, forUid);
    } else if (!masters.has(first.uid)) {
      masters.set(first.uid, comp);
    }
  }

  const sinceDay = Math.floor(utcMs(since.getFullYear(), since.getMonth(), since.getDate(), 0, 0, 0) / DAY_MS);
  const today = Math.floor(utcMs(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0) / DAY_MS);
  const budget = { days: WALK_BUDGET_DAYS };

  for (const [uid, comp] of masters) {
    const forUid = overrides.get(uid);
    if (isCancelled(comp)) {
      overrides.delete(uid);
      continue;
    }
    const rule = comp.props.RRULE ? parseRule(comp.props.RRULE.value) : null;
    const start = stampOf(comp.props.DTSTART);
    if (!rule || !start) {
      const ev = buildEvent(comp);
      if (ev) events.push(ev);
      continue;
    }
    const excluded = exdateKeys(comp);
    const toDay = Math.max(today, dayNumber(start.y, start.mo, start.d)) + SERIES_WINDOW_DAYS;
    for (const occ of expandRule(rule, start, sinceDay - 1, toDay, budget)) {
      const key = occurrenceKey(occ);
      if (excluded.has(key) || excluded.has(ymd(occ))) continue;
      const override = forUid?.get(key);
      if (override) {
        forUid?.delete(key);
        if (isCancelled(override)) continue;
        const ev = buildEvent(override, undefined, key);
        if (ev) events.push(ev);
        continue;
      }
      const ev = buildEvent(comp, occ, key);
      if (ev) events.push(ev);
    }
  }

  // Overrides with no occurrence to replace: a one-off move of a plain event,
  // or an instance whose series sits outside the window.
  for (const forUid of overrides.values()) {
    for (const [key, comp] of forUid) {
      if (isCancelled(comp)) continue;
      const ev = buildEvent(comp, undefined, key);
      if (ev) events.push(ev);
    }
  }

  return events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.startTime - b.startTime));
}

/** Read a response body, refusing one past the limit before it reaches memory whole. */
async function readCapped(res: Response): Promise<string> {
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > MAX_FEED_BYTES) throw new Error('That calendar feed is too large.');
  const reader = res.body?.getReader?.();
  if (!reader) {
    const text = await res.text();
    if (text.length > MAX_FEED_BYTES) throw new Error('That calendar feed is too large.');
    return text;
  }
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_FEED_BYTES) {
      void reader.cancel().catch(() => undefined);
      throw new Error('That calendar feed is too large.');
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/** Normalize webcal:// and fetch the feed text, within a time and size limit. */
export async function fetchICS(url: string): Promise<string> {
  const normalized = url.trim().replace(/^webcal:\/\//i, 'https://');
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(normalized, { signal: abort.signal });
    if (!res.ok) throw new Error(`Feed responded ${res.status}`);
    const text = await readCapped(res);
    if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error('That URL did not return a calendar (.ics) feed.');
    // A cut off download would otherwise read as events having left the feed.
    if (!/END:VCALENDAR/i.test(text)) throw new Error('That calendar feed came back incomplete.');
    return text;
  } catch (e) {
    if (abort.signal.aborted) throw new Error('That calendar took too long to answer.');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function hash32(text: string, seed: number): string {
  let h = seed;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/**
 * The externalId prefix for a feed's events. Taken from the URL, so every
 * install of one feed agrees on it, and hashed, because a feed URL is a
 * capability token and event records sync.
 */
export function feedEventPrefix(url: string): string {
  const normalized = normalizeFeedUrl(url);
  return `ics:${hash32(normalized, 5381)}${hash32(normalized, 52711)}:`;
}

export interface ImportResult {
  added: number;
  skipped: number;
  total: number;
  /** Set when a feed was reconciled. */
  updated?: number;
  removed?: number;
  /** Events with an alarm whose day or time changed: the caller moves the alarm. */
  moved?: CalendarEvent[];
}

/**
 * Import events from ICS text into the calendar, de-duping against what's already
 * there (by external UID, or title+date+time). Imported events are tagged
 * source: 'import' so they're distinguishable.
 *
 * With `feedPrefix` the feed is reconciled against the events it owns: changed
 * fields are applied and, given `deleteEvent`, what left the feed goes too.
 */
export function importEventsFromICS(opts: {
  ics: string;
  color: string;
  existing: CalendarEvent[];
  addEvent: (e: Omit<CalendarEvent, 'id'>) => CalendarEvent;
  /** Lets a re-sync mark events imported before the allDay flag existed. */
  updateEvent?: (id: string, updates: Partial<CalendarEvent>) => void;
  deleteEvent?: (id: string) => void;
  /** From feedEventPrefix: this is a subscribed feed, not a one-off import. */
  feedPrefix?: string;
  /** Only import events on/after this date (defaults to 30 days ago). */
  since?: Date;
  /** Only import events on/before this date. */
  until?: Date;
  now?: Date;
}): ImportResult {
  const { ics, color, existing, addEvent, feedPrefix } = opts;
  const now = opts.now ?? new Date();
  const since = opts.since ?? new Date(now.getTime() - 30 * DAY_MS);
  const sinceKey = localKey(since);
  const untilKey = opts.until ? localKey(opts.until) : null;

  const parsed = parseICS(ics, since, now);
  const inWindow = parsed.filter((p) => p.date >= sinceKey && (!untilKey || p.date <= untilKey));
  const list = inWindow.slice(0, MAX_EVENTS_PER_FEED);
  const truncated = inWindow.length > list.length;

  if (feedPrefix) {
    return reconcileFeed(opts, feedPrefix, list, truncated, parsed.length, sinceKey, untilKey);
  }

  const seenUids = new Set(existing.map((e) => e.externalId).filter(Boolean) as string[]);
  const seenKeys = new Set(existing.map((e) => `${e.title}|${e.date}|${e.startTime}`));

  let added = 0;
  let skipped = 0;
  for (const p of list) {
    const key = `${p.title}|${p.date}|${p.startTime}`;
    if (seenUids.has(p.key) || seenKeys.has(key)) {
      if (p.allDay && opts.updateEvent) {
        const old = existing.find((e) => e.externalId === p.key);
        if (old && !old.allDay) opts.updateEvent(old.id, { allDay: true });
      }
      skipped++;
      continue;
    }
    addEvent({
      title: p.title,
      description: p.description,
      ...intakeActionable(p.description),
      date: p.date,
      startTime: p.startTime,
      duration: p.duration,
      color,
      source: 'import',
      externalId: p.key,
      ...(p.allDay ? { allDay: true } : {}),
    });
    seenUids.add(p.key);
    seenKeys.add(key);
    added++;
  }
  return { added, skipped, total: parsed.length };
}

function reconcileFeed(
  opts: Parameters<typeof importEventsFromICS>[0],
  prefix: string,
  list: ParsedEvent[],
  truncated: boolean,
  total: number,
  sinceKey: string,
  untilKey: string | null,
): ImportResult {
  const { existing, addEvent, updateEvent, deleteEvent, color } = opts;
  const owned = new Map<string, CalendarEvent>();
  // Events from before the feed key existed carry the bare UID: adopted, not doubled.
  const legacy = new Map<string, CalendarEvent>();
  const seenKeys = new Set<string>();
  for (const e of existing) {
    const id = e.externalId;
    if (id?.startsWith(prefix)) owned.set(id, e);
    else if (e.source === 'import' && id && !MIRROR_ID.test(id) && !id.startsWith('ics:')) legacy.set(id, e);
    else seenKeys.add(`${e.title}|${e.date}|${e.startTime}`);
  }

  const wanted = new Set<string>();
  const moved: CalendarEvent[] = [];
  let added = 0;
  let skipped = 0;
  let updated = 0;
  let removed = 0;

  for (const p of list) {
    const externalId = `${prefix}${p.key}`;
    if (wanted.has(externalId)) continue;
    wanted.add(externalId);
    let current = owned.get(externalId);
    const adopted = !current && legacy.get(p.uid);
    if (adopted) {
      legacy.delete(p.uid);
      current = adopted;
    }
    if (current) {
      const changes: Partial<CalendarEvent> = {};
      if (current.title !== p.title) changes.title = p.title;
      if ((current.description ?? '') !== (p.description ?? '')) changes.description = p.description;
      if (current.date !== p.date) changes.date = p.date;
      if (current.startTime !== p.startTime) changes.startTime = p.startTime;
      if (current.duration !== p.duration) changes.duration = p.duration;
      if (!!current.allDay !== p.allDay) changes.allDay = p.allDay;
      const changed = Object.keys(changes).length > 0;
      if ((changed || adopted) && updateEvent) {
        updateEvent(current.id, adopted ? { ...changes, externalId } : changes);
      }
      if (changed) updated++;
      else skipped++;
      if (current.notificationId && ('date' in changes || 'startTime' in changes)) {
        moved.push({ ...current, ...changes });
      }
      continue;
    }
    const key = `${p.title}|${p.date}|${p.startTime}`;
    if (seenKeys.has(key)) {
      skipped++;
      continue;
    }
    addEvent({
      title: p.title,
      description: p.description,
      ...intakeActionable(p.description),
      date: p.date,
      startTime: p.startTime,
      duration: p.duration,
      color,
      source: 'import',
      externalId,
      ...(p.allDay ? { allDay: true } : {}),
    });
    seenKeys.add(key);
    added++;
  }

  // Past the window or past the cap, the feed says nothing either way.
  if (deleteEvent && !truncated) {
    for (const [externalId, e] of owned) {
      if (wanted.has(externalId) || e.date < sinceKey || (untilKey && e.date > untilKey)) continue;
      deleteEvent(e.id);
      removed++;
    }
  }
  return { added, skipped, total, updated, removed, moved };
}

/** The events a feed put on the calendar, for removing them with the feed. */
export function eventsOfFeed(events: CalendarEvent[], url: string): CalendarEvent[] {
  const prefix = feedEventPrefix(url);
  return events.filter((e) => e.externalId?.startsWith(prefix));
}

/**
 * Feed copies that came from two installs of the same feed, which account sync
 * unions because their record ids differ. The kept copy is the lowest id so two
 * devices always agree and never delete each other's. Direct calendar
 * connections keep their own reconcile and are left out.
 */
export function duplicateImportIds(events: CalendarEvent[]): string[] {
  const keep = new Map<string, CalendarEvent>();
  const drop: string[] = [];
  const slots = new Set<string>();
  const feedEvents = events.filter((e) => e.source === 'import' && e.externalId && !MIRROR_ID.test(e.externalId));
  for (const e of [...feedEvents].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const id = e.externalId as string;
    if (!keep.has(id)) keep.set(id, e);
    else drop.push(e.id);
    if (id.startsWith('ics:')) slots.add(`${e.title}|${e.date}|${e.startTime}`);
  }
  // A bare UID copy from before the feed key, sitting on a keyed copy.
  for (const [id, e] of keep) {
    if (!id.startsWith('ics:') && slots.has(`${e.title}|${e.date}|${e.startTime}`)) drop.push(e.id);
  }
  return drop;
}

/** Feed rows for a URL that already has one, lowest id kept for the same reason. */
export function duplicateFeedIds(feeds: { id: string; url: string }[]): string[] {
  const seen = new Set<string>();
  const drop: string[] = [];
  for (const f of [...feeds].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const url = normalizeFeedUrl(f.url);
    if (seen.has(url)) drop.push(f.id);
    else seen.add(url);
  }
  return drop;
}
