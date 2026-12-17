/**
 * Regressions from the mirror pass: aging past the window is not a delete, one
 * failing calendar leaves the others alone, every page is read, overlapping
 * runs do not double events, and the phone mirror updates what it keeps.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => 'refresh'),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: jest.fn(), openAuthSessionAsync: jest.fn() }));
jest.mock('expo-calendar/legacy', () => ({ getEventsAsync: jest.fn(), EntityTypes: { EVENT: 'event' } }));

/* eslint-disable import/first -- babel-plugin-jest-hoist lifts jest.mock() above these */
import * as Calendar from 'expo-calendar/legacy';

import type { CalendarEvent } from '@/lib/types';
import { externalIdFor, mirrorDeviceCalendars } from '../deviceCalendars';
import { gcalExternalId, listGoogleCalendars, mirrorGoogleCalendars } from '../googleCalendar';
import { liveMirror, mirrorDrafts, outsideWindow, serialRuns, type Draft } from '../linkedCalendar';

const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response;
const NOW = new Date(2026, 10, 15, 12, 0);
const ev = (id: string, externalId: string, date = '2026-11-10', extra: Partial<CalendarEvent> = {}): CalendarEvent => ({ id, title: 'T', date, startTime: 9, duration: 1, color: '#222', source: 'import', externalId, ...extra });
const store = () => {
  const added: string[] = [];
  const updated: [string, Partial<CalendarEvent>][] = [];
  const deleted: string[] = [];
  return {
    added,
    updated,
    deleted,
    addEvent: (e: Draft) => {
      added.push(e.externalId!);
      return { ...e, id: `n${added.length}` };
    },
    updateEvent: (id: string, u: Partial<CalendarEvent>) => {
      updated.push([id, u]);
    },
    deleteEvent: (id: string) => {
      deleted.push(id);
    },
  };
};
const calendarFetch = (route: (url: string) => Response) =>
  jest.fn(async (url: string) => (String(url).includes('/token') ? reply({ access_token: 't' }) : route(String(url)))) as unknown as typeof fetch;
const calendars = [{ id: 'a', title: 'A', color: '#222' }, { id: 'b', title: 'B', color: '#222' }];

describe('Google mirror', () => {
  it('keeps an event that aged out of the window, while its calendar is on', async () => {
    const s = store();
    await mirrorGoogleCalendars({ selected: ['a'], calendars, existing: [ev('old', gcalExternalId('a', 'old'), '2026-09-01'), ev('off', gcalExternalId('b', 'off'), '2026-09-01')], ...s, fetchImpl: calendarFetch(() => reply({ items: [] })), now: NOW });
    expect(s.deleted).toEqual(['off']);
  });

  it('still deletes an event inside the window that left Google', async () => {
    const s = store();
    await mirrorGoogleCalendars({ selected: ['a'], calendars, existing: [ev('gone', gcalExternalId('a', 'gone'))], ...s, fetchImpl: calendarFetch(() => reply({ items: [] })), now: NOW });
    expect(s.deleted).toEqual(['gone']);
  });

  it('one failing calendar keeps its events and the others still sync', async () => {
    const s = store();
    const failed: string[] = [];
    const fetchImpl = calendarFetch((url) => (url.includes('/calendars/a/') ? reply({}, 404) : reply({ items: [{ id: 'x', summary: 'B', start: { date: '2026-11-20' } }] })));
    await mirrorGoogleCalendars({ selected: ['a', 'b'], calendars, existing: [ev('kept', gcalExternalId('a', 'e'))], ...s, fetchImpl, now: NOW, onCalendarError: (id) => failed.push(id) });
    expect(failed).toEqual(['a']);
    expect(s.deleted).toEqual([]);
    expect(s.added).toEqual([gcalExternalId('b', 'x')]);
  });

  it('reads every page before deciding anything is gone', async () => {
    const s = store();
    const fetchImpl = calendarFetch((url) =>
      url.includes('pageToken=p2')
        ? reply({ items: [{ id: 'two', summary: 'T', start: { date: '2026-11-10' } }] })
        : reply({ nextPageToken: 'p2', items: [{ id: 'one', summary: 'T', start: { date: '2026-11-10' } }] }),
    );
    await mirrorGoogleCalendars({ selected: ['a'], calendars, existing: [ev('e2', gcalExternalId('a', 'two'))], ...s, fetchImpl, now: NOW });
    expect(s.deleted).toEqual([]);
    expect(s.added).toEqual([gcalExternalId('a', 'one')]);
  });

  it('a page that fails keeps everything in that calendar', async () => {
    const s = store();
    const fetchImpl = calendarFetch((url) => (url.includes('pageToken=p2') ? reply({}, 500) : reply({ nextPageToken: 'p2', items: [] })));
    await mirrorGoogleCalendars({ selected: ['a'], calendars, existing: [ev('e', gcalExternalId('a', 'two'))], ...s, fetchImpl, now: NOW });
    expect(s.deleted).toEqual([]);
  });

  it('changes nothing when disconnected during the fetch', async () => {
    const s = store();
    await mirrorGoogleCalendars({ selected: ['a'], calendars, existing: [ev('e', gcalExternalId('a', 'z'))], ...s, fetchImpl: calendarFetch(() => reply({ items: [{ id: 'n', start: { date: '2026-11-20' } }] })), now: NOW, cancelled: () => true });
    expect(s.added).toEqual([]);
    expect(s.deleted).toEqual([]);
  });

  it('reads the store after the wait when given a getter', async () => {
    const s = store();
    let list: CalendarEvent[] = [];
    const fetchImpl = calendarFetch(() => {
      list = [ev('r', gcalExternalId('a', 'same'))];
      return reply({ items: [{ id: 'same', summary: 'T', start: { date: '2026-11-10' } }] });
    });
    await mirrorGoogleCalendars({ selected: ['a'], calendars, existing: () => list, ...s, fetchImpl, now: NOW });
    expect(s.added).toEqual([]);
  });

  it('updates all day, description and color on a kept event', async () => {
    const s = store();
    const fetchImpl = calendarFetch(() => reply({ items: [{ id: 'k', summary: 'T', description: 'Notes', start: { date: '2026-11-10' } }] }));
    await mirrorGoogleCalendars({ selected: ['a'], calendars: [{ id: 'a', title: 'A', color: '#999' }], existing: [ev('k', gcalExternalId('a', 'k'))], ...s, fetchImpl, now: NOW });
    expect(s.updated[0][1]).toMatchObject({ allDay: true, description: 'Notes', color: '#999' });
  });

  it('lists calendars past the first page', async () => {
    const fetchImpl = calendarFetch((url) => (url.includes('pageToken=n') ? reply({ items: [{ id: 'c2' }] }) : reply({ nextPageToken: 'n', items: [{ id: 'c1' }] })));
    expect((await listGoogleCalendars(fetchImpl)).map((c) => c.id)).toEqual(['c1', 'c2']);
  });
});

describe('phone mirror', () => {
  const start = new Date(2026, 10, 10, 12, 0);
  const native = (extra: object = {}) => [{ id: 'e', calendarId: 'c', title: 'New title', startDate: start.toISOString(), endDate: new Date(start.getTime() + 2 * 3_600_000).toISOString(), ...extra }];
  const list = [{ id: 'c', title: 'C', color: '#222', account: 'iCloud' }];

  it('updates a kept event instead of leaving it stale, without churning its id', async () => {
    (Calendar.getEventsAsync as jest.Mock).mockResolvedValue(native());
    const s = store();
    const externalId = externalIdFor('c', 'e', start);
    const out = await mirrorDeviceCalendars({ selected: ['c'], calendars: list, existing: [ev('k', externalId, '2026-11-10', { title: 'Old', startTime: 9 })], ...s, now: NOW });
    expect(s.updated).toHaveLength(1);
    expect(s.updated[0][1]).toMatchObject({ title: 'New title', duration: 2, startTime: 12 });
    expect(s.deleted).toEqual([]);
    expect(out).toEqual({ added: 0, removed: 0, kept: 1 });
  });

  it('keeps an aged out event, and turning the calendar off removes it', async () => {
    (Calendar.getEventsAsync as jest.Mock).mockResolvedValue([]);
    const old = ev('old', externalIdFor('c', 'x', new Date(2026, 8, 1)), '2026-09-01');
    const on = store();
    await mirrorDeviceCalendars({ selected: ['c'], calendars: list, existing: [old], ...on, now: NOW });
    expect(on.deleted).toEqual([]);
    const off = store();
    await mirrorDeviceCalendars({ selected: [], calendars: list, existing: [old], ...off, now: NOW });
    expect(off.deleted).toEqual(['old']);
  });
});

describe('overlapping runs', () => {
  it('serialRuns never overlaps, and a call during a run gets one more after it', async () => {
    let running = 0;
    let peak = 0;
    let runs = 0;
    const gates: (() => void)[] = [];
    const go = serialRuns(async () => {
      runs++;
      running++;
      peak = Math.max(peak, running);
      await new Promise<void>((r) => gates.push(r));
      running--;
    });
    const first = go();
    const second = go();
    const third = go();
    gates.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    gates.shift()!();
    await Promise.all([first, second, third]);
    expect(runs).toBe(2);
    expect(peak).toBe(1);
  });

  it('liveMirror shows a follow up run what the last one added, before React renders', () => {
    const s = store();
    const ref = { current: { events: [] as CalendarEvent[], ...s } };
    const draft = { title: 'T', date: '2026-11-10', startTime: 9, duration: 1, color: '#222', source: 'import', externalId: 'x:1' } as Draft;
    const run = () => {
      const { existing, ...rest } = liveMirror(ref);
      mirrorDrafts({ prefix: 'x:', drafts: [draft], existing: existing(), ...rest });
    };
    run();
    run();
    expect(s.added).toEqual(['x:1']);
  });

  it('collapses copies of one external event', () => {
    const s = store();
    const out = mirrorDrafts({ prefix: 'x:', drafts: [{ title: 'T', date: '2026-11-10', startTime: 9, duration: 1, color: '#222', source: 'import', externalId: 'x:1' } as Draft], existing: [ev('a', 'x:1'), ev('b', 'x:1')], ...s });
    expect(s.deleted).toEqual(['b']);
    expect(out).toMatchObject({ added: 0, removed: 1, total: 1 });
  });
});

describe('outsideWindow', () => {
  it('is false at the edges and true past them', () => {
    expect(outsideWindow('2026-10-16', NOW)).toBe(false);
    expect(outsideWindow('2026-10-15', NOW)).toBe(true);
    expect(outsideWindow('2027-11-15', NOW)).toBe(false);
    expect(outsideWindow('2027-11-16', NOW)).toBe(true);
  });
});
