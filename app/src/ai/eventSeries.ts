import { localDay, needDay, parseDay } from '@/lib/goals';

/**
 * add_event's length and repeat, checked the same way on the phone and in the
 * agent eval. A semester of shifts was dozens of add_event calls until the
 * turn ran out of room (2026-12-16 eval); repeat makes it one.
 */

/** One add_event call puts at most this many events on the calendar. */
export const SERIES_MAX = 120;
export const EVENT_HOURS_MAX = 24;

/** A block's length in hours. Over a day is refused out loud: a silent cap told the model a week long break was on. */
export function needDuration(v: unknown, fallback = 1): number {
  const hours = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  if (hours > EVENT_HOURS_MAX) {
    throw new Error(
      `duration_hours is at most ${EVENT_HOURS_MAX}. For something that spans days, such as a trip or a break, add one event per day with repeat.`,
    );
  }
  return Math.max(0.25, hours);
}

/** Every day a series lands on, first day included. No repeat is just the one day. */
export function seriesDates(date: string, repeat: unknown): string[] {
  if (repeat === undefined || repeat === null) return [date];
  if (typeof repeat !== 'object' || Array.isArray(repeat)) throw new Error('repeat must be an object with until, and weekdays for a weekly series');
  const r = repeat as Record<string, unknown>;
  const until = needDay(r.until, 'repeat.until');
  if (until < date) throw new Error('repeat.until is before date');
  const start = parseDay(date);
  if (!start) throw new Error('date is not a real date');
  let days: Set<number>;
  if (r.weekdays === undefined || r.weekdays === null) days = new Set([start.getDay()]);
  else if (Array.isArray(r.weekdays) && r.weekdays.length > 0 && r.weekdays.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) {
    days = new Set(r.weekdays as number[]);
  } else throw new Error('repeat.weekdays must be a list of day numbers, 0 Sunday to 6 Saturday');
  const out: string[] = [];
  for (const d = new Date(start); localDay(d) <= until; d.setDate(d.getDate() + 1)) {
    if (!days.has(d.getDay())) continue;
    out.push(localDay(d));
    if (out.length > SERIES_MAX) throw new Error(`that series is more than ${SERIES_MAX} events; end it sooner or add it in two parts`);
  }
  if (out.length === 0) throw new Error('no day between date and repeat.until falls on those weekdays');
  return out;
}
