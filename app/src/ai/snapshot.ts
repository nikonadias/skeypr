import type { CalendarEvent, Reminder, ReminderRecurrence } from '@/lib/types';
import { isHealthEvent } from '@/services/sync/specs';

import { scrubForCloud } from './privacy';

/**
 * The slice of the calendar a connected assistant is allowed to see: the next
 * two weeks, titles and times, nothing else.
 *
 * It is a SNAPSHOT the app pushes rather than something the server reads,
 * which is the whole point. Skeypr's relay holds no credential for the
 * person's Firestore data; it can only ever see what the app deliberately
 * handed it, under the same Skeypr AI consent, and the person can stop it by
 * disconnecting or turning AI capture off.
 *
 * What never goes in THIS snapshot: descriptions, attachments, journal
 * entries, anything in the Vault, and every record outside the window.
 * Contacts and call notes are separate shares with their own scopes and
 * their own builders (./contactsShare, ./notesShare); neither rides here.
 */

export const SNAPSHOT_DAYS = 14;
export const SNAPSHOT_MAX_ITEMS = 120;

export interface SnapshotItem {
  id: string;
  title: string;
  time?: string;
  durationHours?: number;
  completed?: boolean;
  repeats?: string;
}

export interface SnapshotDay {
  date: string;
  events: SnapshotItem[];
  reminders: SnapshotItem[];
}

export interface CalendarSnapshot {
  capturedAt: number;
  today: string;
  timezone: string;
  days: SnapshotDay[];
}

export function toISODate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 9.5 → "09:30". The app stores event starts as a decimal hour. */
export function hourToClock(hour: number): string {
  const safe = Math.min(23.983, Math.max(0, hour));
  const h = Math.floor(safe);
  const m = Math.round((safe - h) * 60);
  return m === 60 ? `${String(h + 1).padStart(2, '0')}:00` : `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

const UNIT_WORD: Record<string, string> = {
  minutes: 'minutes',
  hours: 'hours',
  days: 'days',
  weeks: 'weeks',
  months: 'months',
};
const DAY_NAME = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * A short English phrase for a repeat, e.g. "every 30 minutes" or
 * "weekly on Mon, Wed, Fri". Deliberately not localized: it is read by a
 * model, which will say it back in the person's own language.
 */
export function repeatLabel(r: ReminderRecurrence | undefined): string | undefined {
  if (!r || r.type === 'once') return undefined;
  if (r.type === 'custom') {
    const unit = r.customUnit ? UNIT_WORD[r.customUnit] : undefined;
    if (!unit || !r.customInterval) return undefined;
    const n = r.customInterval;
    return `every ${n} ${n === 1 ? unit.replace(/s$/, '') : unit}`;
  }
  const named: Record<string, string> = {
    daily: 'daily',
    weekly: 'weekly',
    'bi-weekly': 'every 2 weeks',
    monthly: 'monthly',
    quarterly: 'every 3 months',
    'semi-annually': 'every 6 months',
    yearly: 'yearly',
  };
  const base = named[r.type];
  if (!base) return undefined;
  const days = r.weekdays?.length ? ` on ${r.weekdays.map((d) => DAY_NAME[d] ?? '').filter(Boolean).join(', ')}` : '';
  return `${base}${days}`;
}

/**
 * Build the snapshot. Titles go through the same PII scrub the cloud capture
 * path uses; ids are kept because the app has to be able to act on a
 * suggestion that names one.
 */
export function buildSnapshot(
  events: CalendarEvent[],
  reminders: Reminder[],
  now: Date = new Date(),
  timezone: string = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
): CalendarSnapshot {
  const today = toISODate(now);
  const last = new Date(now);
  last.setDate(last.getDate() + SNAPSHOT_DAYS - 1);
  const lastDate = toISODate(last);

  const days = new Map<string, SnapshotDay>();
  for (let i = 0; i < SNAPSHOT_DAYS; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() + i);
    const date = toISODate(d);
    days.set(date, { date, events: [], reminders: [] });
  }

  let budget = SNAPSHOT_MAX_ITEMS;
  const inWindow = (date: string) => date >= today && date <= lastDate;

  for (const e of events) {
    if (budget <= 0) break;
    // This snapshot is stored on the relay. Health data never is.
    if (isHealthEvent(e)) continue;
    const date = e.date?.slice(0, 10);
    if (!date || !inWindow(date) || !e.id || !e.title) continue;
    const day = days.get(date);
    if (!day) continue;
    day.events.push({
      id: e.id,
      title: scrubForCloud(e.title),
      time: hourToClock(e.startTime ?? 9),
      ...(typeof e.duration === 'number' && e.duration > 0 ? { durationHours: Math.round(e.duration * 100) / 100 } : {}),
      ...(e.completed ? { completed: true } : {}),
    });
    budget -= 1;
  }

  for (const r of reminders) {
    if (budget <= 0) break;
    const date = r.date?.slice(0, 10);
    if (!date || !inWindow(date) || !r.id || !r.title) continue;
    const day = days.get(date);
    if (!day) continue;
    const repeats = repeatLabel(r.recurrence);
    day.reminders.push({
      id: r.id,
      title: scrubForCloud(r.title),
      ...(r.startTime ? { time: r.startTime } : {}),
      ...(r.completed ? { completed: true } : {}),
      ...(repeats ? { repeats } : {}),
    });
    budget -= 1;
  }

  for (const day of days.values()) {
    day.events.sort((a, b) => (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title));
    day.reminders.sort((a, b) => (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title));
  }

  return { capturedAt: now.getTime(), today, timezone, days: [...days.values()] };
}

/**
 * A cheap identity for a snapshot, so the app only uploads when something a
 * connected assistant could see has actually changed. Ignores capturedAt.
 */
export function snapshotFingerprint(s: CalendarSnapshot): string {
  return JSON.stringify({ t: s.today, z: s.timezone, d: s.days });
}
