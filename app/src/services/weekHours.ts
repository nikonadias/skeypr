/**
 * Pure week-aggregation helpers behind the "Your Data" dashboard (src/app/you.tsx).
 *
 * Merges the two sources of "actual time" Skeypr has into hours-per-Element:
 *  - CalendarEvents (planned blocks the user logged; same date logic as
 *    HabitsView's "Time this week" section), via event.elementId + duration, and
 *  - tracked Sessions (real measured time), via session.linkedElementId +
 *    (endedAt - startedAt), filtered through statableSessions so accidental
 *    taps and forgotten multi-day timers can't wreck the bars.
 *
 * All functions are pure (no storage, no platform APIs) so they are fully
 * unit-testable (see __tests__/weekHours.test.ts).
 */

import type { CalendarEvent, Element } from '@/lib/types';
import { statableSessions } from '@/services/sessionStats';
import { sessionDurationMs, type Session, type SessionKind } from '@/types/sessions';

const HOUR_MS = 3_600_000;

/** Round to one decimal for display. */
export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** "HH:MM" -> fractional hours (0–24). */
function parseClock(hhmm: string): number {
  const [h, m] = (hhmm || '0:00').split(':').map((n) => parseInt(n, 10));
  return (Number.isFinite(h) ? h : 0) + (Number.isFinite(m) ? m : 0) / 60;
}

/** Hours in one HH:mm–HH:mm range; overnight ranges (22:00→06:00) wrap past midnight. */
function rangeHours(startTime: string, endTime: string): number {
  const d = parseClock(endTime) - parseClock(startTime);
  return d >= 0 ? d : d + 24;
}

/**
 * Weekly hours this Element's schedules intend — its slice of the "perfect
 * week". Mirrors idealWeeklyHours in src/ai/insights.ts, including the
 * migration fallback for legacy elements with top-level ranges/days.
 */
export function plannedWeeklyHours(el: Element): number {
  let total = 0;
  for (const s of el.schedules ?? []) {
    const perDay = (s.timeRanges ?? []).reduce((sum, tr) => sum + rangeHours(tr.startTime, tr.endTime), 0);
    total += perDay * (s.activeDays?.length ?? 0);
  }
  if (total === 0 && el.timeRanges?.length) {
    const perDay = el.timeRanges.reduce((sum, tr) => sum + rangeHours(tr.startTime, tr.endTime), 0);
    total = perDay * (el.activeDays?.length ?? 7);
  }
  return total;
}

/**
 * Does an event's day fall within [weekStart, weekEnd]? Parses the yyyy-mm-dd
 * prefix as a LOCAL date (same logic as HabitsView.tsx) so a UTC "Z" suffix
 * can't shift the event into the wrong week.
 */
export function eventDayInWeek(isoDate: string, weekStart: Date, weekEnd: Date): boolean {
  const [y, m, d] = (isoDate ?? '').slice(0, 10).split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return false;
  // setFullYear so years 0–99 aren't remapped to 1900–1999 by the Date ctor.
  const dt = new Date(2000, 0, 1);
  dt.setFullYear(y, m - 1, d);
  dt.setHours(0, 0, 0, 0);
  return dt >= weekStart && dt <= weekEnd;
}

function startedInWeek(startedAt: string, weekStart: Date, weekEnd: Date): boolean {
  const t = new Date(startedAt).getTime();
  return Number.isFinite(t) && t >= weekStart.getTime() && t <= weekEnd.getTime();
}

export interface ElementWeekHours {
  /** Hours from calendar events tagged with this element. */
  eventHours: number;
  /** Hours from closed tracked sessions linked to this element. */
  sessionHours: number;
  /** eventHours + sessionHours. */
  totalHours: number;
}

export interface AggregateWeekHoursInput {
  events: Pick<CalendarEvent, 'date' | 'elementId' | 'duration'>[];
  sessions: Session[];
  weekStart: Date;
  weekEnd: Date;
}

/**
 * Actual hours per Element for one week, merged from calendar events AND
 * tracked sessions. Events/sessions without an element link are ignored
 * (they have no bar to land in). Unrounded — round at display time.
 */
export function aggregateWeekHours(input: AggregateWeekHoursInput): Record<string, ElementWeekHours> {
  const { events, sessions, weekStart, weekEnd } = input;
  // Null-prototype map so an elementId like "__proto__"/"constructor" is a normal
  // key (not a prototype write that silently drops the hours).
  const out: Record<string, ElementWeekHours> = Object.create(null);
  const bucket = (elementId: string): ElementWeekHours =>
    (out[elementId] ??= { eventHours: 0, sessionHours: 0, totalHours: 0 });

  for (const e of events) {
    if (!e.elementId || !eventDayInWeek(e.date, weekStart, weekEnd)) continue;
    const b = bucket(e.elementId);
    // Clamp: a negative/NaN persisted duration must not draw a negative bar.
    b.eventHours += Number.isFinite(e.duration) ? Math.max(0, e.duration) : 0;
  }

  for (const s of statableSessions(sessions)) {
    if (!s.linkedElementId || !startedInWeek(s.startedAt, weekStart, weekEnd)) continue;
    const ms = sessionDurationMs(s);
    if (ms === null) continue;
    const b = bucket(s.linkedElementId);
    b.sessionHours += ms / HOUR_MS;
  }

  for (const b of Object.values(out)) b.totalHours = b.eventHours + b.sessionHours;
  return out;
}

export interface SessionKindTotal {
  kind: SessionKind;
  count: number;
  hours: number;
}

/**
 * This week's closed sessions grouped by kind with total hours, most time
 * first — the "Activities" section of the dashboard.
 */
export function sessionKindTotalsInWeek(
  sessions: Session[],
  weekStart: Date,
  weekEnd: Date,
): SessionKindTotal[] {
  const byKind = new Map<SessionKind, SessionKindTotal>();
  for (const s of statableSessions(sessions)) {
    if (!startedInWeek(s.startedAt, weekStart, weekEnd)) continue;
    const ms = sessionDurationMs(s);
    if (ms === null) continue;
    const row = byKind.get(s.kind) ?? { kind: s.kind, count: 0, hours: 0 };
    row.count += 1;
    row.hours += ms / HOUR_MS;
    byKind.set(s.kind, row);
  }
  return [...byKind.values()].sort((a, b) => b.hours - a.hours);
}

export interface PersonMetThisWeek {
  id: string;
  name: string;
  company?: string;
}

export interface WeekMeetSummary {
  /** Number of 'meet' touches logged this week (a person can be met twice). */
  meetCount: number;
  /** One row per contact met this week. */
  people: PersonMetThisWeek[];
}

/**
 * Outreach 'meet' touches within the week — the "People this week" section.
 */
export function meetsInWeek(
  contacts: { id: string; name: string; company?: string; touches: { kind: string; at: string }[] }[],
  weekStart: Date,
  weekEnd: Date,
): WeekMeetSummary {
  let meetCount = 0;
  const people: PersonMetThisWeek[] = [];
  for (const c of contacts) {
    const meets = c.touches.filter(
      (touch) => touch.kind === 'meet' && startedInWeek(touch.at, weekStart, weekEnd),
    );
    if (meets.length === 0) continue;
    meetCount += meets.length;
    people.push({ id: c.id, name: c.name, company: c.company });
  }
  return { meetCount, people };
}
