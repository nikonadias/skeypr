import * as WebBrowser from 'expo-web-browser';

import { dayKey } from '@/lib/calendarUtils';
import { translate, type TransKey } from '@/lib/translations';
import type { CalendarEvent } from '@/lib/types';
import { randomToken } from '@/services/googleSignIn';
import { readSecret, saveSecret, type Draft, type LinkedCalendarInfo, type LinkedProvider, type Translator } from '@/services/linkedCalendar';
import { setSleepWindow, typicalSleepWindow, type SleepWindow } from '@/services/sleepWindow';
import { APPLE_HEALTH_PREFIX } from '@/services/sync/specs';

/**
 * WHOOP sleep and workouts on the map, read only. Only the times and the kind
 * are read; scores, heart rate and strain are dropped on arrival. WHOOP needs a
 * client secret for the token, so that one exchange goes through the relay,
 * which keeps nothing. Reads go from the phone straight to WHOOP, the refresh
 * token stays in the Keychain, and the events never leave the device through
 * sync or a connected assistant (see isMirroredEvent, isHealthEvent).
 *
 * API v2, checked against developer.whoop.com and its OpenAPI file, 2026-11-01.
 */
export const WHOOP_CLIENT_ID = process.env.EXPO_PUBLIC_WHOOP_CLIENT_ID ?? '';
const RELAY = 'https://mcp.skeypr.com';
const REDIRECT = `${RELAY}/integrations/whoop/callback`;
const RETURN = 'skeyprapp://whoop';
const AUTHORIZE = 'https://api.prod.whoop.com/oauth/oauth2/auth';
const API = 'https://api.prod.whoop.com/developer/v2';
const SCOPE = 'offline read:sleep read:workout';
/** WHOOP's rule: a state we generate is exactly eight characters. Six bytes encode to eight. */
const STATE_BYTES = 6;
const REFRESH_KEY = 'skeypr_whoop_refresh';
export const WHOOP_PREFIX = 'whoop:';
const PAST_DAYS = 30;
const PAGE_SIZE = 25;
const MAX_PAGES = 20;
const EARLY_MS = 60_000;
const SLEEP_COLOR = '#7A8FD6';
const WORKOUT_COLOR = '#E0A458';

const SPORTS: Record<string, TransKey> = {
  running: 'whoop.running',
  cycling: 'whoop.cycling',
  walking: 'whoop.walking',
  swimming: 'whoop.swimming',
  yoga: 'whoop.yoga',
  weightlifting: 'whoop.weightlifting',
  hiking: 'whoop.hiking',
  tennis: 'whoop.tennis',
  soccer: 'whoop.soccer',
  basketball: 'whoop.basketball',
  boxing: 'whoop.boxing',
  pilates: 'whoop.pilates',
};

const english: Translator = (key) => translate('en', key);
const SLEEP_HEADS = [`${WHOOP_PREFIX}sleep|`, `${APPLE_HEALTH_PREFIX}sleep|`];

export interface WhoopRecord {
  id: string;
  start?: string;
  end?: string;
  timezone_offset?: string;
  nap?: boolean;
  sport_name?: string;
}

const quarter = (hours: number) => Math.max(0.25, Math.round(hours * 4) / 4);

function offsetMinutes(offset: string | undefined): number | null {
  if (offset === 'Z') return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(offset ?? '');
  if (!m) return null;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

/** The day and hour where the person was, so a trip's sleep sits at its own hours. */
export function wallClock(at: Date, offset: string | undefined): { date: string; hour: number } {
  const minutes = offsetMinutes(offset);
  if (minutes === null) return { date: dayKey(at), hour: at.getHours() + at.getMinutes() / 60 };
  const shifted = new Date(at.getTime() + minutes * 60_000);
  return { date: shifted.toISOString().slice(0, 10), hour: shifted.getUTCHours() + shifted.getUTCMinutes() / 60 };
}

/** Events hold one date, so a block that runs past midnight is two events. */
function blocks(rec: WhoopRecord, kind: string, title: string, color: string): Draft[] {
  if (!rec.id || !rec.start || !rec.end) return [];
  const start = new Date(rec.start);
  const end = new Date(rec.end);
  const hours = (end.getTime() - start.getTime()) / 3_600_000;
  if (!(hours > 0 && hours <= 24)) return [];
  const from = wallClock(start, rec.timezone_offset);
  const to = wallClock(end, rec.timezone_offset);
  const id = `${WHOOP_PREFIX}${kind}|${rec.id}`;
  const base = { title, color, source: 'import' as const };
  if (from.date === to.date) return [{ ...base, externalId: id, date: from.date, startTime: from.hour, duration: quarter(hours) }];
  const out: Draft[] = [{ ...base, externalId: id, date: from.date, startTime: from.hour, duration: quarter(24 - from.hour) }];
  if (to.hour > 0) out.push({ ...base, externalId: `${id}|next`, date: to.date, startTime: 0, duration: quarter(to.hour) });
  return out;
}

export function sleepDrafts(rec: WhoopRecord, t: Translator = english, color = SLEEP_COLOR): Draft[] {
  return blocks(rec, rec.nap ? 'nap' : 'sleep', t(rec.nap ? 'whoop.nap' : 'whoop.sleep'), color);
}

export function sportTitle(name: string | undefined, t: Translator = english): string {
  const words = (name ?? '').toLowerCase().replace(/[-_]+/g, ' ').trim();
  if (!words) return t('whoop.workout');
  const known = SPORTS[words];
  return known ? t(known) : words[0]!.toUpperCase() + words.slice(1);
}

export function workoutDrafts(rec: WhoopRecord, t: Translator = english, color = WORKOUT_COLOR): Draft[] {
  return blocks(rec, 'workout', sportTitle(rec.sport_name, t), color);
}

/**
 * The hours this person usually sleeps, from the last two weeks of nights WHOOP
 * or Apple Health reported. Only ever offered in Settings; see typicalSleepWindow.
 */
export function suggestedSleepWindow(events: readonly Pick<CalendarEvent, 'date' | 'startTime' | 'duration' | 'externalId'>[], now: Date): SleepWindow {
  const since = dayKey(new Date(now.getTime() - 14 * 86_400_000));
  const nights = new Map<string, { bed: number; hours: number }>();
  const isNight = (id: string | undefined): id is string => !!id && SLEEP_HEADS.some((h) => id.startsWith(h));
  const firsts = events.filter((e) => isNight(e.externalId) && !e.externalId.endsWith('|next') && e.date >= since);
  for (const e of firsts) nights.set(e.externalId as string, { bed: e.startTime, hours: e.duration });
  for (const e of events) {
    if (!isNight(e.externalId) || !e.externalId.endsWith('|next')) continue;
    const night = nights.get(e.externalId.slice(0, -'|next'.length));
    if (night) night.hours += e.duration;
  }
  return typicalSleepWindow([...nights.values()]);
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

async function exchange(body: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(`${RELAY}/integrations/whoop/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`WHOOP token ${res.status}`);
  return (await res.json()) as TokenResponse;
}

let cached: { token: string; expires: number } | null = null;
let refreshing: Promise<string> | null = null;

async function refresh(): Promise<string> {
  const current = await readSecret(REFRESH_KEY);
  if (!current) throw new Error('not connected');
  const got = await exchange({ grant_type: 'refresh_token', refresh_token: current });
  // The old refresh token is dead now, so the new one is saved before anything else.
  if (got.refresh_token) await saveSecret(REFRESH_KEY, got.refresh_token);
  if (!got.access_token) throw new Error('no access token');
  cached = { token: got.access_token, expires: Date.now() + (got.expires_in ?? 0) * 1000 - EARLY_MS };
  return got.access_token;
}

/**
 * A refresh kills the refresh token and every older access token, and a second
 * refresh at the same moment fails. So the token is reused until it nears its
 * end and callers in a race share one refresh.
 */
export function accessToken(): Promise<string> {
  if (cached && cached.expires > Date.now()) return Promise.resolve(cached.token);
  if (!refreshing) {
    refreshing = refresh().finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

export function forgetAccessToken(): void {
  cached = null;
}

async function get<T>(url: string, retried = false): Promise<T> {
  const token = await accessToken();
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  if (res.status === 401 && !retried) {
    if (cached?.token === token) cached = null;
    return get<T>(url, true);
  }
  if (!res.ok) throw new Error(`WHOOP ${res.status}`);
  return (await res.json()) as T;
}

/** Every record in the window, or an error: half a list would delete the rest from the mirror. */
export async function fetchAll(path: string, now: Date): Promise<WhoopRecord[]> {
  const q = new URLSearchParams({ limit: String(PAGE_SIZE), start: new Date(now.getTime() - PAST_DAYS * 86_400_000).toISOString(), end: now.toISOString() });
  const out: WhoopRecord[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const body = await get<{ records?: WhoopRecord[]; next_token?: string | null }>(`${API}/activity/${path}?${q.toString()}`);
    out.push(...(body.records ?? []));
    if (!body.next_token) return out;
    q.set('nextToken', body.next_token);
  }
  throw new Error('WHOOP too many records');
}

async function revoke(): Promise<void> {
  const token = await accessToken();
  await fetch(`${API}/user/access`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
}

export const whoopProvider: LinkedProvider = {
  key: 'whoop',
  name: 'WHOOP',
  prefix: WHOOP_PREFIX,
  available: WHOOP_CLIENT_ID.length > 0,
  rolling: true,
  consent: { title: 'feeds.whoopConsentTitle', body: 'feeds.whoopConsentBody' },
  isConnected: async () => !!(await readSecret(REFRESH_KEY)),
  async disconnect() {
    // Revoked at WHOOP when the network allows; the phone lets go either way.
    await revoke().catch(() => undefined);
    cached = null;
    await saveSecret(REFRESH_KEY, null);
    await setSleepWindow(null);
  },
  async connect() {
    const state = randomToken(STATE_BYTES);
    const q = new URLSearchParams({ client_id: WHOOP_CLIENT_ID, response_type: 'code', redirect_uri: REDIRECT, scope: SCOPE, state });
    const result = await WebBrowser.openAuthSessionAsync(`${AUTHORIZE}?${q.toString()}`, RETURN);
    if (result.type !== 'success') return false;
    const back = new URLSearchParams(result.url.split('?')[1] ?? '');
    if (back.get('error') === 'access_denied') return false;
    if (back.get('error')) throw new Error(back.get('error') as string);
    if (!back.get('code') || back.get('state') !== state) throw new Error('bad redirect');
    const got = await exchange({ grant_type: 'authorization_code', code: back.get('code') as string });
    if (!got.refresh_token) throw new Error('no refresh token');
    await saveSecret(REFRESH_KEY, got.refresh_token);
    cached = got.access_token ? { token: got.access_token, expires: Date.now() + (got.expires_in ?? 0) * 1000 - EARLY_MS } : null;
    return true;
  },
  async list(t: Translator = english) {
    return [
      { id: 'sleep', title: t('whoop.sleep'), color: SLEEP_COLOR },
      { id: 'workout', title: t('whoop.workouts'), color: WORKOUT_COLOR },
    ];
  },
  async events(selected: LinkedCalendarInfo[], now: Date, t: Translator = english) {
    const out: Draft[] = [];
    for (const cal of selected) {
      if (cal.id === 'sleep') for (const r of await fetchAll('sleep', now)) out.push(...sleepDrafts(r, t, cal.color));
      if (cal.id === 'workout') for (const r of await fetchAll('workout', now)) out.push(...workoutDrafts(r, t, cal.color));
    }
    return out;
  },
};
