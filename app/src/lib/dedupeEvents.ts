import { isAllDay } from '@/lib/calendarUtils';
import type { CalendarEvent } from '@/lib/types';

/**
 * One event per thing that is actually happening (Eli, 2026-11-18: "being able
 * to detect duplicate events and not populating them like multiple calendars
 * have thanksgiving on them so now i have two thanksgivings on my calendar").
 *
 * Display only: nothing is deleted from the store, so turning a calendar off
 * brings its copy back as the one that shows.
 *
 * Two events on the same date are the same thing when
 *  - both last the whole day and one's name holds the other's once accents,
 *    case, punctuation and a trailing "Day" are set aside ("Thanksgiving" and
 *    "Thanksgiving Day", "Día de la Revolución" twice), or
 *  - both are timed, start at the same time, run the same length and have the
 *    same name.
 * The first one in the list is the one kept, so a person's own event wins
 * over a feed's copy of it (their events are stored before imports land).
 */
function plain(title: string): string {
  return title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(day|dia de|dia del|dia)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function dedupeForDisplay(events: CalendarEvent[]): CalendarEvent[] {
  const byDate = new Map<string, { name: string; whole: boolean; e: CalendarEvent }[]>();
  const out: CalendarEvent[] = [];
  for (const e of events) {
    const date = e.date.slice(0, 10);
    const whole = isAllDay(e);
    const name = plain(e.title);
    const seen = byDate.get(date) ?? [];
    if (!byDate.has(date)) byDate.set(date, seen);
    const twin =
      name.length > 0 &&
      seen.some((s) =>
        whole
          ? s.whole && (s.name === name || (Math.min(s.name.length, name.length) >= 4 && (s.name.includes(name) || name.includes(s.name))))
          : !s.whole && s.name === name && s.e.startTime === e.startTime && s.e.duration === e.duration,
      );
    if (twin) continue;
    seen.push({ name, whole, e });
    out.push(e);
  }
  return out.length === events.length ? events : out;
}
