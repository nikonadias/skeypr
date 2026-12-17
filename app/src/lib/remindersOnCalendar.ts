import { dayKey } from '@/lib/calendarUtils';
import { reminderOccursOn } from '@/lib/reminderOccurrences';
import type { CalendarEvent, Reminder, ReminderCategory } from '@/lib/types';

/**
 * Reminders as things the calendar can draw (Eli, 2026-11-18: "we should have
 * reminders populate on the calendar as well"). Display only: nothing is
 * written to the event store, and a tap on one opens the reminder, not an
 * event (see reminderIdOf).
 *
 * One entry per day a reminder occurs on, inside a window around today. A
 * reminder with a time is a short block at that time; one without is a whole
 * day entry, which the line above the selector reads out. Left out: reminders
 * already done, and the ones that repeat every few minutes or hours, which
 * would paint the whole day.
 */
const PREFIX = 'rem:';
const BACK_DAYS = 45;
const AHEAD_DAYS = 120;
const DEFAULT_COLOR = '#90CAF9';
const DEFAULT_HOURS = 0.5;

const hours = (hhmm: string | undefined): number | null => {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(':').map((n) => parseInt(n, 10));
  return Number.isInteger(h) && Number.isInteger(m) && h! >= 0 && h! <= 23 && m! >= 0 && m! <= 59 ? h! + m! / 60 : null;
};

export function isReminderEvent(e: { id: string }): boolean {
  return e.id.startsWith(PREFIX);
}

/** The reminder behind a calendar entry made here, or null for a real event. */
export function reminderIdOf(e: { id: string }): string | null {
  if (!isReminderEvent(e)) return null;
  const rest = e.id.slice(PREFIX.length);
  const cut = rest.lastIndexOf(':');
  return cut > 0 ? rest.slice(0, cut) : null;
}

export function remindersAsEvents(reminders: Reminder[], categories: ReminderCategory[], now: Date = new Date()): CalendarEvent[] {
  const live = reminders.filter((r) => {
    if (r.completed) return false;
    const rec = r.recurrence;
    return !(rec?.type === 'custom' && (rec.customUnit === 'minutes' || rec.customUnit === 'hours'));
  });
  if (live.length === 0) return [];
  const colorOf = new Map(categories.map((c) => [c.id, c.color]));
  const out: CalendarEvent[] = [];
  for (let offset = -BACK_DAYS; offset <= AHEAD_DAYS; offset++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    const date = dayKey(day);
    for (const r of live) {
      if (!reminderOccursOn(r, day)) continue;
      const start = hours(r.startTime);
      const end = hours(r.endTime);
      out.push({
        id: `${PREFIX}${r.id}:${date}`,
        title: r.title,
        description: r.description,
        date,
        startTime: start ?? 0,
        duration: start === null ? 24 : end !== null && end > start ? Math.max(0.25, end - start) : DEFAULT_HOURS,
        color: (r.categoryId && colorOf.get(r.categoryId)) || DEFAULT_COLOR,
        allDay: start === null,
      });
    }
  }
  return out;
}
