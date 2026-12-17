/**
 * Which captures keep their recording.
 *
 * The policy: audio is kept for a journal note and nothing else. The journal is
 * the only screen with a player, so a WAV copied for an event would be storage
 * the user can neither reach nor delete — and the container would grow with it.
 * The floor still holds either way: a recording that cannot be copied must not
 * cost the transcript.
 */
const mockSaveVoiceMemo = jest.fn(async () => ({ file: 'kept.wav', ms: 4000 }));

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@/services/voiceMemos', () => ({
  ...jest.requireActual('@/services/voiceMemos'),
  saveVoiceMemo: (...a: unknown[]) => mockSaveVoiceMemo(...(a as [])),
}));
jest.mock('@/services/notifications', () => ({
  scheduleEventReminder: jest.fn(async () => 'nid-event'),
  scheduleReminderNotification: jest.fn(async () => 'nid-reminder'),
  cancelNotification: jest.fn(async () => undefined),
  cancelRemindersFor: jest.fn(async () => 0),
  rearmIntervalSeries: jest.fn(async () => 0),
}));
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

import { __resetPersistentStore } from '@/services/persistentStore';
import { CalendarProvider } from '@/state/CalendarContext';
import { LanguageProvider } from '@/state/LanguageContext';
import { OutreachProvider } from '@/state/OutreachContext';
import { RambleProvider, useRamble } from '@/state/RambleContext';
import { RemindersProvider, useReminders } from '@/state/RemindersContext';
import { SessionsProvider } from '@/state/SessionsContext';
import { useCaptureSaver } from '../useCapture';

type Savers = ReturnType<typeof useCaptureSaver>;
let savers: Savers;
let ramble: ReturnType<typeof useRamble>;
let remindersApi: ReturnType<typeof useReminders>;

// Captured in an effect, not during render: assigning to an outer variable
// mid-render is a side effect react-hooks/globals rejects.
function Probe() {
  const s = useCaptureSaver();
  const r = useRamble();
  const rem = useReminders();
  useEffect(() => {
    savers = s;
    ramble = r;
    remindersApi = rem;
  });
  return null;
}

/**
 * Mirrors the nesting in `src/app/_layout.tsx`. Outreach sits inside Reminders
 * because it creates follow-up Reminders, and Language wraps everything because
 * the contact capture titles its calendar block through i18n.
 */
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

async function mount() {
  await act(async () => {
    renderer.create(
      <Tree>
        <Probe />
      </Tree>,
    );
  });
}

beforeEach(async () => {
  jest.clearAllMocks();
  // The AsyncStorage mock is module-level: without this the journal from the
  // previous case hydrates into the next one and every index shifts.
  __resetPersistentStore();
  await AsyncStorage.clear();
  mockSaveVoiceMemo.mockImplementation(async () => ({ file: 'kept.wav', ms: 4000 }));
  await mount();
});

it('keeps the recording when the capture became a journal note', async () => {
  await act(async () => {
    await savers.saveCapture(
      { kind: 'note', content: 'thinking out loud about the thesis' },
      { uri: 'file:///cache/rec.wav', ms: 4000 },
    );
  });

  expect(mockSaveVoiceMemo).toHaveBeenCalledWith('file:///cache/rec.wav', { ms: 4000 });
  expect(ramble.journal[0].audio).toEqual({ file: 'kept.wav', ms: 4000 });
});

it('does NOT copy a recording for a capture that became an event', async () => {
  await act(async () => {
    await savers.saveCapture(
      { kind: 'event', title: 'dentist', date: '2026-09-02', startTime: 9, duration: 1 },
      { uri: 'file:///cache/rec.wav', ms: 4000 },
    );
  });

  expect(mockSaveVoiceMemo).not.toHaveBeenCalled();
});

it('does NOT copy a recording for a capture that became a reminder', async () => {
  await act(async () => {
    await savers.saveCapture(
      { kind: 'reminder', title: 'take the bins out', date: '2026-09-02', time: '19:00' },
      { uri: 'file:///cache/rec.wav', ms: 4000 },
    );
  });

  expect(mockSaveVoiceMemo).not.toHaveBeenCalled();
});

it('attaches the recording to the capture floor', async () => {
  let saved: Awaited<ReturnType<Savers['saveAsNote']>>;
  await act(async () => {
    saved = await savers.saveAsNote('whatever I said', { uri: 'file:///cache/rec.wav', ms: 1200 });
  });

  expect(saved!.audio).toEqual({ file: 'kept.wav', ms: 4000 });
  expect(ramble.journal[0].content).toBe('whatever I said');
});

it('carries an interval series through to the reminder store (voice path)', async () => {
  await act(async () => {
    await savers.saveCapture({
      kind: 'reminder',
      title: 'Alarm',
      date: '2026-09-21',
      time: '10:00',
      recurrence: 'custom',
      customInterval: 5,
      customUnit: 'minutes',
      until: '2026-09-21T18:00:00.000Z',
      tone: 'alarm',
    });
  });

  expect(remindersApi.reminders[0]).toMatchObject({
    title: 'Alarm',
    tone: 'alarm',
    recurrence: { type: 'custom', customInterval: 5, customUnit: 'minutes', until: '2026-09-21T18:00:00.000Z' },
  });
});

it('a weekday set survives the voice path too', async () => {
  await act(async () => {
    await savers.saveCapture({
      kind: 'reminder',
      title: 'Alarm',
      date: '2026-09-22',
      time: '07:00',
      recurrence: 'weekly',
      weekdays: [1, 2, 3, 4, 5],
      tone: 'alarm',
    });
  });

  expect(remindersApi.reminders[0].recurrence).toEqual({ type: 'weekly', weekdays: [1, 2, 3, 4, 5] });
});

it('still saves the words when the recording cannot be copied', async () => {
  mockSaveVoiceMemo.mockImplementation(async () => null as never);

  let saved: Awaited<ReturnType<Savers['saveAsNote']>>;
  await act(async () => {
    saved = await savers.saveAsNote('the words survive', { uri: 'file:///cache/rec.wav' });
  });

  expect(saved!.audio).toBeUndefined();
  expect(ramble.journal[0].content).toBe('the words survive');
  expect(ramble.journal[0].audio).toBeUndefined();
});

it('leaves audio alone entirely when the caller passes none', async () => {
  await act(async () => {
    await savers.saveAsNote('typed, or a capture with no recording');
  });
  expect(mockSaveVoiceMemo).not.toHaveBeenCalled();
  expect(ramble.journal[0].audio).toBeUndefined();
});
