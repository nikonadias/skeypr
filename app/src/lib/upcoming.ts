import type { CalendarEvent } from '@/lib/types';

/** Local yyyy-mm-dd for a Date (avoids the UTC shift of toISOString). */
export function localDayKey(d: Date): string {
  const y = d.getFullYear();
  const m = `${d.getMonth() + 1}`.padStart(2, '0');
  const day = `${d.getDate()}`.padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Pure: is this event still ahead at `now`? A past day is over; today is over
 * once the event has ended; a later day is ahead. Eli, 2026-11-03: "past
 * events are still populating on my weekly calendar. I should only have
 * that drop down come through when it is upcoming, other than that it can
 * just live on the calendar." The wheel keeps every event; the week list
 * keeps the ones that have not happened yet.
 */
export function eventIsUpcoming(e: Pick<CalendarEvent, 'date' | 'startTime' | 'duration'>, now: Date): boolean {
  const k = e.date.slice(0, 10);
  const nowKey = localDayKey(now);
  if (k !== nowKey) return k > nowKey;
  return e.startTime + e.duration > now.getHours() + now.getMinutes() / 60;
}
