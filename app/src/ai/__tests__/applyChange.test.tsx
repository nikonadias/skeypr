/**
 * Carrying out a change the person confirmed, and taking it back.
 *
 * Creation was the only verb the registry had; a connected assistant also
 * suggests moves, deletions and completions. What is pinned here: the record
 * really changes, the alarm is re-armed at the new time (never left ringing at
 * the old one), undo restores what was there, and a suggestion about something
 * that is already gone says so instead of throwing.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@/services/notifications', () => ({
  scheduleEventReminder: jest.fn(async () => 'nid-event-2'),
  scheduleReminderNotification: jest.fn(async () => 'nid-reminder-2'),
  cancelNotification: jest.fn(async () => undefined),
  cancelRemindersFor: jest.fn(async () => 0),
  rearmIntervalSeries: jest.fn(async () => 0),
}));
// The Ramble provider prunes orphaned voice memos on mount, which reads the
// filesystem; without this the whole tree fails to mount.
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///doc/',
  cacheDirectory: 'file:///cache/',
  getInfoAsync: jest.fn(async () => ({ exists: false })),
  makeDirectoryAsync: jest.fn(async () => undefined),
  copyAsync: jest.fn(async () => undefined),
  deleteAsync: jest.fn(async () => undefined),
  readDirectoryAsync: jest.fn(async () => []),
}));

/* eslint-disable import/first -- babel-plugin-jest-hoist lifts jest.mock() above these */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, type ReactNode } from 'react';
import renderer, { act } from 'react-test-renderer';

import {
  cancelNotification,
  cancelRemindersFor,
  scheduleEventReminder,
  scheduleReminderNotification,
} from '@/services/notifications';
import { __resetPersistentStore } from '@/services/persistentStore';
import { CalendarProvider, useCalendar } from '@/state/CalendarContext';
import { LanguageProvider } from '@/state/LanguageContext';
import { OutreachProvider } from '@/state/OutreachContext';
import { RambleProvider } from '@/state/RambleContext';
import { RemindersProvider, useReminders } from '@/state/RemindersContext';
import { SessionsProvider } from '@/state/SessionsContext';
import { useCaptureSaver } from '../useCapture';

type Savers = ReturnType<typeof useCaptureSaver>;
let savers: Savers;
let calendar: ReturnType<typeof useCalendar>;
let reminders: ReturnType<typeof useReminders>;

function Probe() {
  const s = useCaptureSaver();
  const c = useCalendar();
  const r = useReminders();
  useEffect(() => {
    savers = s;
    calendar = c;
    reminders = r;
  });
  return null;
}

function Tree({ children }: { children: ReactNode }) {
  return (
    <LanguageProvider>
      <CalendarProvider>
        <RemindersProvider>
          <OutreachProvider>
            <SessionsProvider>
              <RambleProvider>{children}</RambleProvider>
            </SessionsProvider>
          </OutreachProvider>
        </RemindersProvider>
      </CalendarProvider>
    </LanguageProvider>
  );
}

beforeEach(async () => {
  jest.clearAllMocks();
  __resetPersistentStore();
  await AsyncStorage.clear();
  await act(async () => {
    renderer.create(
      <Tree>
        <Probe />
      </Tree>,
    );
  });
});

/** An event at 09:00 on the 24th, with an alarm already scheduled. */
async function seedEvent() {
  let id = '';
  await act(async () => {
    const created = calendar.addEvent({
      title: 'Stats lecture',
      date: '2026-09-24',
      startTime: 9,
      duration: 1.5,
      color: '#004000',
      notificationId: 'nid-event-1',
    });
    id = created.id;
  });
  return id;
}

async function seedReminder(over: Record<string, unknown> = {}) {
  let id = '';
  await act(async () => {
    const created = reminders.addReminder({
      title: 'Call mom',
      date: '2026-09-24',
      startTime: '18:00',
      notificationId: 'nid-reminder-1',
      ...over,
    });
    id = created.id;
  });
  return id;
}

describe('moving', () => {
  it('re-times an event and re-arms its alarm at the new time', async () => {
    const id = await seedEvent();
    let outcome!: Awaited<ReturnType<Savers['applyChange']>>;
    await act(async () => {
      outcome = await savers.applyChange({ kind: 'move', store: 'events', id, to: { time: '10:30', date: '2026-09-25' } });
    });

    expect(outcome.ok).toBe(true);
    const moved = calendar.events.find((e) => e.id === id)!;
    expect(moved.startTime).toBe(10.5);
    expect(moved.date).toBe('2026-09-25');
    expect(moved.duration).toBe(1.5); // untouched
    // The old alarm is cancelled BEFORE a new one is scheduled, or the phone
    // rings twice.
    expect(cancelNotification).toHaveBeenCalledWith('nid-event-1');
    expect(scheduleEventReminder).toHaveBeenCalled();
    expect(moved.notificationId).toBe('nid-event-2');
  });

  it('re-times a reminder and clears the whole series first', async () => {
    const id = await seedReminder({ recurrence: { type: 'custom', customInterval: 30, customUnit: 'minutes', until: '2026-09-24T23:59:00' } });
    await act(async () => {
      await savers.applyChange({ kind: 'move', store: 'reminders', id, to: { time: '19:15' } });
    });
    const moved = reminders.reminders.find((r) => r.id === id)!;
    expect(moved.startTime).toBe('19:15');
    // A series has many pending fires, all tagged with the reminder id.
    expect(cancelRemindersFor).toHaveBeenCalledWith(id);
    expect(scheduleReminderNotification).toHaveBeenCalled();
    expect(moved.notificationId).toBe('nid-reminder-2');
  });

  it('undo puts the event back where it was', async () => {
    const id = await seedEvent();
    let outcome!: Awaited<ReturnType<Savers['applyChange']>>;
    await act(async () => {
      outcome = await savers.applyChange({ kind: 'move', store: 'events', id, to: { time: '14:00' } });
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const { applied } = outcome;
    await act(async () => {
      await savers.undoChange(applied);
    });
    const back = calendar.events.find((e) => e.id === id)!;
    expect(back.startTime).toBe(9);
    expect(back.date).toBe('2026-09-24');
  });
});

describe('deleting and completing', () => {
  it('removes an event, and undo brings it back with its alarm', async () => {
    const id = await seedEvent();
    let outcome!: Awaited<ReturnType<Savers['applyChange']>>;
    await act(async () => {
      outcome = await savers.applyChange({ kind: 'delete', store: 'events', id });
    });
    expect(calendar.events.find((e) => e.id === id)).toBeUndefined();

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const { applied } = outcome;
    await act(async () => {
      await savers.undoChange(applied);
    });
    const restored = calendar.events.find((e) => e.title === 'Stats lecture')!;
    expect(restored).toBeTruthy();
    expect(restored.startTime).toBe(9);
    expect(scheduleEventReminder).toHaveBeenCalled();
  });

  it('marks a reminder done, and only when it is not already', async () => {
    const id = await seedReminder();
    await act(async () => {
      await savers.applyChange({ kind: 'complete', store: 'reminders', id, done: true });
    });
    expect(reminders.reminders.find((r) => r.id === id)!.completed).toBe(true);

    // Asking again is a no-op, not a toggle back.
    await act(async () => {
      await savers.applyChange({ kind: 'complete', store: 'reminders', id, done: true });
    });
    expect(reminders.reminders.find((r) => r.id === id)!.completed).toBe(true);
  });

  it('undo un-marks a completion', async () => {
    const id = await seedReminder();
    let outcome!: Awaited<ReturnType<Savers['applyChange']>>;
    await act(async () => {
      outcome = await savers.applyChange({ kind: 'complete', store: 'reminders', id, done: true });
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const { applied } = outcome;
    await act(async () => {
      await savers.undoChange(applied);
    });
    expect(reminders.reminders.find((r) => r.id === id)!.completed).toBe(false);
  });
});

describe('when the thing is gone', () => {
  it('says so instead of throwing', async () => {
    let outcome!: Awaited<ReturnType<Savers['applyChange']>>;
    await act(async () => {
      outcome = await savers.applyChange({ kind: 'move', store: 'events', id: 'never-existed', to: { time: '10:00' } });
    });
    expect(outcome).toEqual({ ok: false, reason: 'missing' });
    expect(scheduleEventReminder).not.toHaveBeenCalled();
  });

  it('refuses to complete an event, which has no done state', async () => {
    const id = await seedEvent();
    let outcome!: Awaited<ReturnType<Savers['applyChange']>>;
    await act(async () => {
      outcome = await savers.applyChange({ kind: 'complete', store: 'events', id, done: true });
    });
    expect(outcome).toEqual({ ok: false, reason: 'unsupported' });
  });
});
