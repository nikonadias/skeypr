import type { CalendarEvent, Reminder } from '@/lib/types';

import {
  cancelNotification,
  cancelRemindersFor,
  intervalOccurrenceCount,
  intervalOccurrences,
  INTERVAL_SERIES_BUDGET,
  rearmIntervalSeries,
  recurrenceIntervalMinutes,
  scheduleEventReminder,
  scheduleIntervalSeries,
  reminderFires,
  REMINDER_WINDOW_FIRES,
  scheduleReminderNotification,
  TOTAL_PENDING_BUDGET,
} from '../notifications';

/**
 * Stateful expo-notifications mock: tracks the set of currently scheduled
 * notifications so tests can assert the cancel-then-reschedule lifecycle
 * (edit a reminder → exactly ONE scheduled notification remains).
 */
const mockState = {
  scheduled: new Map<string, { content: unknown; trigger: unknown }>(),
  seq: 0,
};

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true })),
  scheduleNotificationAsync: jest.fn(async (req: { content: unknown; trigger: unknown }) => {
    const id = `notif_${++mockState.seq}`;
    mockState.scheduled.set(id, req);
    return id;
  }),
  cancelScheduledNotificationAsync: jest.fn(async (id: string) => {
    if (!mockState.scheduled.has(id)) throw new Error(`no scheduled notification ${id}`);
    mockState.scheduled.delete(id);
  }),
  getAllScheduledNotificationsAsync: jest.fn(async () =>
    [...mockState.scheduled.entries()].map(([identifier, req]) => ({ identifier, ...req })),
  ),
  SchedulableTriggerInputTypes: { DATE: 'date', CALENDAR: 'calendar' },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports -- typed handle onto the mock above
const Notifications = require('expo-notifications') as {
  cancelScheduledNotificationAsync: jest.Mock;
  scheduleNotificationAsync: jest.Mock;
};

const futureEvent = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'e1',
  title: 'Dentist',
  date: '2099-06-15',
  startTime: 9,
  duration: 1,
  color: '#008000',
  ...over,
});

const futureReminder = (over: Partial<Reminder> = {}): Reminder => ({
  id: 'r1',
  title: 'Pay rent',
  date: '2099-06-15',
  startTime: '09:00',
  completed: false,
  recurrence: { type: 'once' },
  ...over,
});

beforeEach(() => {
  mockState.scheduled.clear();
  mockState.seq = 0;
  jest.clearAllMocks();
});

describe('local date parsing (timezone shift fix)', () => {
  it('scheduleEventReminder treats a bare yyyy-mm-dd as LOCAL, not UTC midnight', async () => {
    const id = await scheduleEventReminder(futureEvent(), 10);
    expect(id).toBe('notif_1');
    const req = mockState.scheduled.get(id!) as { trigger: { type: string; date: Date } };
    // 09:00 local minus 10 min lead — on the SAME local day. With the old
    // `new Date('2099-06-15')` (UTC midnight) this lands on June 14 in Miami.
    expect(req.trigger.type).toBe('date');
    expect(req.trigger.date.getFullYear()).toBe(2099);
    expect(req.trigger.date.getMonth()).toBe(5);
    expect(req.trigger.date.getDate()).toBe(15);
    expect(req.trigger.date.getHours()).toBe(8);
    expect(req.trigger.date.getMinutes()).toBe(50);
  });

  it('scheduleReminderNotification fires at the LOCAL date/time', async () => {
    const id = await scheduleReminderNotification(futureReminder());
    const req = mockState.scheduled.get(id!) as { trigger: { type: string; date: Date } };
    expect(req.trigger.type).toBe('date');
    expect(req.trigger.date.getDate()).toBe(15);
    expect(req.trigger.date.getHours()).toBe(9);
    expect(req.trigger.date.getMinutes()).toBe(0);
  });

  it('weekly reminders derive the repeat weekday from the LOCAL date', async () => {
    // 2020-06-15 is a Monday (local). UTC-midnight parsing in a negative offset
    // would compute Sunday and repeat on the wrong weekday forever.
    const id = await scheduleReminderNotification(futureReminder({ date: '2020-06-15', recurrence: { type: 'weekly' } }));
    const req = mockState.scheduled.get(id!) as {
      trigger: { type: string; repeats: boolean; weekday: number; hour: number; minute: number };
    };
    expect(req.trigger.type).toBe('calendar');
    expect(req.trigger.repeats).toBe(true);
    expect(req.trigger.weekday).toBe(2); // expo/iOS: 1 = Sunday, 2 = Monday
    expect(req.trigger.hour).toBe(9);
  });
});

describe('cancelNotification', () => {
  it('no-ops on undefined/null without touching the API', async () => {
    await expect(cancelNotification(undefined)).resolves.toBeUndefined();
    await expect(cancelNotification(null)).resolves.toBeUndefined();
    expect(Notifications.cancelScheduledNotificationAsync).not.toHaveBeenCalled();
  });

  it('cancels a scheduled notification by id', async () => {
    const id = await scheduleReminderNotification(futureReminder());
    expect(mockState.scheduled.size).toBe(1);
    await cancelNotification(id);
    expect(mockState.scheduled.size).toBe(0);
  });

  it('swallows errors for unknown / already-fired ids', async () => {
    await expect(cancelNotification('never_scheduled')).resolves.toBeUndefined();
    expect(Notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith('never_scheduled');
  });
});

describe('cancel-then-reschedule lifecycle (edit flow)', () => {
  it('editing a reminder leaves exactly ONE scheduled notification', async () => {
    // Create: schedule + persist the id (what AddEventSheet / contexts now do).
    let reminder = futureReminder();
    const firstId = await scheduleReminderNotification(reminder);
    reminder = { ...reminder, notificationId: firstId ?? undefined };
    expect(mockState.scheduled.size).toBe(1);

    // Edit the time: cancel the stored id BEFORE rescheduling.
    const edited = { ...reminder, startTime: '14:30' };
    await cancelNotification(reminder.notificationId);
    const secondId = await scheduleReminderNotification(edited);

    expect(secondId).not.toBe(firstId);
    expect(mockState.scheduled.size).toBe(1); // no duplicate left behind
    expect(mockState.scheduled.has(secondId!)).toBe(true);
  });

  it('editing a repeating reminder replaces the repeating trigger too', async () => {
    let reminder = futureReminder({ date: '2020-06-15', recurrence: { type: 'daily' } });
    const firstId = await scheduleReminderNotification(reminder);
    reminder = { ...reminder, notificationId: firstId ?? undefined };

    await cancelNotification(reminder.notificationId);
    const secondId = await scheduleReminderNotification({ ...reminder, startTime: '18:00' });

    expect(mockState.scheduled.size).toBe(1);
    const req = mockState.scheduled.get(secondId!) as { trigger: { hour: number; repeats: boolean } };
    expect(req.trigger.repeats).toBe(true);
    expect(req.trigger.hour).toBe(18);
  });

  it('deleting after create leaves ZERO scheduled notifications', async () => {
    const event = futureEvent();
    const id = await scheduleEventReminder(event);
    await cancelNotification(id); // what deleteEvent/deleteReminder now do
    expect(mockState.scheduled.size).toBe(0);
  });

  it('tones map to bundled CAF sounds; silent disables; default stays system', async () => {
    const chimeId = await scheduleReminderNotification(futureReminder({ tone: 'chime' }));
    const alarmId = await scheduleReminderNotification(futureReminder({ tone: 'alarm' }));
    const silentId = await scheduleReminderNotification(futureReminder({ tone: 'silent' }));
    const defId = await scheduleReminderNotification(futureReminder({}));
    const sound = (id: string | null) =>
      (mockState.scheduled.get(id!) as { content: { sound: unknown } }).content.sound;
    expect(sound(chimeId)).toBe('chime.caf');
    expect(sound(alarmId)).toBe('alarm.caf');
    expect(sound(silentId)).toBe(false);
    expect(sound(defId)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Interval series. "Set an alarm every 5 minutes for the rest of the day" was
// the most common request from testers handed a phone, and it produced exactly
// one reminder at 09:00 that had already passed — so nothing ever fired and
// nothing said so. These tests exist so that cannot come back.
// ---------------------------------------------------------------------------

describe('intervalOccurrences', () => {
  const start = new Date(2026, 7, 26, 14, 20, 0);

  it('walks forward from `from`, not from `start`', () => {
    const from = new Date(2026, 7, 26, 15, 0, 0);
    const fires = intervalOccurrences(start, 5, new Date(2026, 7, 26, 23, 59, 0), from, 3);
    expect(fires.map((d) => d.getHours() * 60 + d.getMinutes())).toEqual([
      15 * 60 + 5, 15 * 60 + 10, 15 * 60 + 15,
    ]);
  });

  it('never schedules at or before `from`', () => {
    const from = new Date(2026, 7, 26, 14, 20, 0); // exactly on an occurrence
    const [first] = intervalOccurrences(start, 5, null, from, 1);
    expect(first!.getTime()).toBeGreaterThan(from.getTime());
  });

  it('stops at `until`', () => {
    const until = new Date(2026, 7, 26, 14, 35, 0);
    const fires = intervalOccurrences(start, 5, until, start, 99);
    expect(fires).toHaveLength(3); // 14:25, 14:30, 14:35
    expect(fires.at(-1)!.getMinutes()).toBe(35);
  });

  it('caps at the budget so one series cannot eat the whole 64-slot device limit', () => {
    const fires = intervalOccurrences(start, 5, new Date(2026, 7, 26, 23, 59, 0), start);
    expect(fires.length).toBe(INTERVAL_SERIES_BUDGET);
    expect(INTERVAL_SERIES_BUDGET).toBeLessThan(64);
  });

  it('does not loop forever catching up a series begun long ago', () => {
    const longAgo = new Date(2020, 0, 1, 0, 0, 0);
    const fires = intervalOccurrences(longAgo, 1, null, start, 5);
    expect(fires).toHaveLength(5);
    expect(fires[0]!.getFullYear()).toBe(2026);
  });

  it('returns nothing for a nonsense interval instead of throwing', () => {
    expect(intervalOccurrences(start, 0, null, start)).toEqual([]);
    expect(intervalOccurrences(start, -5, null, start)).toEqual([]);
    expect(intervalOccurrences(new Date(NaN), 5, null, start)).toEqual([]);
    expect(intervalOccurrences(start, 5, new Date('nope'), start)).toEqual([]);
  });
});

describe('intervalOccurrenceCount', () => {
  it('counts what the user is actually asking for', () => {
    const start = new Date(2026, 7, 26, 14, 20, 0);
    const until = new Date(2026, 7, 26, 23, 59, 0);
    // 9h39m / 5min = 115, +1 for the first fire.
    expect(intervalOccurrenceCount(start, 5, until)).toBe(116);
  });

  it('is Infinity with no bound — which is what the UI warns on', () => {
    expect(intervalOccurrenceCount(new Date(), 5, null)).toBe(Infinity);
  });
});

describe('recurrenceIntervalMinutes', () => {
  it('converts each custom unit', () => {
    const at = (customUnit: string, customInterval: number) =>
      recurrenceIntervalMinutes(
        futureReminder({ recurrence: { type: 'custom', customInterval, customUnit } as never }),
      );
    expect(at('minutes', 5)).toBe(5);
    expect(at('hours', 2)).toBe(120);
    expect(at('days', 1)).toBe(1440);
    expect(at('weeks', 1)).toBe(10080);
  });

  it('leaves months alone — they are not a fixed number of minutes', () => {
    expect(
      recurrenceIntervalMinutes(
        futureReminder({ recurrence: { type: 'custom', customInterval: 1, customUnit: 'months' } }),
      ),
    ).toBeNull();
  });

  it('is null for a named cadence, which the calendar trigger handles', () => {
    expect(recurrenceIntervalMinutes(futureReminder({ recurrence: { type: 'daily' } }))).toBeNull();
  });
});

describe('scheduleIntervalSeries', () => {
  const everyFive = (over = {}) =>
    futureReminder({
      id: 'series1',
      date: '2099-06-15',
      startTime: '09:00',
      recurrence: {
        type: 'custom',
        customInterval: 5,
        customUnit: 'minutes',
        until: new Date(2099, 5, 15, 10, 0, 0).toISOString(),
      },
      ...over,
    });

  it('fans out one dated notification per occurrence', async () => {
    const ids = await scheduleIntervalSeries(everyFive(), new Date(2099, 5, 15, 8, 59, 0));
    expect(ids).toHaveLength(13); // 09:00 → 10:00 inclusive
    expect(mockState.scheduled.size).toBe(13);
  });

  it('REFUSES a sub-hourly cadence with no end — it would evict every other alarm', async () => {
    const ids = await scheduleIntervalSeries(
      everyFive({ recurrence: { type: 'custom', customInterval: 5, customUnit: 'minutes' } }),
      new Date(2099, 5, 15, 8, 59, 0),
    );
    expect(ids).toEqual([]);
    expect(mockState.scheduled.size).toBe(0);
  });

  it('allows an unbounded cadence once it is hourly or slower', async () => {
    const ids = await scheduleIntervalSeries(
      everyFive({ recurrence: { type: 'custom', customInterval: 2, customUnit: 'hours' } }),
      new Date(2099, 5, 15, 8, 59, 0),
    );
    expect(ids.length).toBe(INTERVAL_SERIES_BUDGET);
  });

  it('tags every fire with its reminder id so the series can be cancelled', async () => {
    await scheduleIntervalSeries(everyFive(), new Date(2099, 5, 15, 8, 59, 0));
    for (const req of mockState.scheduled.values()) {
      expect((req.content as { data: { reminderId: string; series: boolean } }).data).toMatchObject({
        reminderId: 'series1',
        series: true,
      });
    }
  });
});

describe('scheduleReminderNotification routes interval cadences to the series', () => {
  it('an every-5-minutes reminder produces many fires, not one', async () => {
    const id = await scheduleReminderNotification(
      futureReminder({
        id: 'r-int',
        date: '2099-06-15',
        startTime: '09:00',
        recurrence: {
          type: 'custom',
          customInterval: 5,
          customUnit: 'minutes',
          until: new Date(2099, 5, 15, 9, 30, 0).toISOString(),
        },
      }),
    );
    expect(id).toBe('notif_1');
    expect(mockState.scheduled.size).toBeGreaterThan(1);
  });
});

describe('cancelRemindersFor', () => {
  it('clears the whole series, not just the id that got stored', async () => {
    await scheduleIntervalSeries(
      futureReminder({
        id: 'series1',
        date: '2099-06-15',
        startTime: '09:00',
        recurrence: {
          type: 'custom',
          customInterval: 5,
          customUnit: 'minutes',
          until: new Date(2099, 5, 15, 10, 0, 0).toISOString(),
        },
      }),
      new Date(2099, 5, 15, 8, 59, 0),
    );
    expect(mockState.scheduled.size).toBe(13);

    const cancelled = await cancelRemindersFor('series1');
    expect(cancelled).toBe(13);
    expect(mockState.scheduled.size).toBe(0);
  });

  it('leaves other reminders alone', async () => {
    await scheduleReminderNotification(futureReminder({ id: 'keep-me' }));
    await scheduleIntervalSeries(
      futureReminder({
        id: 'drop-me',
        date: '2099-06-15',
        recurrence: {
          type: 'custom',
          customInterval: 30,
          customUnit: 'minutes',
          until: new Date(2099, 5, 15, 11, 0, 0).toISOString(),
        },
      }),
      new Date(2099, 5, 15, 8, 59, 0),
    );
    const before = mockState.scheduled.size;
    await cancelRemindersFor('drop-me');
    expect(mockState.scheduled.size).toBe(1);
    expect(before).toBeGreaterThan(1);
  });
});

describe('rearmIntervalSeries', () => {
  const series = futureReminder({
    id: 'long',
    date: '2099-06-15',
    startTime: '09:00',
    recurrence: {
      type: 'custom',
      customInterval: 5,
      customUnit: 'minutes',
      until: new Date(2099, 5, 16, 0, 0, 0).toISOString(),
    },
  });

  it('tops up a series that has burned down', async () => {
    await scheduleIntervalSeries(series, new Date(2099, 5, 15, 8, 59, 0));
    // Simulate most of the window having fired.
    const ids = [...mockState.scheduled.keys()];
    for (const id of ids.slice(0, ids.length - 2)) mockState.scheduled.delete(id);
    expect(mockState.scheduled.size).toBe(2);

    const added = await rearmIntervalSeries([series], new Date(2099, 5, 15, 12, 0, 0));
    expect(added).toBe(INTERVAL_SERIES_BUDGET);
    expect(mockState.scheduled.size).toBe(INTERVAL_SERIES_BUDGET);
  });

  it('leaves a well-stocked series untouched', async () => {
    await scheduleIntervalSeries(series, new Date(2099, 5, 15, 8, 59, 0));
    const before = mockState.scheduled.size;
    const added = await rearmIntervalSeries([series], new Date(2099, 5, 15, 9, 0, 0));
    expect(added).toBe(0);
    expect(mockState.scheduled.size).toBe(before);
  });

  it('ignores reminders that are not interval series', async () => {
    const added = await rearmIntervalSeries([futureReminder({ date: '2020-06-15', recurrence: { type: 'daily' } })]);
    expect(added).toBe(0);
  });
});

describe('weekday sets ("alarm at 7am every weekday")', () => {
  it('schedules one repeating trigger per named day, all tagged with the reminder id', async () => {
    const r = futureReminder({
      id: 'wk',
      date: '2020-06-15',
      startTime: '07:00',
      recurrence: { type: 'weekly', weekdays: [1, 2, 3, 4, 5] },
    });
    const first = await scheduleReminderNotification(r);
    expect(first).not.toBeNull();
    const all = [...mockState.scheduled.values()];
    expect(all).toHaveLength(5);
    expect(all.map((n) => (n.trigger as { weekday: number; repeats: boolean }).weekday)).toEqual([2, 3, 4, 5, 6]);
    expect(all.every((n) => (n.trigger as { repeats: boolean }).repeats)).toBe(true);
    expect(all.every((n) => (n.content as { data: { reminderId: string } }).data.reminderId === 'wk')).toBe(true);

    // Deleting the reminder sweeps every one of them, not just the stored id.
    expect(await cancelRemindersFor('wk')).toBe(5);
    expect(mockState.scheduled.size).toBe(0);
  });

  it('a single weekday is the ordinary weekly trigger', async () => {
    await scheduleReminderNotification(futureReminder({ date: '2020-06-16', recurrence: { type: 'weekly', weekdays: [2] } }));
    expect(mockState.scheduled.size).toBe(1);
  });
});

describe('the target phrase, end to end in the scheduler', () => {
  // "set an alarm every 5 minutes for the next hour", asked at 10:00.
  const now = new Date(2099, 5, 15, 10, 0, 0);
  const until = new Date(now.getTime() + 3_600_000);

  it('counts 12 alerts from now — 10:05 through 11:00', () => {
    expect(intervalOccurrenceCount(now, 5, until, now)).toBe(12);
  });

  it('schedules exactly those 12', async () => {
    const r = futureReminder({
      id: 'p1',
      date: '2099-06-15',
      startTime: '10:00',
      recurrence: { type: 'custom', customInterval: 5, customUnit: 'minutes', until: until.toISOString() },
    });
    const ids = await scheduleIntervalSeries(r, now);
    expect(ids).toHaveLength(12);
    const fires = [...mockState.scheduled.values()].map((n) => (n.trigger as { date: Date }).date.getTime());
    expect(fires[0]).toBe(now.getTime() + 5 * 60_000);
    expect(fires[fires.length - 1]).toBe(until.getTime());
  });

  it('the count shown before saving is the count that lands, even mid-series', () => {
    const start = new Date(2099, 5, 15, 9, 0, 0);
    const later = new Date(2099, 5, 15, 9, 47, 0);
    const end = new Date(2099, 5, 15, 10, 0, 0);
    expect(intervalOccurrenceCount(start, 5, end, later)).toBe(intervalOccurrences(start, 5, end, later).length);
  });
});

describe('reminder alarms on the cadences a calendar trigger cannot say', () => {
  const pending = () => [...mockState.scheduled.values()] as { trigger: { type: string; date?: Date } }[];
  const firesOf = () => pending().map((n) => n.trigger.date!.getTime()).sort((a, b) => a - b);
  const DAY = 86_400_000;

  it.each([
    ['bi-weekly', 14],
    ['quarterly', 89],
    ['semi-annually', 181],
  ] as const)('%s lays out dated fires, not one', async (type, minGapDays) => {
    await scheduleReminderNotification(futureReminder({ date: '2020-01-15', recurrence: { type } }));
    expect(mockState.scheduled.size).toBeGreaterThan(4);
    expect(pending().every((n) => n.trigger.type === 'date')).toBe(true);
    const fires = firesOf();
    expect(fires[0]).toBeGreaterThan(Date.now());
    for (let i = 1; i < fires.length; i++) expect(fires[i] - fires[i - 1]).toBeGreaterThanOrEqual((minGapDays - 1) * DAY);
  });

  it('custom months fire on their day', async () => {
    await scheduleReminderNotification(futureReminder({ date: '2020-01-10', recurrence: { type: 'custom', customInterval: 2, customUnit: 'months' } }));
    const fires = firesOf().map((t) => new Date(t));
    expect(fires.length).toBeGreaterThan(5);
    expect(fires.every((d) => d.getDate() === 10 && d.getMonth() % 2 === 0)).toBe(true);
  });

  it('a daily reminder with an end date stops there', () => {
    const r = futureReminder({ date: '2030-03-01', endDate: '2030-03-03', recurrence: { type: 'daily' } });
    const fires = reminderFires(r, new Date(2030, 2, 1, 8, 0, 0), 12);
    expect(fires.map((d) => d.getDate())).toEqual([1, 2, 3]);
  });

  it('a daily reminder past its end date schedules nothing', async () => {
    const id = await scheduleReminderNotification(futureReminder({ date: '2020-03-01', endDate: '2020-03-03', recurrence: { type: 'daily' } }));
    expect(id).toBeNull();
    expect(mockState.scheduled.size).toBe(0);
  });

  it('a daily reminder dated later waits for its start', async () => {
    await scheduleReminderNotification(futureReminder({ date: '2099-06-15', recurrence: { type: 'daily' } }));
    expect(firesOf()[0]).toBe(new Date(2099, 5, 15, 9, 0, 0).getTime());
  });

  it('a weekday set dated later fires only on those days, from its start', () => {
    const r = futureReminder({ date: '2030-03-04', recurrence: { type: 'weekly', weekdays: [1, 3] } });
    const fires = reminderFires(r, new Date(2030, 0, 1), 4);
    expect(fires.map((d) => d.getDay())).toEqual([1, 3, 1, 3]);
    expect(fires[0].getDate()).toBe(4);
  });

  it('a completed reminder gets no alarm', async () => {
    expect(await scheduleReminderNotification(futureReminder({ completed: true }))).toBeNull();
    expect(mockState.scheduled.size).toBe(0);
  });

  it('editing a windowed reminder leaves one window, with only the stored id cancelled', async () => {
    const r = futureReminder({ date: '2020-01-15', recurrence: { type: 'bi-weekly' } });
    const id = await scheduleReminderNotification(r);
    await cancelNotification(id);
    await scheduleReminderNotification({ ...r, startTime: '18:00' });
    expect(mockState.scheduled.size).toBe(REMINDER_WINDOW_FIRES);
  });

  it('custom days keep the clock time across a daylight saving change', () => {
    // US spring forward, 2030-03-10. A fixed 24 hours would land an hour off after it.
    const r = futureReminder({ date: '2030-03-08', startTime: '09:00', recurrence: { type: 'custom', customInterval: 1, customUnit: 'days' } });
    const fires = reminderFires(r, new Date(2030, 2, 8, 8, 0, 0), 5);
    expect(fires.map((d) => d.getHours())).toEqual([9, 9, 9, 9, 9]);
    expect(fires.map((d) => d.getDate())).toEqual([8, 9, 10, 11, 12]);
  });

  it('custom weeks step whole weeks, even from long ago', () => {
    const r = futureReminder({ date: '2020-01-06', recurrence: { type: 'custom', customInterval: 2, customUnit: 'weeks' } });
    const fires = reminderFires(r, new Date(2030, 0, 1), 3);
    expect(fires.every((d) => d.getDay() === 1 && d.getHours() === 9)).toBe(true);
    expect((fires[1].getTime() - fires[0].getTime()) / DAY).toBeCloseTo(14, 1);
  });

  it('hours stay a fixed interval', () => {
    const r = futureReminder({ date: '2030-03-08', recurrence: { type: 'custom', customInterval: 6, customUnit: 'hours' } });
    const fires = reminderFires(r, new Date(2030, 2, 8, 8, 0, 0), 2);
    expect(fires[1].getTime() - fires[0].getTime()).toBe(6 * 3_600_000);
  });
});

describe('rearm keeps every alarm honest', () => {
  const NOW = new Date(2030, 0, 1, 12, 0, 0);
  const ownerCount = () => {
    const counts = new Map<string, number>();
    for (const n of mockState.scheduled.values()) {
      const id = (n.content as { data: { reminderId: string } }).data.reminderId;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  };
  const series = (id: string) =>
    futureReminder({ id, date: '2029-12-31', recurrence: { type: 'custom', customInterval: 1, customUnit: 'hours' } });

  it('tops up a bi-weekly window that burned down, and only then', async () => {
    const r = futureReminder({ date: '2020-01-15', recurrence: { type: 'bi-weekly' } });
    expect(await rearmIntervalSeries([r], NOW)).toBe(REMINDER_WINDOW_FIRES);
    expect(await rearmIntervalSeries([r], NOW)).toBe(0);
    const ids = [...mockState.scheduled.keys()];
    for (const id of ids.slice(0, ids.length - 2)) mockState.scheduled.delete(id);
    expect(await rearmIntervalSeries([r], NOW)).toBe(REMINDER_WINDOW_FIRES);
  });

  it('two series share the budget instead of queueing 96', async () => {
    await rearmIntervalSeries([series('a'), series('b')], NOW);
    expect(mockState.scheduled.size).toBeLessThanOrEqual(TOTAL_PENDING_BUDGET);
    expect(ownerCount().get('a')).toBeGreaterThan(20);
    expect(ownerCount().get('b')).toBeGreaterThan(20);
  });

  it('trims a full series to make room for a new one', async () => {
    await scheduleIntervalSeries(series('a'), NOW);
    await scheduleIntervalSeries(series('c'), NOW, 48);
    expect(mockState.scheduled.size).toBe(96);
    await rearmIntervalSeries([series('a'), series('c')], NOW);
    expect(mockState.scheduled.size).toBeLessThanOrEqual(TOTAL_PENDING_BUDGET);
  });

  it('other alarms count against the budget', async () => {
    for (let i = 0; i < 50; i++) await scheduleEventReminder(futureEvent({ id: `e${i}` }));
    await rearmIntervalSeries([series('a')], NOW);
    expect(mockState.scheduled.size).toBe(TOTAL_PENDING_BUDGET);
  });

  it('clears the old repeating trigger of a reminder already completed or ended', async () => {
    const done = futureReminder({ id: 'done', date: '2020-01-01', recurrence: { type: 'daily' } });
    const ended = futureReminder({ id: 'ended', date: '2020-01-01', recurrence: { type: 'daily' } });
    await scheduleReminderNotification(done);
    await scheduleReminderNotification(ended);
    expect(mockState.scheduled.size).toBe(2);
    await rearmIntervalSeries([{ ...done, completed: true }, { ...ended, endDate: '2020-02-01' }], NOW);
    expect(mockState.scheduled.size).toBe(0);
  });

  it('replaces an old trigger on a bi-weekly with dated fires', async () => {
    const r = futureReminder({ date: '2020-01-15', recurrence: { type: 'bi-weekly' } });
    mockState.scheduled.set('legacy', { content: { data: { reminderId: r.id } }, trigger: { type: 'date' } });
    await rearmIntervalSeries([r], NOW);
    expect(mockState.scheduled.has('legacy')).toBe(false);
    expect(mockState.scheduled.size).toBe(REMINDER_WINDOW_FIRES);
  });

  it('turns a window into the repeating trigger once its start has arrived', async () => {
    const r = futureReminder({ date: '2029-12-30', recurrence: { type: 'daily' } });
    await scheduleIntervalSeries(r, new Date(2029, 11, 1), 3);
    expect(await rearmIntervalSeries([r], NOW)).toBe(1);
    const [only] = [...mockState.scheduled.values()] as { trigger: { repeats?: boolean } }[];
    expect(mockState.scheduled.size).toBe(1);
    expect(only.trigger.repeats).toBe(true);
  });

  it('leaves a one time reminder alone', async () => {
    await scheduleReminderNotification(futureReminder());
    expect(await rearmIntervalSeries([futureReminder()], NOW)).toBe(0);
    expect(mockState.scheduled.size).toBe(1);
  });
});
