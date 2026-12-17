/**
 * The wiring around the feed parser: alarms follow a moved event, a sync that
 * never finished is not retried at every launch, a preset gets the same row on
 * every install, and two installs collapse to one copy.
 */
const mockFetchICS = jest.fn(async (_url: string) => '');
const mockMove = jest.fn(async (_e: unknown) => 'nid-moved' as string | null);
const mockCalendar = {
  events: [] as CalendarEvent[],
  addEvent: jest.fn((e: Omit<CalendarEvent, 'id'>) => ({ ...e, id: 'new' }) as CalendarEvent),
  updateEvent: jest.fn(),
  deleteEvent: jest.fn(),
};
const mockFlags = { tourDone: true };

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@/state/CalendarContext', () => ({ useCalendar: () => mockCalendar }));
jest.mock('@/services/notifications', () => ({ moveEventAlarm: (e: unknown) => mockMove(e) }));
jest.mock('@/services/sync/useStoreSync', () => ({ useStoreSync: jest.fn() }));
jest.mock('@/services/sync/specs', () => ({ SYNC: { calendarFeeds: {} } }));
jest.mock('@/lib/onboardingFlags', () => ({ getOnboardingFlags: async () => mockFlags }));
jest.mock('@/services/holidayCalendars', () => ({
  holidayFeedUrl: (id: string) => `https://calendar.google.com/ical/${id}/public/basic.ics`,
  regionalPreset: () => ({ googleId: 'usa', label: 'US holidays' }),
}));
jest.mock('@/services/icsImport', () => ({
  ...jest.requireActual('@/services/icsImport'),
  fetchICS: (url: string) => mockFetchICS(url),
}));

/* eslint-disable import/first -- babel-plugin-jest-hoist lifts jest.mock() above these */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect } from 'react';
import renderer, { act } from 'react-test-renderer';

import type { CalendarEvent } from '@/lib/types';
import { CALENDAR_FEEDS_KEY, FEED_ATTEMPTS_KEY, backedOff, CalendarFeedsProvider, useCalendarFeeds } from '@/state/CalendarFeedsContext';
import { feedEventPrefix } from '@/services/icsImport';
import { makeFeed } from '@/services/calendarFeeds';
import { __resetPersistentStore, envelope } from '@/services/persistentStore';
/* eslint-enable import/first */

let api: ReturnType<typeof useCalendarFeeds>;
function Probe() {
  const f = useCalendarFeeds();
  useEffect(() => {
    api = f;
  });
  return null;
}

const URL_A = 'https://canvas.example.edu/feeds/calendars/user_abc.ics';
const YEAR = new Date().getFullYear() + 1;
const ICS = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:hw', 'SUMMARY:Essay', `DTSTART:${YEAR}1212T120000`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');

const mount = async () => {
  await act(async () => {
    renderer.create(
      <CalendarFeedsProvider>
        <Probe />
      </CalendarFeedsProvider>,
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
};

beforeEach(async () => {
  __resetPersistentStore();
  await AsyncStorage.clear();
  jest.clearAllMocks();
  mockCalendar.events = [];
  mockFlags.tourDone = true;
  mockFetchICS.mockImplementation(async () => ICS);
});

it('moves the alarm of an event the feed moved and stores the new id', async () => {
  mockCalendar.events = [
    { id: 'e', title: 'Essay', date: `${YEAR}-12-10`, startTime: 12, duration: 1, color: '#000', source: 'import', externalId: `${feedEventPrefix(URL_A)}hw`, notificationId: 'nid-old' },
  ];
  await mount();
  await act(async () => {
    await api.addFeed(URL_A);
  });
  expect(mockMove).toHaveBeenCalledWith(expect.objectContaining({ id: 'e', date: `${YEAR}-12-12`, notificationId: 'nid-old' }));
  expect(mockCalendar.updateEvent).toHaveBeenCalledWith('e', { notificationId: 'nid-moved' });
});

it('joins two syncs of one feed instead of importing twice', async () => {
  await mount();
  await act(async () => {
    await Promise.all([api.addFeed(URL_A)]);
  });
  mockFetchICS.mockClear();
  const id = api.feeds[0]!.id;
  await act(async () => {
    await Promise.all([api.syncFeed(id), api.syncFeed(id)]);
  });
  expect(mockFetchICS).toHaveBeenCalledTimes(1);
});

it('clears the attempt when a sync ends, and leaves none after a failure', async () => {
  mockFetchICS.mockImplementation(async () => {
    throw new Error('down');
  });
  await mount();
  await act(async () => {
    await api.addFeed(URL_A);
  });
  expect(JSON.parse((await AsyncStorage.getItem(FEED_ATTEMPTS_KEY)) ?? '{}')).toEqual({});
  expect(api.feeds[0]!.lastError).toBe('down');
});

it('does not retry at launch a feed whose last sync never finished, for a while', async () => {
  const feed = makeFeed(URL_A, { id: 'stuck' });
  await AsyncStorage.setItem(CALENDAR_FEEDS_KEY, envelope(1, [feed]));
  await AsyncStorage.setItem(FEED_ATTEMPTS_KEY, JSON.stringify({ stuck: new Date().toISOString() }));
  await mount();
  expect(mockFetchICS).not.toHaveBeenCalled();
});

it('tries again once the back off has passed', () => {
  const now = new Date(2030, 0, 1, 12);
  expect(backedOff(new Date(2030, 0, 1, 10).toISOString(), now)).toBe(true);
  expect(backedOff(new Date(2030, 0, 1, 2).toISOString(), now)).toBe(false);
  expect(backedOff(undefined, now)).toBe(false);
});

it('gives a preset the same row on every install', async () => {
  mockFlags.tourDone = false;
  await mount();
  const first = api.feeds[0]!.id;
  __resetPersistentStore();
  await AsyncStorage.clear();
  await mount();
  expect(api.feeds[0]!.id).toBe(first);
  expect(first.startsWith('feed_preset_')).toBe(true);
});

it('collapses a second copy of a feed event', async () => {
  const ev = (id: string): CalendarEvent => ({ id, title: 'H', date: '2099-07-04', startTime: 9, duration: 1, color: '#000', source: 'import', externalId: `${feedEventPrefix(URL_A)}h` });
  mockCalendar.events = [ev('a'), ev('b')];
  await mount();
  expect(mockCalendar.deleteEvent).toHaveBeenCalledWith('b');
  expect(mockCalendar.deleteEvent).not.toHaveBeenCalledWith('a');
});

it('keeps the events of a removed feed unless asked', async () => {
  const mine = { id: 'mine', title: 'H', date: '2099-07-04', startTime: 9, duration: 1, color: '#000', source: 'import', externalId: `${feedEventPrefix(URL_A)}h` } as CalendarEvent;
  await mount();
  await act(async () => {
    await api.addFeed(URL_A);
  });
  const id = api.feeds[0]!.id;
  mockCalendar.events = [mine];
  await mount();
  mockCalendar.deleteEvent.mockClear();
  await act(async () => {
    api.removeFeed(id);
  });
  expect(mockCalendar.deleteEvent).not.toHaveBeenCalled();
});

it('removes them when asked', async () => {
  await mount();
  await act(async () => {
    await api.addFeed(URL_A);
  });
  const mine = { id: 'mine', title: 'H', date: '2099-07-04', startTime: 9, duration: 1, color: '#000', source: 'import', externalId: `${feedEventPrefix(URL_A)}h` } as CalendarEvent;
  mockCalendar.events = [mine];
  await mount();
  await act(async () => {
    api.removeFeed(api.feeds[0]!.id, { removeEvents: true });
  });
  expect(mockCalendar.deleteEvent).toHaveBeenCalledWith('mine');
});
