import AsyncStorage from '@react-native-async-storage/async-storage';
// The legacy entry, on purpose. Since expo-calendar 58 the package's main
// entry is a new object API and every one of the old function names on it
// (getCalendarPermissionsAsync, requestCalendarPermissionsAsync,
// getCalendarsAsync, getEventsAsync) throws. The try/catch below turned that
// throw into "denied", so iOS was never asked and Skeypr never appeared under
// Settings, Calendars (Eli, 2026-11-17). The same functions live on here.
import * as Calendar from 'expo-calendar/legacy';
import { Platform } from 'react-native';

import { intakeActionable } from '@/ai/eventNotesRules';
import { dayKey } from '@/lib/calendarUtils';
import type { CalendarEvent } from '@/lib/types';
import { mirrorDrafts, outsideWindow, type Draft } from '@/services/linkedCalendar';

/**
 * The calendars already on the phone, read through EventKit: iCloud, and
 * every Google, Exchange or Outlook account the person added to iOS. Nothing
 * to import by hand and nothing to sign in to twice (Eli, 2026-11-01: "allow
 * them to login to import those calendars"). Read only: Skeypr mirrors the
 * events it is shown and never writes back.
 *
 * Which calendars are mirrored is the person's choice, kept under
 * skeypr_device_calendars. A mirrored event is keyed by the EventKit event id
 * plus its start, so a repeating event's instances stay apart and a re-sync
 * is idempotent; turning a calendar off removes what came from it. Mirrored
 * events stay on this device: each device reads its own calendars, so they
 * never go to the account (see isMirroredEvent).
 */

export const DEVICE_CALENDARS_KEY = 'skeypr_device_calendars';
/** externalId prefix for everything mirrored from the phone. */
export const DEVICE_PREFIX = 'ek:';
/** How far either side of today a sync looks. */
export const PAST_DAYS = 30;
export const FUTURE_DAYS = 365;

export interface DeviceCalendar {
  id: string;
  title: string;
  color: string;
  /** "iCloud", "Google", "Exchange"… as iOS names the account. */
  account: string;
}

export function deviceCalendarsSupported(): boolean {
  return Platform.OS === 'ios' || Platform.OS === 'android';
}

export async function calendarPermission(): Promise<'granted' | 'denied' | 'undetermined'> {
  try {
    const p = await Calendar.getCalendarPermissionsAsync();
    return p.granted ? 'granted' : p.canAskAgain ? 'undetermined' : 'denied';
  } catch {
    return 'denied';
  }
}

export async function askCalendarPermission(): Promise<boolean> {
  try {
    const p = await Calendar.requestCalendarPermissionsAsync();
    return p.granted;
  } catch {
    return false;
  }
}

export async function listDeviceCalendars(): Promise<DeviceCalendar[]> {
  const all = await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT);
  return all
    .map((c) => ({ id: c.id, title: c.title, color: c.color || '#6FB7FF', account: c.source?.name ?? c.source?.type ?? '' }))
    .sort((a, b) => a.account.localeCompare(b.account) || a.title.localeCompare(b.title));
}

export async function loadSelected(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(DEVICE_CALENDARS_KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export async function saveSelected(ids: string[]): Promise<void> {
  try {
    await AsyncStorage.setItem(DEVICE_CALENDARS_KEY, JSON.stringify(ids));
  } catch {
    // the in-memory choice still drives this session
  }
}

export const externalIdFor = (calendarId: string, eventId: string, start: Date) => `${DEVICE_PREFIX}${calendarId}:${eventId}:${start.getTime()}`;
export const calendarIdOf = (externalId: string): string | null => {
  if (!externalId.startsWith(DEVICE_PREFIX)) return null;
  return externalId.slice(DEVICE_PREFIX.length).split(':')[0] ?? null;
};

export interface MirrorResult {
  added: number;
  removed: number;
  kept: number;
}

/**
 * Bring the calendar store in line with the selected device calendars for the
 * window: add what is new, drop what left the phone or a deselected calendar,
 * leave the rest. Pure apart from the EventKit read and the store calls.
 */
export async function mirrorDeviceCalendars(opts: {
  selected: string[];
  calendars: DeviceCalendar[];
  /** A getter reads the store after the EventKit wait, not before it. */
  existing: CalendarEvent[] | (() => CalendarEvent[]);
  addEvent: (e: Omit<CalendarEvent, 'id'>) => CalendarEvent;
  updateEvent: (id: string, updates: Partial<CalendarEvent>) => void;
  deleteEvent: (id: string) => void;
  now?: Date;
}): Promise<MirrorResult> {
  const now = opts.now ?? new Date();
  const from = new Date(now.getTime() - PAST_DAYS * 86_400_000);
  const to = new Date(now.getTime() + FUTURE_DAYS * 86_400_000);
  const colorOf = new Map(opts.calendars.map((c) => [c.id, c.color]));
  const wanted = new Map<string, Draft>();

  if (opts.selected.length) {
    const events = await Calendar.getEventsAsync(opts.selected, from, to);
    for (const ev of events) {
      const start = new Date(ev.startDate);
      const end = new Date(ev.endDate);
      if (Number.isNaN(start.getTime())) continue;
      const hours = (end.getTime() - start.getTime()) / 3_600_000;
      const duration = ev.allDay ? 1 : hours > 0 && hours <= 24 ? Math.max(0.25, Math.round(hours * 4) / 4) : 1;
      const externalId = externalIdFor(ev.calendarId, ev.id, start);
      wanted.set(externalId, {
        title: ev.title || '(untitled)',
        description: ev.notes || undefined,
        ...intakeActionable(ev.notes || undefined),
        date: dayKey(start),
        startTime: ev.allDay ? 9 : start.getHours() + start.getMinutes() / 60,
        duration,
        color: colorOf.get(ev.calendarId) ?? '#6FB7FF',
        source: 'import',
        externalId,
        ...(ev.allDay ? { allDay: true } : {}),
      });
    }
  }

  const existing = typeof opts.existing === 'function' ? opts.existing() : opts.existing;
  const out = mirrorDrafts({
    prefix: DEVICE_PREFIX,
    drafts: [...wanted.values()],
    existing,
    addEvent: opts.addEvent,
    updateEvent: opts.updateEvent,
    deleteEvent: opts.deleteEvent,
    // Aged out of the window is not gone from the calendar. Only a calendar
    // that is still on keeps it: turning one off removes all of it.
    keep: (e) => outsideWindow(e.date, now, PAST_DAYS, FUTURE_DAYS) && opts.selected.some((id) => e.externalId!.startsWith(`${DEVICE_PREFIX}${id}:`)),
  });
  return { added: out.added, removed: out.removed, kept: out.total - out.added };
}
