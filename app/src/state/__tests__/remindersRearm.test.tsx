/**
 * An interval series is fanned out 48 fires at a time (iOS keeps only the 64
 * soonest pending notifications), so it has to be topped up. NEXT_UP claimed
 * "rearmIntervalSeries tops it up on foreground" for three weeks while nothing
 * called it. This pins the wiring: once after hydration, and on every return to
 * the foreground — never on a background transition.
 */
const mockRearm = jest.fn(async (_reminders: unknown[]) => 0);
const mockCancelFor = jest.fn(async (_id: string) => 0);
const mockCancelOne = jest.fn(async (_id?: string) => undefined);
const mockSchedule = jest.fn(async (_r: unknown) => 'nid-new' as string | null);

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@/services/notifications', () => ({
  cancelNotification: (...a: unknown[]) => mockCancelOne(...(a as [string])),
  scheduleReminderNotification: (...a: unknown[]) => mockSchedule(...(a as [unknown])),
  cancelRemindersFor: (...a: unknown[]) => mockCancelFor(...(a as [string])),
  rearmIntervalSeries: (...a: unknown[]) => mockRearm(...(a as [unknown[]])),
}));

/* eslint-disable import/first -- babel-plugin-jest-hoist lifts jest.mock() above these */
import { useEffect } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import renderer, { act } from 'react-test-renderer';

import { __resetPersistentStore } from '@/services/persistentStore';
import { RemindersProvider, useReminders } from '@/state/RemindersContext';
/* eslint-enable import/first */

let api: ReturnType<typeof useReminders>;
function Probe() {
  const r = useReminders();
  useEffect(() => {
    api = r;
  });
  return null;
}

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe('RemindersProvider re-arms interval series', () => {
  let handler: ((state: AppStateStatus) => void) | null = null;
  const remove = jest.fn();

  beforeEach(() => {
    __resetPersistentStore();
    mockRearm.mockClear();
    mockCancelFor.mockClear();
    mockCancelOne.mockClear();
    mockSchedule.mockClear();
    mockSchedule.mockImplementation(async () => 'nid-new');
    handler = null;
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, fn: (s: AppStateStatus) => void) => {
      handler = fn;
      return { remove };
    }) as typeof AppState.addEventListener);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('runs once after hydration and again on every foreground, not on background', async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(
        <RemindersProvider>
          <Probe />
        </RemindersProvider>,
      );
    });
    await flush();

    expect(mockRearm).toHaveBeenCalledTimes(1);
    expect(handler).not.toBeNull();

    await act(async () => {
      api.addReminder({
        title: 'Alarm',
        date: '2099-01-01',
        startTime: '10:00',
        recurrence: { type: 'custom', customInterval: 5, customUnit: 'minutes', until: '2099-01-01T11:00:00.000Z' },
      });
    });

    await act(async () => {
      handler!('background');
    });
    expect(mockRearm).toHaveBeenCalledTimes(1);

    await act(async () => {
      handler!('active');
    });
    await flush();
    expect(mockRearm).toHaveBeenCalledTimes(2);
    // The listener sees the CURRENT list, not the one from mount.
    const seen = mockRearm.mock.calls[1]![0] as { title: string }[];
    expect(seen.map((r) => r.title)).toEqual(['Alarm']);

    await act(async () => {
      tree.unmount();
    });
    expect(remove).toHaveBeenCalled();
  });

  describe('completing a reminder', () => {
    const start = async () => {
      await act(async () => {
        renderer.create(
          <RemindersProvider>
            <Probe />
          </RemindersProvider>,
        );
      });
      await flush();
      let created!: { id: string };
      await act(async () => {
        created = api.addReminder({ title: 'Rent', date: '2099-01-01', startTime: '10:00', recurrence: { type: 'bi-weekly' }, notificationId: 'nid-old' });
      });
      return created;
    };

    it('done cancels the stored id and sweeps every fire', async () => {
      const { id } = await start();
      await act(async () => {
        api.toggleComplete(id);
      });
      await flush();
      expect(mockCancelOne).toHaveBeenCalledWith('nid-old');
      expect(mockCancelFor).toHaveBeenCalledWith(id);
      expect(mockSchedule).not.toHaveBeenCalled();
    });

    it('undone gets its alarm back and stores the new id', async () => {
      const { id } = await start();
      await act(async () => {
        api.toggleComplete(id);
      });
      await flush();
      await act(async () => {
        api.toggleComplete(id);
      });
      await flush();
      expect(mockSchedule).toHaveBeenCalledTimes(1);
      expect(mockSchedule.mock.calls[0]![0]).toMatchObject({ id, completed: false });
      expect(api.reminders.find((r) => r.id === id)?.notificationId).toBe('nid-new');
    });

    it('a second tap while the alarm comes back sweeps it again', async () => {
      const { id } = await start();
      await act(async () => {
        api.toggleComplete(id);
      });
      await flush();
      await act(async () => {
        api.toggleComplete(id);
        await new Promise((r) => setTimeout(r, 0));
        api.toggleComplete(id);
      });
      await flush();
      expect(api.reminders.find((r) => r.id === id)?.completed).toBe(true);
      expect(mockCancelFor.mock.calls.length).toBeGreaterThanOrEqual(3);
    });
  });

  it('deleting a reminder sweeps every fire tagged with its id', async () => {
    await act(async () => {
      renderer.create(
        <RemindersProvider>
          <Probe />
        </RemindersProvider>,
      );
    });
    await flush();

    let created!: { id: string };
    await act(async () => {
      created = api.addReminder({ title: 'Pings', date: '2099-01-01', startTime: '10:00', recurrence: { type: 'once' } });
    });
    await act(async () => {
      api.deleteReminder(created.id);
    });
    expect(mockCancelFor).toHaveBeenCalledWith(created.id);
  });
});
