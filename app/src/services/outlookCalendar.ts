import * as WebBrowser from 'expo-web-browser';

import { dayKey } from '@/lib/calendarUtils';
import { pkce, randomToken } from '@/services/googleSignIn';
import { readSecret, saveSecret, type Draft, type LinkedCalendarInfo, type LinkedProvider } from '@/services/linkedCalendar';

/**
 * Outlook and Microsoft 365 through Microsoft Graph. A public client with
 * PKCE, so no secret and no relay: the phone talks to Microsoft itself and
 * the refresh token stays in the Keychain. Read only (Calendars.Read).
 */
export const OUTLOOK_CLIENT_ID = process.env.EXPO_PUBLIC_MICROSOFT_CLIENT_ID ?? '';
const REDIRECT = 'skeyprapp://outlook';
const SCOPE = 'offline_access Calendars.Read';
const AUTHORITY = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const GRAPH = 'https://graph.microsoft.com/v1.0';
const REFRESH_KEY = 'skeypr_outlook_refresh';
export const OUTLOOK_PREFIX = 'outlook:';
const PAST_DAYS = 30;
const FUTURE_DAYS = 365;

export interface GraphEvent {
  id: string;
  subject?: string;
  bodyPreview?: string;
  isAllDay?: boolean;
  isCancelled?: boolean;
  start?: { dateTime?: string };
  end?: { dateTime?: string };
}

const asUtc = (s: string) => new Date(/[zZ]$/.test(s) ? s : `${s}Z`);

export function outlookDraft(calendarId: string, color: string, ev: GraphEvent): Draft | null {
  if (ev.isCancelled || !ev.start?.dateTime) return null;
  const base = { title: ev.subject || '(untitled)', description: ev.bodyPreview || undefined, color, source: 'import' as const, externalId: `${OUTLOOK_PREFIX}${calendarId}|${ev.id}` };
  if (ev.isAllDay) return { ...base, date: ev.start.dateTime.slice(0, 10), startTime: 9, duration: 1, allDay: true };
  const start = asUtc(ev.start.dateTime);
  if (Number.isNaN(start.getTime())) return null;
  const hours = ev.end?.dateTime ? (asUtc(ev.end.dateTime).getTime() - start.getTime()) / 3_600_000 : 1;
  return { ...base, date: dayKey(start), startTime: start.getHours() + start.getMinutes() / 60, duration: hours > 0 && hours <= 24 ? Math.max(0.25, Math.round(hours * 4) / 4) : 1 };
}

async function tokenCall(body: Record<string, string>): Promise<{ access_token?: string; refresh_token?: string }> {
  const res = await fetch(`${AUTHORITY}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: OUTLOOK_CLIENT_ID, scope: SCOPE, ...body }).toString(),
  });
  if (!res.ok) throw new Error(`Microsoft token ${res.status}`);
  return (await res.json()) as { access_token?: string; refresh_token?: string };
}

async function accessToken(): Promise<string> {
  const refresh = await readSecret(REFRESH_KEY);
  if (!refresh) throw new Error('not connected');
  const got = await tokenCall({ grant_type: 'refresh_token', refresh_token: refresh });
  if (got.refresh_token) await saveSecret(REFRESH_KEY, got.refresh_token);
  if (!got.access_token) throw new Error('no access token');
  return got.access_token;
}

async function graph<T>(url: string, token: string): Promise<T> {
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}`, prefer: 'outlook.timezone="UTC"' } });
  if (!res.ok) throw new Error(`Microsoft Graph ${res.status}`);
  return (await res.json()) as T;
}

export const outlookProvider: LinkedProvider = {
  key: 'outlook',
  name: 'Outlook',
  prefix: OUTLOOK_PREFIX,
  available: OUTLOOK_CLIENT_ID.length > 0,
  isConnected: async () => !!(await readSecret(REFRESH_KEY)),
  disconnect: () => saveSecret(REFRESH_KEY, null),
  async connect() {
    const { verifier, challenge } = await pkce();
    const state = randomToken(16);
    const q = new URLSearchParams({ client_id: OUTLOOK_CLIENT_ID, response_type: 'code', redirect_uri: REDIRECT, response_mode: 'query', scope: SCOPE, state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' });
    const result = await WebBrowser.openAuthSessionAsync(`${AUTHORITY}/authorize?${q.toString()}`, REDIRECT);
    if (result.type !== 'success') return false;
    const back = new URLSearchParams(result.url.split('?')[1] ?? '');
    if (back.get('error') === 'access_denied') return false;
    if (back.get('error')) throw new Error(back.get('error') as string);
    if (!back.get('code') || back.get('state') !== state) throw new Error('bad redirect');
    const got = await tokenCall({ grant_type: 'authorization_code', code: back.get('code') as string, redirect_uri: REDIRECT, code_verifier: verifier });
    if (!got.refresh_token) throw new Error('no refresh token');
    await saveSecret(REFRESH_KEY, got.refresh_token);
    return true;
  },
  async list() {
    const token = await accessToken();
    const body = await graph<{ value?: { id: string; name?: string; hexColor?: string }[] }>(`${GRAPH}/me/calendars?$top=100`, token);
    return (body.value ?? []).map((c) => ({ id: c.id, title: c.name || 'Calendar', color: c.hexColor || '#0F6CBD' }));
  },
  async events(selected: LinkedCalendarInfo[], now: Date) {
    if (!selected.length) return [];
    const token = await accessToken();
    const q = new URLSearchParams({ startDateTime: new Date(now.getTime() - PAST_DAYS * 86_400_000).toISOString(), endDateTime: new Date(now.getTime() + FUTURE_DAYS * 86_400_000).toISOString(), $top: '500', $select: 'id,subject,bodyPreview,isAllDay,isCancelled,start,end' });
    const out: Draft[] = [];
    for (const cal of selected) {
      let url: string | undefined = `${GRAPH}/me/calendars/${encodeURIComponent(cal.id)}/calendarView?${q.toString()}`;
      for (let page = 0; url && page < 10; page++) {
        const body: { value?: GraphEvent[]; '@odata.nextLink'?: string } = await graph(url, token);
        for (const ev of body.value ?? []) {
          const d = outlookDraft(cal.id, cal.color, ev);
          if (d) out.push(d);
        }
        url = body['@odata.nextLink'];
      }
    }
    return out;
  },
};
