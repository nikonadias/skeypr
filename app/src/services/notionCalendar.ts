import * as WebBrowser from 'expo-web-browser';

import { dayKey } from '@/lib/calendarUtils';
import { randomToken } from '@/services/googleSignIn';
import { readSecret, saveSecret, type Draft, type LinkedCalendarInfo, type LinkedProvider } from '@/services/linkedCalendar';

/**
 * Notion databases with a date property, shown as calendars. The person picks
 * which pages to share on Notion's own screen. Notion requires a client secret
 * for the token, so that one exchange goes through the relay, which keeps no
 * copy; reads go from the phone straight to Notion. Tokens stay in the Keychain.
 */
export const NOTION_CLIENT_ID = process.env.EXPO_PUBLIC_NOTION_CLIENT_ID ?? '';
const RELAY = 'https://mcp.skeypr.com';
const REDIRECT = `${RELAY}/integrations/notion/callback`;
const RETURN = 'skeyprapp://notion';
const API = 'https://api.notion.com/v1';
const VERSION = '2026-03-11';
const REFRESH_KEY = 'skeypr_notion_refresh';
export const NOTION_PREFIX = 'notion:';
const COLOR = '#9B9A97';
const PAST_DAYS = 30;

interface NotionProp {
  type?: string;
  title?: { plain_text?: string }[];
  date?: { start?: string; end?: string | null } | null;
}
export interface NotionPage {
  id: string;
  in_trash?: boolean;
  properties?: Record<string, NotionProp>;
}
interface DataSource {
  id: string;
  title?: { plain_text?: string }[];
  properties?: Record<string, NotionProp>;
}

/** The property that means "when": one named like a date first, else the first date. */
export function dateProperty(props: Record<string, { type?: string }> | undefined): string | null {
  const names = Object.keys(props ?? {}).filter((k) => props?.[k]?.type === 'date');
  return names.find((n) => /^(date|when|due|start|scheduled)/i.test(n)) ?? names[0] ?? null;
}

export function notionDraft(sourceId: string, color: string, dateProp: string, page: NotionPage): Draft | null {
  if (page.in_trash) return null;
  const date = page.properties?.[dateProp]?.date;
  if (!date?.start) return null;
  const titleProp = Object.values(page.properties ?? {}).find((p) => p.type === 'title');
  const title = (titleProp?.title ?? []).map((t) => t.plain_text ?? '').join('') || '(untitled)';
  const base = { title, color, source: 'import' as const, externalId: `${NOTION_PREFIX}${sourceId}|${page.id}` };
  if (date.start.length <= 10) return { ...base, date: date.start, startTime: 9, duration: 1, allDay: true };
  const start = new Date(date.start);
  if (Number.isNaN(start.getTime())) return null;
  const hours = date.end ? (new Date(date.end).getTime() - start.getTime()) / 3_600_000 : 1;
  return { ...base, date: dayKey(start), startTime: start.getHours() + start.getMinutes() / 60, duration: hours > 0 && hours <= 24 ? Math.max(0.25, Math.round(hours * 4) / 4) : 1 };
}

async function exchange(body: Record<string, string>): Promise<{ access_token?: string; refresh_token?: string }> {
  const res = await fetch(`${RELAY}/integrations/notion/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`Notion token ${res.status}`);
  return (await res.json()) as { access_token?: string; refresh_token?: string };
}

/** Each refresh gives a new refresh token and kills the old one, so it is saved first. */
async function accessToken(): Promise<string> {
  const refresh = await readSecret(REFRESH_KEY);
  if (!refresh) throw new Error('not connected');
  const got = await exchange({ grant_type: 'refresh_token', refresh_token: refresh });
  if (got.refresh_token) await saveSecret(REFRESH_KEY, got.refresh_token);
  if (!got.access_token) throw new Error('no access token');
  return got.access_token;
}

async function post<T>(path: string, token: string, body: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'notion-version': VERSION }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`Notion ${res.status}`);
  return (await res.json()) as T;
}

async function dataSources(token: string): Promise<DataSource[]> {
  const body = await post<{ results?: DataSource[] }>('/search', token, { filter: { property: 'object', value: 'data_source' }, page_size: 100 });
  return (body.results ?? []).filter((d) => dateProperty(d.properties) !== null);
}

export const notionProvider: LinkedProvider = {
  key: 'notion',
  name: 'Notion',
  prefix: NOTION_PREFIX,
  available: NOTION_CLIENT_ID.length > 0,
  isConnected: async () => !!(await readSecret(REFRESH_KEY)),
  disconnect: () => saveSecret(REFRESH_KEY, null),
  async connect() {
    const state = randomToken(16);
    const q = new URLSearchParams({ client_id: NOTION_CLIENT_ID, response_type: 'code', owner: 'user', redirect_uri: REDIRECT, state });
    const result = await WebBrowser.openAuthSessionAsync(`${API}/oauth/authorize?${q.toString()}`, RETURN);
    if (result.type !== 'success') return false;
    const back = new URLSearchParams(result.url.split('?')[1] ?? '');
    if (back.get('error') === 'access_denied') return false;
    if (back.get('error')) throw new Error(back.get('error') as string);
    if (!back.get('code') || back.get('state') !== state) throw new Error('bad redirect');
    const got = await exchange({ grant_type: 'authorization_code', code: back.get('code') as string, redirect_uri: REDIRECT });
    if (!got.refresh_token) throw new Error('no refresh token');
    await saveSecret(REFRESH_KEY, got.refresh_token);
    return true;
  },
  async list() {
    const token = await accessToken();
    return (await dataSources(token)).map((d) => ({ id: d.id, title: (d.title ?? []).map((t) => t.plain_text ?? '').join('') || 'Untitled', color: COLOR }));
  },
  async events(selected: LinkedCalendarInfo[], now: Date) {
    if (!selected.length) return [];
    const token = await accessToken();
    const sources = await dataSources(token);
    const after = new Date(now.getTime() - PAST_DAYS * 86_400_000).toISOString().slice(0, 10);
    const out: Draft[] = [];
    for (const cal of selected) {
      const dateProp = dateProperty(sources.find((s) => s.id === cal.id)?.properties);
      if (!dateProp) continue;
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const body: { results?: NotionPage[]; next_cursor?: string | null } = await post(`/data_sources/${cal.id}/query`, token, { page_size: 100, filter: { property: dateProp, date: { on_or_after: after } }, ...(cursor ? { start_cursor: cursor } : {}) });
        for (const p of body.results ?? []) {
          const d = notionDraft(cal.id, cal.color, dateProp, p);
          if (d) out.push(d);
        }
        if (!body.next_cursor) break;
        cursor = body.next_cursor;
      }
    }
    return out;
  },
};
