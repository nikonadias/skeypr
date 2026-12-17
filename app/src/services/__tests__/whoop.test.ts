import * as SecureStore from 'expo-secure-store';

import { buildSnapshot } from '@/ai/snapshot';
import type { CalendarEvent } from '@/lib/types';
import { outsideWindow } from '@/services/linkedCalendar';
import { sameWindow, typicalSleepWindow } from '@/services/sleepWindow';
import { HEALTH_EVENT_PREFIXES, isHealthEvent, isMirroredEvent } from '@/services/sync/specs';
import { accessToken, fetchAll, forgetAccessToken, sleepDrafts, sportTitle, suggestedSleepWindow, wallClock, WHOOP_PREFIX, whoopProvider, workoutDrafts } from '@/services/whoop';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: jest.fn(), openAuthSessionAsync: jest.fn() }));

const ID = '11111111-2222-3333-4444-555555555555';
const secure = SecureStore as jest.Mocked<typeof SecureStore>;

describe('reading a WHOOP record', () => {
  it('uses the hour where the person was', () => {
    expect(wallClock(new Date('2026-11-03T02:30:00.000Z'), '-05:00')).toEqual({ date: '2026-11-02', hour: 21.5 });
    expect(wallClock(new Date('2026-11-03T02:30:00.000Z'), '+05:30')).toEqual({ date: '2026-11-03', hour: 8 });
    expect(wallClock(new Date('2026-11-03T02:30:00.000Z'), 'Z')).toEqual({ date: '2026-11-03', hour: 2.5 });
  });

  it('falls back to the phone when the offset is unreadable', () => {
    const at = new Date('2026-11-03T02:30:00.000Z');
    expect(wallClock(at, 'nonsense').hour).toBe(at.getHours() + at.getMinutes() / 60);
  });

  it('splits a night at midnight so both days show it', () => {
    const d = sleepDrafts({ id: ID, start: '2026-11-03T03:30:00.000Z', end: '2026-11-03T11:00:00.000Z', timezone_offset: '-05:00', nap: false });
    expect(d).toHaveLength(2);
    expect(d[0]).toMatchObject({ title: 'Sleep', date: '2026-11-02', startTime: 22.5, duration: 1.5, source: 'import', externalId: `whoop:sleep|${ID}` });
    expect(d[1]).toMatchObject({ date: '2026-11-03', startTime: 0, duration: 6, externalId: `whoop:sleep|${ID}|next` });
  });

  it('keeps a nap apart from a night', () => {
    const d = sleepDrafts({ id: ID, start: '2026-11-03T18:00:00.000Z', end: '2026-11-03T18:40:00.000Z', timezone_offset: '-05:00', nap: true });
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ title: 'Nap', startTime: 13, duration: 0.75, externalId: `whoop:nap|${ID}` });
  });

  it('reads a workout and carries no score', () => {
    const d = workoutDrafts({ id: ID, start: '2026-11-03T12:00:00.000Z', end: '2026-11-03T13:00:00.000Z', timezone_offset: 'Z', sport_name: 'running', score: { strain: 12, average_heart_rate: 150 } } as never);
    expect(d[0]).toMatchObject({ title: 'Running', date: '2026-11-03', startTime: 12, duration: 1 });
    expect(JSON.stringify(d)).not.toMatch(/strain|heart/);
    expect(d[0].description).toBeUndefined();
  });

  it('drops a record with no end, a backwards one and a two day one', () => {
    expect(sleepDrafts({ id: ID, start: '2026-11-03T03:00:00.000Z' })).toEqual([]);
    expect(sleepDrafts({ id: ID, start: '2026-11-03T03:00:00.000Z', end: '2026-11-03T02:00:00.000Z' })).toEqual([]);
    expect(workoutDrafts({ id: ID, start: '2026-11-03T03:00:00.000Z', end: '2026-11-05T03:00:00.000Z' })).toEqual([]);
  });

  it('never titles a sport with a dash', () => {
    expect(sportTitle('functional-fitness')).toBe('Functional fitness');
    expect(sportTitle('')).toBe('Workout');
    expect(sportTitle('running', () => 'Correr')).toBe('Correr');
  });
});

describe('where WHOOP events may go', () => {
  it('uses one prefix everywhere', () => {
    expect(HEALTH_EVENT_PREFIXES).toEqual([WHOOP_PREFIX, 'health:']);
    expect(whoopProvider.prefix).toBe(WHOOP_PREFIX);
  });

  it('never syncs', () => {
    expect(isMirroredEvent({ externalId: `whoop:sleep|${ID}` })).toBe(true);
    expect(isHealthEvent({ externalId: `whoop:workout|${ID}` })).toBe(true);
    expect(isHealthEvent({ externalId: 'outlook:c|e' })).toBe(false);
  });

  it('is never in what a connected assistant gets', () => {
    const now = new Date(2026, 10, 3, 12);
    const base = { date: '2026-11-03', startTime: 9, duration: 1, color: '#000', source: 'import' } as const;
    const events = [
      { ...base, id: 'a', title: 'Sleep', externalId: `whoop:sleep|${ID}` },
      { ...base, id: 'b', title: 'Standup', externalId: 'outlook:c|e' },
    ] as CalendarEvent[];
    const titles = buildSnapshot(events, [], now, 'UTC').days.flatMap((d) => d.events.map((e) => e.title));
    expect(titles).toEqual(['Standup']);
  });

  it('asks before connecting and rolls off with its window', () => {
    expect(whoopProvider.consent).toBeTruthy();
    expect(whoopProvider.rolling).toBe(true);
    expect(outsideWindow('2026-01-01', new Date('2026-11-03T12:00:00Z'))).toBe(true);
  });

  it('stays hidden with no client id', () => {
    expect(whoopProvider.available).toBe(false);
  });
});

describe('the token', () => {
  const realFetch = globalThis.fetch;
  let store: string | null;
  const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

  beforeEach(() => {
    forgetAccessToken();
    store = 'r1';
    secure.getItemAsync.mockImplementation(async () => store);
    secure.setItemAsync.mockImplementation(async (_k, v) => {
      store = v;
    });
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('saves the new refresh token and shares one refresh between callers', async () => {
    const f = jest.fn(async () => ok({ access_token: 'a1', refresh_token: 'r2', expires_in: 3600 }));
    globalThis.fetch = f as never;
    expect(await Promise.all([accessToken(), accessToken()])).toEqual(['a1', 'a1']);
    expect(f).toHaveBeenCalledTimes(1);
    expect(store).toBe('r2');
    expect(await accessToken()).toBe('a1');
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('refreshes again near the end of its life', async () => {
    const f = jest.fn(async () => ok({ access_token: 'a', refresh_token: 'r2', expires_in: 30 }));
    globalThis.fetch = f as never;
    await accessToken();
    await accessToken();
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('keeps the refresh token through a failed refresh', async () => {
    globalThis.fetch = jest.fn(async () => ({ ok: false, status: 503 }) as Response) as never;
    await expect(accessToken()).rejects.toThrow('WHOOP token 503');
    expect(store).toBe('r1');
    globalThis.fetch = jest.fn(async () => ok({ access_token: 'a2', refresh_token: 'r3', expires_in: 3600 })) as never;
    expect(await accessToken()).toBe('a2');
  });

  it('never sends the refresh token anywhere but the relay', async () => {
    const f = jest.fn(async (..._args: unknown[]) => ok({ access_token: 'a', refresh_token: 'r2', expires_in: 3600 }));
    globalThis.fetch = f as never;
    await accessToken();
    expect(String(f.mock.calls[0][0])).toBe('https://mcp.skeypr.com/integrations/whoop/token');
  });

  it('walks the pages with the v2 path and token', async () => {
    const urls: string[] = [];
    globalThis.fetch = jest.fn(async (url: string) => {
      urls.push(url);
      if (url.includes('/integrations/')) return ok({ access_token: 'a', refresh_token: 'r2', expires_in: 3600 });
      return ok(url.includes('nextToken=n1') ? { records: [{ id: '2' }] } : { records: [{ id: '1' }], next_token: 'n1' });
    }) as never;
    const got = await fetchAll('sleep', new Date('2026-11-03T12:00:00Z'));
    expect(got.map((r) => r.id)).toEqual(['1', '2']);
    expect(urls[1]).toContain('https://api.prod.whoop.com/developer/v2/activity/sleep?limit=25');
  });

  it('throws rather than hand back half a list', async () => {
    globalThis.fetch = jest.fn(async (url: string) => (url.includes('/integrations/') ? ok({ access_token: 'a', refresh_token: 'r2', expires_in: 3600 }) : ok({ records: [], next_token: 'more' }))) as never;
    await expect(fetchAll('workout', new Date())).rejects.toThrow('too many');
  });

  it('gets a fresh token once on a 401, and stops on a 429', async () => {
    let tokens = 0;
    let reads = 0;
    globalThis.fetch = jest.fn(async (url: string) => {
      if (url.includes('/integrations/')) return ok({ access_token: `a${++tokens}`, refresh_token: 'r', expires_in: 3600 });
      reads++;
      return reads === 1 ? ({ ok: false, status: 401 } as Response) : ok({ records: [] });
    }) as never;
    await fetchAll('sleep', new Date());
    expect(tokens).toBe(2);
    globalThis.fetch = jest.fn(async () => ({ ok: false, status: 429 }) as Response) as never;
    await expect(fetchAll('sleep', new Date())).rejects.toThrow('WHOOP 429');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('lets go of everything on disconnect, even offline', async () => {
    globalThis.fetch = jest.fn(async () => {
      throw new Error('offline');
    }) as never;
    secure.deleteItemAsync.mockImplementation(async () => {
      store = null;
    });
    await whoopProvider.disconnect();
    expect(store).toBeNull();
  });
});

describe('the suggested sleep hours', () => {
  const now = new Date(2026, 10, 15, 12);
  const night = (day: number, id: string, bed: number, first: number, second: number) => [
    { date: `2026-11-${String(day).padStart(2, '0')}`, startTime: bed, duration: first, externalId: `whoop:sleep|${id}` },
    { date: `2026-11-${String(day + 1).padStart(2, '0')}`, startTime: 0, duration: second, externalId: `whoop:sleep|${id}|next` },
  ];

  it('needs five nights', () => {
    expect(suggestedSleepWindow([...night(10, 'a', 23, 1, 7), ...night(11, 'b', 23, 1, 7)], now)).toBeNull();
  });

  it('reads the usual hours across midnight', () => {
    const events = [10, 11, 12, 13, 14].flatMap((d) => night(d, `n${d}`, 23, 1, 7));
    expect(suggestedSleepWindow(events, now)).toEqual({ from: 23, to: 7 });
  });

  it('ignores naps and old nights', () => {
    const nights = [10, 11, 12, 13].flatMap((d) => night(d, `n${d}`, 23, 1, 7));
    const noise = [
      { date: '2026-11-14', startTime: 14, duration: 1, externalId: 'whoop:nap|z' },
      { date: '2026-10-01', startTime: 23, duration: 1, externalId: 'whoop:sleep|old' },
    ];
    expect(suggestedSleepWindow([...nights, ...noise], now)).toBeNull();
  });

  it('handles a bedtime after midnight', () => {
    expect(typicalSleepWindow([1, 1, 1, 0.5, 1.5].map((bed) => ({ bed, hours: 7 })))).toEqual({ from: 1, to: 8 });
    expect(typicalSleepWindow([23.5, 0.5, 0, 23.75, 0.25].map((bed) => ({ bed, hours: 8 })))).toEqual({ from: 0, to: 8 });
  });

  it('says nothing for a window of no length', () => {
    expect(typicalSleepWindow([1, 2, 3, 4, 5].map((bed) => ({ bed, hours: 24 })))).toBeNull();
    expect(sameWindow(typicalSleepWindow([1, 1, 1, 1, 1].map((bed) => ({ bed, hours: 7 }))), { from: 1, to: 8 })).toBe(true);
  });
});
