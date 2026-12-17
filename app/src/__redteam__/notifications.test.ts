/**
 * RED TEAM: src/services/notifications.ts
 *
 * Failing tests here are the findings log — each test asserts the behavior the
 * code SHOULD have; a failure demonstrates the defect (typically: garbage in →
 * notification scheduled with an Invalid Date or NaN calendar components handed
 * straight to the native layer, instead of returning null).
 */
import type { CalendarEvent, Reminder } from '@/lib/types';

import {
  cancelNotification,
  scheduleEventReminder,
  scheduleReminderNotification,
} from '../services/notifications';

const mockState = {
  scheduled: new Map<string, { content: any; trigger: any }>(),
  seq: 0,
};

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true })),
  scheduleNotificationAsync: jest.fn(async (req: { content: unknown; trigger: unknown }) => {
    const id = `notif_${++mockState.seq}`;
    mockState.scheduled.set(id, req as { content: any; trigger: any });
    return id;
  }),
  cancelScheduledNotificationAsync: jest.fn(async (id: string) => {
    if (!mockState.scheduled.has(id)) throw new Error(`no scheduled notification ${id}`);
    mockState.scheduled.delete(id);
  }),
  SchedulableTriggerInputTypes: { DATE: 'date', CALENDAR: 'calendar' },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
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

const lastReq = () => {
  const ids = [...mockState.scheduled.keys()];
  return mockState.scheduled.get(ids[ids.length - 1])!;
};

beforeEach(() => {
  mockState.scheduled.clear();
  mockState.seq = 0;
  jest.clearAllMocks();
});

// ---------------------------------------------------------------------------
// 1. Invalid / garbage dates — the NaN past-guard bypass
// ---------------------------------------------------------------------------
describe('garbage reminder dates', () => {
  it('date "not-a-date" must NOT schedule anything (Invalid Date bypasses the past-guard)', async () => {
    const id = await scheduleReminderNotification(futureReminder({ date: 'not-a-date' }));
    // Desired: null, nothing handed to the native module.
    // Actual: fireAt.getTime() is NaN, `NaN <= Date.now()` is false, so an
    // Invalid Date is passed as a DATE trigger to expo-notifications.
    expect(id).toBeNull();
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  it('event date "!!garbage!!" must NOT schedule anything', async () => {
    const id = await scheduleEventReminder(futureEvent({ date: '!!garbage!!' }), 10);
    expect(id).toBeNull();
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  it('if an invalid date somehow schedules, the trigger date must at least be valid', async () => {
    await scheduleReminderNotification(futureReminder({ date: 'not-a-date' }));
    if (mockState.scheduled.size > 0) {
      const req = lastReq();
      expect(Number.isFinite((req.trigger.date as Date).getTime())).toBe(true);
    }
  });

  it('weekly recurrence on a garbage base date must not produce weekday:NaN', async () => {
    const id = await scheduleReminderNotification(
      futureReminder({ date: 'zzzz-99-xx', recurrence: { type: 'weekly' } }),
    );
    // Actual: Invalid Date .getDay() is NaN → repeating CALENDAR trigger with
    // weekday NaN is registered with iOS forever.
    if (id !== null) {
      const req = lastReq();
      expect(req.trigger.weekday).toBeGreaterThanOrEqual(1);
      expect(req.trigger.weekday).toBeLessThanOrEqual(7);
    }
  });

  it('empty-string date with weekly recurrence must not silently repeat off Jan 1 of this year', async () => {
    const id = await scheduleReminderNotification(
      futureReminder({ date: '', recurrence: { type: 'weekly' } }),
    );
    // parseLocalDate('') → Jan 1 of the CURRENT year; a repeating weekly
    // notification is scheduled on whatever weekday Jan 1 happens to be.
    expect(id).toBeNull();
  });

  it('monthly recurrence on garbage base must not produce day:NaN', async () => {
    const id = await scheduleReminderNotification(
      futureReminder({ date: 'undefined', recurrence: { type: 'monthly' } }),
    );
    if (id !== null) {
      const req = lastReq();
      expect(Number.isFinite(req.trigger.day)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. startTime "99:99" and friends
// ---------------------------------------------------------------------------
describe('hostile startTime strings', () => {
  it('one-shot with startTime "99:99" must not silently fire ~4 days late', async () => {
    const id = await scheduleReminderNotification(futureReminder({ startTime: '99:99' }));
    // setHours(99, 99) rolls the date forward to June 19, 04:39 — the reminder
    // silently fires four days after the date the user stored.
    if (id !== null) {
      const d = lastReq().trigger.date as Date;
      expect(d.getDate()).toBe(15);
      expect(d.getMonth()).toBe(5);
    } else {
      expect(id).toBeNull(); // rejecting outright is also acceptable
    }
  });

  it('daily recurrence with startTime "99:99" must not register hour:99 with iOS', async () => {
    const id = await scheduleReminderNotification(
      futureReminder({ startTime: '99:99', recurrence: { type: 'daily' } }),
    );
    if (id !== null) {
      const t = lastReq().trigger;
      expect(t.hour).toBeGreaterThanOrEqual(0);
      expect(t.hour).toBeLessThanOrEqual(23);
      expect(t.minute).toBeGreaterThanOrEqual(0);
      expect(t.minute).toBeLessThanOrEqual(59);
    }
  });

  it('negative startTime "-5:30" must not roll into the previous day', async () => {
    const id = await scheduleReminderNotification(futureReminder({ startTime: '-5:30' }));
    if (id !== null) {
      const d = lastReq().trigger.date as Date;
      expect(d.getDate()).toBe(15); // actual: setHours(-5) → June 14, 19:30
    }
  });

  it('pure-garbage startTime "banana" falls back to 09:00 (sanity: should pass)', async () => {
    const id = await scheduleReminderNotification(futureReminder({ startTime: 'banana' }));
    expect(id).not.toBeNull();
    const d = lastReq().trigger.date as Date;
    expect(d.getHours()).toBe(9);
    expect(d.getMinutes()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 3. Event startTime numeric abuse
// ---------------------------------------------------------------------------
describe('event startTime NaN / Infinity / fractional edge', () => {
  it('startTime NaN must not schedule an Invalid Date trigger with body "Starts at NaN:NaN"', async () => {
    const id = await scheduleEventReminder(futureEvent({ startTime: NaN }), 10);
    expect(id).toBeNull();
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  it('startTime Infinity must not schedule', async () => {
    const id = await scheduleEventReminder(futureEvent({ startTime: Infinity }), 10);
    expect(id).toBeNull();
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  it('startTime 9.999 must not announce the impossible time "09:60"', async () => {
    const id = await scheduleEventReminder(futureEvent({ startTime: 9.999 }), 10);
    expect(id).not.toBeNull();
    const body = lastReq().content.body as string;
    // minute = Math.round(0.999 * 60) = 60 → body says "Starts at 09:60"
    // while the trigger itself rolled to 10:00.
    expect(body).not.toContain(':60');
  });

  it('startTime 25 (out of 0-23) must not silently fire the next day', async () => {
    const id = await scheduleEventReminder(futureEvent({ startTime: 25 }), 10);
    if (id !== null) {
      const d = lastReq().trigger.date as Date;
      expect(d.getDate()).toBe(15); // actual: rolls to June 16, 00:50
    }
  });
});

// ---------------------------------------------------------------------------
// 4. leadMinutes abuse
// ---------------------------------------------------------------------------
describe('leadMinutes abuse', () => {
  it('leadMinutes NaN must not schedule an Invalid Date trigger', async () => {
    const id = await scheduleEventReminder(futureEvent(), NaN);
    expect(id).toBeNull();
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  it('negative leadMinutes must not fire AFTER the event starts', async () => {
    const id = await scheduleEventReminder(futureEvent(), -120);
    if (id !== null) {
      const d = lastReq().trigger.date as Date;
      const eventStart = new Date(2099, 5, 15, 9, 0, 0, 0);
      expect(d.getTime()).toBeLessThanOrEqual(eventStart.getTime());
    }
  });

  it('leadMinutes Infinity must not schedule (new Date(-Infinity) is Invalid Date → guard bypass)', async () => {
    const id = await scheduleEventReminder(futureEvent(), Infinity);
    expect(id).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 5. Persisted tone outside the union
// ---------------------------------------------------------------------------
describe('tone values outside the ReminderTone union (old persisted data)', () => {
  it('unknown tone "foo" degrades to the system sound, not a missing-file crash', async () => {
    const id = await scheduleReminderNotification(futureReminder({ tone: 'foo' as never }));
    expect(id).not.toBeNull();
    expect(lastReq().content.sound).toBe(true);
  });

  it('tone with hostile unicode degrades to system sound', async () => {
    const id = await scheduleReminderNotification(
      futureReminder({ tone: 'chime‮.caf' as never }),
    );
    expect(id).not.toBeNull();
    expect(lastReq().content.sound).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 6. Boundary dates
// ---------------------------------------------------------------------------
describe('boundary dates', () => {
  it('Feb 30 (persisted garbage) must not silently roll to March 2', async () => {
    const id = await scheduleReminderNotification(futureReminder({ date: '2099-02-30' }));
    if (id !== null) {
      const d = lastReq().trigger.date as Date;
      expect(d.getMonth()).toBe(1); // actual: new Date(2099,1,30) → March 2
    } else {
      expect(id).toBeNull();
    }
  });

  it('year 0000 must not be reinterpreted as the current year', async () => {
    // parseLocalDate: `y || new Date().getFullYear()` — 0 is falsy, so the
    // literal year 0 becomes THIS year. Weekly recurrence then derives its
    // repeat weekday from a date the user never entered.
    const id = await scheduleReminderNotification(
      futureReminder({ date: '0000-06-15', recurrence: { type: 'weekly' } }),
    );
    if (id !== null) {
      // weekday must derive from literal year 0, not from the current year
      const expected = new Date(2000, 5, 15);
      expected.setFullYear(0);
      expect(lastReq().trigger.weekday).toBe(expected.getDay() + 1);
    }
  });

  it('year 9999 one-shot schedules normally — sanity', async () => {
    const id = await scheduleReminderNotification(futureReminder({ date: '9999-12-31' }));
    expect(id).not.toBeNull();
    expect((lastReq().trigger.date as Date).getFullYear()).toBe(9999);
  });
});

// ---------------------------------------------------------------------------
// 7. Hostile unicode & giant strings in content (should pass through safely)
// ---------------------------------------------------------------------------
describe('hostile content strings', () => {
  it('RTL-override + ZWJ emoji + 100k-char title survives round trip', async () => {
    const title = '‮gnihtemos‬ \u{1F469}‍\u{1F469}‍\u{1F467}‍\u{1F467} ' + 'A'.repeat(100_000);
    const id = await scheduleReminderNotification(futureReminder({ title }));
    expect(id).not.toBeNull();
    expect(lastReq().content.title).toBe(title);
  });

  it('injection-looking description passes through untouched', async () => {
    const description = `"; DROP TABLE reminders; -- <script>alert(1)</script> \${process.env}`;
    const id = await scheduleReminderNotification(futureReminder({ description }));
    expect(id).not.toBeNull();
    expect(lastReq().content.body).toBe(description);
  });
});

// ---------------------------------------------------------------------------
// 8. cancel with weird ids
// ---------------------------------------------------------------------------
describe('cancelNotification hostile ids', () => {
  it('empty string is a no-op', async () => {
    await expect(cancelNotification('')).resolves.toBeUndefined();
    expect(Notifications.cancelScheduledNotificationAsync).not.toHaveBeenCalled();
  });

  it('100k-char id and unicode id are swallowed', async () => {
    await expect(cancelNotification('x'.repeat(100_000))).resolves.toBeUndefined();
    await expect(cancelNotification(' ‮☠️')).resolves.toBeUndefined();
  });

  it('non-string id (persisted corruption) is swallowed', async () => {
    await expect(cancelNotification(12345 as never)).resolves.toBeUndefined();
    await expect(cancelNotification({} as never)).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 9. Null-shaped persisted data & volume
// ---------------------------------------------------------------------------
describe('null-shaped persisted data and volume', () => {
  it('reminder with undefined date resolves null instead of throwing', async () => {
    const id = await scheduleReminderNotification(futureReminder({ date: undefined as never }));
    expect(id).toBeNull();
  });

  it('event with undefined date resolves null instead of throwing', async () => {
    const id = await scheduleEventReminder(futureEvent({ date: undefined as never }), 10);
    expect(id).toBeNull();
  });

  it('1000 concurrent schedules all resolve with unique ids', async () => {
    const ids = await Promise.all(
      Array.from({ length: 1000 }, (_, i) =>
        scheduleReminderNotification(futureReminder({ id: `r${i}` })),
      ),
    );
    expect(ids.every((i) => i !== null)).toBe(true);
    expect(new Set(ids).size).toBe(1000);
  });
});
