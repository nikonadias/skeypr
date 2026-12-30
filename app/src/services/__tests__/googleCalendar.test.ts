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

/* eslint-disable import/first -- babel-plugin-jest-hoist lifts jest.mock() above these */
import type { CalendarEvent } from '@/lib/types';
import { gcalExternalId, mirrorGoogleCalendars, toCalendarDraft } from '../googleCalendar';

const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

describe('toCalendarDraft', () => {
  it('marks an all-day event and skips a cancelled one', () => {
    expect(toCalendarDraft('c', '#111', { id: 'a', summary: 'Holiday', start: { date: '2026-11-11' } })).toMatchObject({ date: '2026-11-11', allDay: true });
    expect(toCalendarDraft('c', '#111', { id: 'b', status: 'cancelled', start: { date: '2026-11-11' } })).toBeNull();
  });
  it('keeps a timed event on its local day with its length', () => {
    const d = toCalendarDraft('c', '#111', { id: 'x', summary: 'Call', start: { dateTime: new Date(2026, 10, 3, 15, 30).toISOString() }, end: { dateTime: new Date(2026, 10, 3, 16, 30).toISOString() } });
    expect(d).toMatchObject({ date: '2026-11-03', startTime: 15.5, duration: 1, source: 'import' });
  });
});

describe('mirrorGoogleCalendars', () => {
  // The mirror window is relative to today; hold the clock on the fixtures' week.
  beforeAll(() => jest.useFakeTimers({ now: new Date(2026, 10, 3, 12, 0), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'queueMicrotask'] }));
  afterAll(() => jest.useRealTimers());

  it('adds new, moves changed and drops what left Google', async () => {
    const at = new Date(2026, 10, 3, 10, 0).toISOString();
    const fetchImpl = jest.fn(async (url: string) =>
      String(url).includes('/token')
        ? reply({ access_token: 't' })
        : reply({ items: [{ id: 'keep', summary: 'Moved', start: { dateTime: at } }, { id: 'new', summary: 'New', start: { date: '2026-11-04' } }] }),
    ) as unknown as typeof fetch;
    const old = (id: string): CalendarEvent => ({ id, title: 'Old', date: '2026-11-02', startTime: 9, duration: 1, color: '#111', source: 'import', externalId: gcalExternalId('cal', id) });
    const added: string[] = [];
    const updated: string[] = [];
    const deleted: string[] = [];
    const out = await mirrorGoogleCalendars({
      selected: ['cal'],
      calendars: [{ id: 'cal', title: 'Work', color: '#222' }],
      existing: [old('keep'), old('gone'), { id: 'mine', title: 'Mine', date: '2026-11-02', startTime: 9, duration: 1, color: '#111' }],
      addEvent: (e) => {
        added.push(e.title);
        return { ...e, id: 'n' };
      },
      updateEvent: (id) => updated.push(id),
      deleteEvent: (id) => deleted.push(id),
      fetchImpl,
    });
    expect(out).toEqual({ added: 1, removed: 1, total: 2 });
    expect(added).toEqual(['New']);
    expect(updated).toEqual(['keep']);
    expect(deleted).toEqual(['gone']);
  });
});
