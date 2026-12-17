import { dayKey } from './calendarUtils';
import type { Reminder, ReminderRecurrence } from './types';

/**
 * Recurrence → concrete dates. Reminders store one base `date` plus a
 * `recurrence`; until now every view filtered on the base date alone, so a
 * "pay rent monthly" reminder silently vanished after its first week. These
 * pure helpers answer "does/when does this reminder occur in [start, end]?"
 * so the agenda, to-do list and reminders bar can show every cycle.
 *
 * Day-of-month rules follow iOS notification semantics: a monthly reminder on
 * the 31st occurs only in months that have a 31st.
 */

/**
 * 'yyyy-mm-dd' → local-midnight Date (never UTC-shifted, unlike new Date(iso)).
 * Uses setFullYear so years 0–99 aren't remapped to 1900–1999 by the Date
 * constructor's two-digit-year rule; returns an Invalid Date for unparseable
 * input so callers can guard rather than silently landing on 1970.
 */
export function parseDayKey(iso: string): Date {
  const [y, m, d] = (iso ?? '').split('-').map((n) => parseInt(n, 10));
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return new Date(NaN);
  const dt = new Date(2000, 0, 1);
  dt.setFullYear(y, m - 1, d);
  dt.setHours(0, 0, 0, 0);
  return dt;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole days from a to b using local dates (DST-safe via UTC noon anchor). */
function daysBetween(a: Date, b: Date): number {
  const ua = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const ub = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((ub - ua) / DAY_MS);
}

function monthsBetween(a: Date, b: Date): number {
  return (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
}

/** Does `r` occur on the calendar day `day` (time-of-day ignored)? */
export function reminderOccursOn(r: Reminder, day: Date): boolean {
  const base = parseDayKey(r.date);
  // Corrupt base/target date: fall back to "occurs only on a matching stored
  // date" — never claim it occurs (which for daily would flood every view).
  if (Number.isNaN(base.getTime()) || !(day instanceof Date) || Number.isNaN(day.getTime())) return false;
  const diff = daysBetween(base, day);
  if (diff < 0) return false;
  if (r.endDate) {
    const end = parseDayKey(r.endDate);
    // A malformed endDate must NOT silently hide the reminder forever — ignore it.
    if (!Number.isNaN(end.getTime()) && daysBetween(end, day) > 0) return false;
  }

  const rec: ReminderRecurrence = r.recurrence ?? { type: 'once' };
  switch (rec.type) {
    case 'daily':
      return true;
    case 'weekly':
      return diff % 7 === 0;
    case 'bi-weekly':
      return diff % 14 === 0;
    case 'monthly':
      return day.getDate() === base.getDate();
    case 'quarterly':
      return day.getDate() === base.getDate() && monthsBetween(base, day) % 3 === 0;
    case 'semi-annually':
      return day.getDate() === base.getDate() && monthsBetween(base, day) % 6 === 0;
    case 'yearly':
      return day.getDate() === base.getDate() && day.getMonth() === base.getMonth();
    case 'custom': {
      const rawInterval = rec.customInterval;
      const interval = Number.isFinite(rawInterval) ? Math.max(1, Math.floor(rawInterval as number)) : 1;
      switch (rec.customUnit ?? 'days') {
        case 'hours':
          // Sub-day cadence → it fires at least once every day from the base on.
          return true;
        case 'weeks':
          return diff % (7 * interval) === 0;
        case 'months':
          return day.getDate() === base.getDate() && monthsBetween(base, day) % interval === 0;
        case 'days':
        default:
          return diff % interval === 0;
      }
    }
    case 'once':
    default:
      // 'once' AND any unknown/corrupt persisted type → occurs on its own day
      // (never vanishes entirely from the calendar).
      return diff === 0;
  }
}

/**
 * First day in [start, end] (inclusive, local days) on which `r` occurs, as a
 * 'yyyy-mm-dd' key — or null when it never does. Views use this both to filter
 * a range and to place the occurrence under the RIGHT day (a monthly reminder
 * shows under the 15th of THIS month, not its original creation date).
 */
export function firstOccurrenceInRange(r: Reminder, start: Date, end: Date): string | null {
  const from = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const span = daysBetween(from, end);
  if (span < 0) return null;
  // Ranges here are a day, a week, or a month view — capped defensively.
  for (let i = 0; i <= Math.min(span, 62); i++) {
    const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i);
    if (reminderOccursOn(r, d)) return dayKey(d);
  }
  return null;
}
