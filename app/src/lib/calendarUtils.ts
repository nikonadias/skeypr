// Calendar utility functions — pure date logic, ported verbatim from the Capacitor app.

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
export const MONTHS_SHORT = [
  'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN',
  'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC',
];

// Get the start of the week (Sunday) for a given date
export function getWeekStart(date: Date): Date {
  const d = new Date(date);
  const day = d.getDay();
  d.setDate(d.getDate() - day);
  d.setHours(0, 0, 0, 0);
  return d;
}

// Get the end of the week (Saturday) for a given date
export function getWeekEnd(date: Date): Date {
  const d = new Date(date);
  const day = d.getDay();
  d.setDate(d.getDate() + (6 - day));
  d.setHours(23, 59, 59, 999);
  return d;
}

// Get all days in a week starting from the week start
export function getWeekDays(weekStart: Date): Date[] {
  const days: Date[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(weekStart);
    d.setDate(weekStart.getDate() + i);
    days.push(d);
  }
  return days;
}

export function formatWeekRange(weekStart: Date, weekEnd: Date): string {
  const startMonth = MONTHS_SHORT[weekStart.getMonth()];
  const endMonth = MONTHS_SHORT[weekEnd.getMonth()];

  if (startMonth === endMonth) {
    return `${startMonth} ${weekStart.getDate()} - ${weekEnd.getDate()}`;
  }
  return `${startMonth} ${weekStart.getDate()} - ${endMonth} ${weekEnd.getDate()}`;
}

export function isSameDay(date1: Date, date2: Date): boolean {
  return (
    date1.getFullYear() === date2.getFullYear() &&
    date1.getMonth() === date2.getMonth() &&
    date1.getDate() === date2.getDate()
  );
}

export function getPreviousMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth() - 1, 1);
}

export function getNextMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth() + 1, 1);
}

/**
 * Build a traditional month grid: 6 rows × 7 columns of dates (Sun–Sat),
 * including trailing/leading days from adjacent months so every cell is filled.
 */
export function getMonthMatrix(date: Date): Date[][] {
  const firstOfMonth = new Date(date.getFullYear(), date.getMonth(), 1);
  const gridStart = getWeekStart(firstOfMonth); // back up to the Sunday
  const weeks: Date[][] = [];
  const cursor = new Date(gridStart);
  for (let w = 0; w < 6; w++) {
    const row: Date[] = [];
    for (let d = 0; d < 7; d++) {
      row.push(new Date(cursor));
      cursor.setDate(cursor.getDate() + 1);
    }
    weeks.push(row);
  }
  return weeks;
}

export const WEEKDAY_INITIALS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

/** Local yyyy-mm-dd key for a date (no timezone surprises). */
export function dayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Count consecutive days (ending today) where log[day] met the target.
 * Today not yet met doesn't break the streak — we count back from yesterday in that case.
 */
export function computeStreak(log: Record<string, number>, target: number): number {
  // A non-positive target is met by every day (0 >= 0), so the walk-back loop
  // below would never terminate — freezing the UI. Guard it.
  if (!(target > 0)) return 0;
  let streak = 0;
  const cursor = new Date();
  // If today isn't met yet, start counting from yesterday so the streak isn't prematurely 0.
  if ((log[dayKey(cursor)] ?? 0) < target) cursor.setDate(cursor.getDate() - 1);
  for (;;) {
    if ((log[dayKey(cursor)] ?? 0) >= target) {
      streak++;
      cursor.setDate(cursor.getDate() - 1);
    } else break;
  }
  return streak;
}

/** Events that fall on a given day, sorted by start time. */
/**
 * Does this event last the whole day? Imports from before the flag existed
 * are recognised by their shape: a feed's all-day entry was stored 24 hours long.
 */
export function isAllDay(e: { allDay?: boolean; source?: string; duration: number }): boolean {
  return e.allDay === true || (e.source === 'import' && e.duration >= 24);
}

export function eventsForDay<T extends { date: string; startTime: number }>(events: T[], day: Date): T[] {
  return events
    .filter((e) => isSameDay(parseDayKeyLocal(e.date), day))
    .sort((a, b) => a.startTime - b.startTime);
}

/** Hours of a timed event that run past its own midnight (0 when it ends on its day). */
export function spilloverHours(e: { startTime: number; duration: number }): number {
  return Math.min(24, Math.max(0, e.startTime + e.duration - 24));
}

/**
 * Timed events dated the day BEFORE `day` that run past midnight into it. The
 * day they started on clips them at midnight; `day` draws the rest from 0 to
 * spilloverHours (Eli, 2026-11-04: an event going into the next day is shown
 * on the following day, not on the same morning).
 */
export function spilloverEventsForDay<T extends { date: string; startTime: number; duration: number; allDay?: boolean; source?: string }>(
  events: T[],
  day: Date,
): T[] {
  const prev = new Date(day.getFullYear(), day.getMonth(), day.getDate() - 1);
  return events
    .filter((e) => !isAllDay(e) && spilloverHours(e) > 0 && isSameDay(parseDayKeyLocal(e.date), prev))
    .sort((a, b) => a.startTime - b.startTime);
}

/**
 * Parse a stored 'yyyy-mm-dd' (or ISO prefix) as LOCAL midnight. `new Date(iso)`
 * reads a bare date as UTC midnight, which is the previous local day in every
 * US timezone — so events bucketed that way land a day early (Miami). Years are
 * written out in full (setFullYear) so 2-digit-year mapping can't strike either.
 */
export function parseDayKeyLocal(iso: string): Date {
  const [y, m, d] = (iso ?? '').slice(0, 10).split('-').map((n) => parseInt(n, 10));
  const dt = new Date(2000, 0, 1);
  dt.setFullYear(Number.isFinite(y) ? y : 1970, (Number.isFinite(m) ? m : 1) - 1, Number.isFinite(d) ? d : 1);
  dt.setHours(0, 0, 0, 0);
  return dt;
}
