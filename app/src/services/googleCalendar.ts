import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

import { dayKey } from '@/lib/calendarUtils';
import type { CalendarEvent } from '@/lib/types';
import { GOOGLE_IOS_CLIENT_ID, googleAuthorize, GoogleSignInError, TOKEN_URL } from '@/services/googleSignIn';
import { mirrorDrafts, outsideWindow, type Draft } from '@/services/linkedCalendar';

/**
 * Google Calendar, signed in directly (Eli, 2026-11-01: "login to say google
 * calendar ... and have skeypr keep up with those calendars"). This reaches
 * accounts that are not on the phone, which EventKit cannot.
 *
 * Read only (calendar.readonly). The phone talks to Google itself: the
 * refresh token stays in the Keychain and neither the token nor the events
 * pass through Skeypr's relay. Mirrored events sit in the local calendar store
 * like any other but never sync: each device mirrors for itself (see
 * isMirroredEvent).
 */

export const GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';
const REFRESH_KEY = 'skeypr_gcal_refresh';
const SELECTED_KEY = 'skeypr_gcal_selected';
export const GCAL_PREFIX = 'gcal:';
const API = 'https://www.googleapis.com/calendar/v3';
const PAST_DAYS = 30;
const FUTURE_DAYS = 365;
/** 2500 events a page. Past this a calendar counts as failed, never as complete. */
const MAX_PAGES = 20;

export interface GoogleCalendarInfo {
  id: string;
  title: string;
  color: string;
}

export class GoogleCalendarError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function isGoogleCalendarConnected(): Promise<boolean> {
  try {
    return !!(await SecureStore.getItemAsync(REFRESH_KEY));
  } catch {
    return false;
  }
}

/** Run Google's consent sheet. True when connected, false when the person closed it. */
export async function connectGoogleCalendar(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const got = await googleAuthorize(GOOGLE_CALENDAR_SCOPE, { access_type: 'offline', prompt: 'consent' }, fetchImpl);
  if (got === 'cancelled') return false;
  if (!got.refresh_token) throw new GoogleSignInError('auth/google-no-refresh');
  await SecureStore.setItemAsync(REFRESH_KEY, got.refresh_token);
  return true;
}

export async function disconnectGoogleCalendar(fetchImpl: typeof fetch = fetch): Promise<void> {
  const token = await SecureStore.getItemAsync(REFRESH_KEY).catch(() => null);
  if (token) {
    await fetchImpl('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
    }).catch(() => undefined);
  }
  await SecureStore.deleteItemAsync(REFRESH_KEY).catch(() => undefined);
  await saveGoogleSelected([]);
}

async function accessToken(fetchImpl: typeof fetch): Promise<string> {
  const refresh = await SecureStore.getItemAsync(REFRESH_KEY);
  if (!refresh) throw new GoogleCalendarError(401, 'not connected');
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: GOOGLE_IOS_CLIENT_ID, refresh_token: refresh, grant_type: 'refresh_token' }).toString(),
  });
  if (!res.ok) throw new GoogleCalendarError(res.status, `token refresh ${res.status}`);
  const body = (await res.json()) as { access_token?: string };
  if (!body.access_token) throw new GoogleCalendarError(502, 'no access token');
  return body.access_token;
}

async function apiGet<T>(path: string, token: string, fetchImpl: typeof fetch): Promise<T> {
  const res = await fetchImpl(`${API}${path}`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new GoogleCalendarError(res.status, `calendar api ${res.status}`);
  return (await res.json()) as T;
}

export async function listGoogleCalendars(fetchImpl: typeof fetch = fetch): Promise<GoogleCalendarInfo[]> {
  const token = await accessToken(fetchImpl);
  const out: GoogleCalendarInfo[] = [];
  let pageToken: string | undefined;
  do {
    const page = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const body = await apiGet<{ nextPageToken?: string; items?: { id: string; summary?: string; summaryOverride?: string; backgroundColor?: string }[] }>(`/users/me/calendarList?maxResults=100${page}`, token, fetchImpl);
    for (const c of body.items ?? []) out.push({ id: c.id, title: c.summaryOverride || c.summary || c.id, color: c.backgroundColor || '#4285F4' });
    pageToken = body.nextPageToken;
  } while (pageToken);
  return out;
}

export async function loadGoogleSelected(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(SELECTED_KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export async function saveGoogleSelected(ids: string[]): Promise<void> {
  try {
    await AsyncStorage.setItem(SELECTED_KEY, JSON.stringify(ids));
  } catch {
    // the in-memory choice still drives this session
  }
}

interface GoogleEvent {
  id: string;
  status?: string;
  summary?: string;
  description?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
}

export const gcalExternalId = (calendarId: string, eventId: string) => `${GCAL_PREFIX}${calendarId}|${eventId}`;

/** One Google event as a calendar event, or null when there is nothing to show. */
export function toCalendarDraft(calendarId: string, color: string, ev: GoogleEvent): Omit<CalendarEvent, 'id'> | null {
  if (ev.status === 'cancelled' || !ev.start) return null;
  const externalId = gcalExternalId(calendarId, ev.id);
  const base = { title: ev.summary || '(untitled)', description: ev.description || undefined, color, source: 'import' as const, externalId };
  if (ev.start.date) return { ...base, date: ev.start.date, startTime: 9, duration: 1, allDay: true };
  if (!ev.start.dateTime) return null;
  const start = new Date(ev.start.dateTime);
  if (Number.isNaN(start.getTime())) return null;
  const end = ev.end?.dateTime ? new Date(ev.end.dateTime) : null;
  const hours = end ? (end.getTime() - start.getTime()) / 3_600_000 : 1;
  return {
    ...base,
    date: dayKey(start),
    startTime: start.getHours() + start.getMinutes() / 60,
    duration: hours > 0 && hours <= 24 ? Math.max(0.25, Math.round(hours * 4) / 4) : 1,
  };
}

/** Every event of one calendar in the window, all pages, or a throw. */
async function fetchCalendarDrafts(id: string, color: string, timeMin: string, timeMax: string, token: string, fetchImpl: typeof fetch): Promise<Draft[]> {
  const drafts: Draft[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const params: Record<string, string> = { singleEvents: 'true', orderBy: 'startTime', maxResults: '2500', timeMin, timeMax };
    if (pageToken) params.pageToken = pageToken;
    const body = await apiGet<{ items?: GoogleEvent[]; nextPageToken?: string }>(`/calendars/${encodeURIComponent(id)}/events?${new URLSearchParams(params).toString()}`, token, fetchImpl);
    for (const ev of body.items ?? []) {
      const draft = toCalendarDraft(id, color, ev);
      if (draft) drafts.push(draft);
    }
    pageToken = body.nextPageToken;
    if (!pageToken) return drafts;
  }
  throw new GoogleCalendarError(507, 'calendar too large');
}

/**
 * Bring the store in line with the chosen calendars: add new, change moved,
 * drop gone. A calendar that fails keeps what it has and the rest carry on;
 * nothing is removed from one that did not answer in full.
 */
export async function mirrorGoogleCalendars(opts: {
  selected: string[];
  calendars: GoogleCalendarInfo[];
  /** A getter reads the store after the network wait, not before it. */
  existing: CalendarEvent[] | (() => CalendarEvent[]);
  addEvent: (e: Omit<CalendarEvent, 'id'>) => CalendarEvent;
  updateEvent: (id: string, updates: Partial<CalendarEvent>) => void;
  deleteEvent: (id: string) => void;
  fetchImpl?: typeof fetch;
  now?: Date;
  /** True when the person disconnected during the fetch: the run changes nothing. */
  cancelled?: () => boolean;
  onCalendarError?: (calendarId: string, error: unknown) => void;
}): Promise<{ added: number; removed: number; total: number }> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? new Date();
  const timeMin = new Date(now.getTime() - PAST_DAYS * 86_400_000).toISOString();
  const timeMax = new Date(now.getTime() + FUTURE_DAYS * 86_400_000).toISOString();
  const drafts: Draft[] = [];
  const failed = new Set<string>();
  if (opts.selected.length) {
    const token = await accessToken(fetchImpl);
    for (const id of opts.selected) {
      const color = opts.calendars.find((c) => c.id === id)?.color ?? '#4285F4';
      try {
        drafts.push(...(await fetchCalendarDrafts(id, color, timeMin, timeMax, token, fetchImpl)));
      } catch (e) {
        failed.add(id);
        opts.onCalendarError?.(id, e);
      }
    }
  }
  if (opts.cancelled?.()) return { added: 0, removed: 0, total: 0 };
  const existing = typeof opts.existing === 'function' ? opts.existing() : opts.existing;
  return mirrorDrafts({
    prefix: GCAL_PREFIX,
    drafts,
    existing,
    addEvent: opts.addEvent,
    updateEvent: opts.updateEvent,
    deleteEvent: opts.deleteEvent,
    keep: (e) => {
      const owner = opts.selected.find((id) => e.externalId!.startsWith(`${GCAL_PREFIX}${id}|`));
      if (owner === undefined) return false; // turning a calendar off removes all of it
      return failed.has(owner) || outsideWindow(e.date, now, PAST_DAYS, FUTURE_DAYS);
    },
  });
}
