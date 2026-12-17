/**
 * The journal's audio field, end to end through the real provider.
 *
 * The bug this covers: a voice entry used to be text and nothing else, so there
 * was never a recording to play. These cases pin that the audio round-trips
 * through AsyncStorage, that old entries without it still load, and — the one
 * that actually protects data — that orphan pruning is skipped when the journal
 * failed to load, so a quarantined store does not lose its recordings too.
 */
const mockPrune = jest.fn(async () => [] as string[]);
const mockDelete = jest.fn(async (_memo: { file: string } | null | undefined) => undefined);

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@/services/voiceMemos', () => ({
  ...jest.requireActual('@/services/voiceMemos'),
  pruneVoiceMemos: (...args: unknown[]) => mockPrune(...(args as [])),
  deleteVoiceMemo: (memo: { file: string } | null | undefined) => mockDelete(memo),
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
import { useEffect } from 'react';
import renderer, { act } from 'react-test-renderer';

import { __resetPersistentStore, envelope } from '@/services/persistentStore';
import { RambleProvider, normalizeJournalAudio, useRamble } from '../RambleContext';

const JOURNAL_KEY = 'skeypr_journal';

type Api = ReturnType<typeof useRamble>;
let api: Api;

// The context is captured in an effect, not during render: assigning to an
// outer variable mid-render is a side effect react-hooks/globals rejects.
function Probe() {
  const ctx = useRamble();
  useEffect(() => {
    api = ctx;
  });
  return null;
}

/** Mount the provider and let its hydrate pass settle. */
async function mount() {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(
      <RambleProvider>
        <Probe />
      </RambleProvider>,
    );
  });
  return tree;
}

/** What actually landed in AsyncStorage under the journal key. */
async function storedJournal() {
  const raw = await AsyncStorage.getItem(JOURNAL_KEY);
  return raw ? JSON.parse(raw) : null;
}

beforeEach(async () => {
  jest.clearAllMocks();
  __resetPersistentStore();
  await AsyncStorage.clear();
});

describe('a voice entry keeps its recording', () => {
  it('stores the memo on the entry and persists it', async () => {
    await mount();

    await act(async () => {
      api.addNote('voice', 'call mom back', { file: 'a.wav', ms: 4200, bytes: 134_444 });
    });

    expect(api.journal).toHaveLength(1);
    expect(api.journal[0].audio).toEqual({ file: 'a.wav', ms: 4200, bytes: 134_444 });

    const stored = await storedJournal();
    expect(stored.v).toBe(2);
    expect(stored.data[0].audio.file).toBe('a.wav');
  });

  it('leaves the field off a typed note entirely', async () => {
    await mount();
    await act(async () => {
      api.addNote('note', 'typed, no mic involved');
    });
    expect(api.journal[0]).not.toHaveProperty('audio');
  });

  it('loads entries written before audio existed', async () => {
    // A v1 blob: the shape every entry had until 2026-08-30.
    await AsyncStorage.setItem(
      JOURNAL_KEY,
      envelope(1, [{ id: '1', at: '2026-08-01T10:00:00.000Z', kind: 'voice', content: 'old one' }]),
    );
    await mount();

    expect(api.journal).toHaveLength(1);
    expect(api.journal[0].content).toBe('old one');
    expect(api.journal[0].audio).toBeUndefined();
  });
});

describe('the v1 → v2 migration', () => {
  it('passes a well-formed audio field through', () => {
    const out = normalizeJournalAudio([{ id: '1', content: 'x', audio: { file: 'ok.wav', ms: 10 } }]);
    expect((out as { audio?: unknown }[])[0].audio).toEqual({ file: 'ok.wav', ms: 10 });
  });

  it('drops audio that is the wrong shape, and keeps the words', () => {
    const out = normalizeJournalAudio([
      { id: '1', content: 'keep me', audio: 'file:///somewhere.wav' },
      { id: '2', content: 'keep me too', audio: { ms: 10 } },
      { id: '3', content: 'and me', audio: { file: '../../escape.wav' } },
    ]) as { content: string; audio?: unknown }[];

    expect(out.map((e) => e.content)).toEqual(['keep me', 'keep me too', 'and me']);
    for (const entry of out) expect(entry).not.toHaveProperty('audio');
  });

  it('leaves a non-array alone for the shape guard to reject', () => {
    expect(normalizeJournalAudio('not an array')).toBe('not an array');
  });
});

describe('orphan pruning', () => {
  it('keeps the files the surviving entries point at', async () => {
    await AsyncStorage.setItem(
      JOURNAL_KEY,
      envelope(2, [
        { id: '1', at: '2026-08-30T10:00:00.000Z', kind: 'voice', content: 'a', audio: { file: 'a.wav' } },
        { id: '2', at: '2026-08-30T11:00:00.000Z', kind: 'note', content: 'b' },
      ]),
    );
    await mount();

    expect(mockPrune).toHaveBeenCalledTimes(1);
    expect(mockPrune).toHaveBeenCalledWith(['a.wav']);
  });

  it('does NOT prune when the journal could not be read', async () => {
    // An unreadable blob freezes the store: the entries are quarantined, not
    // gone. Pruning against the empty fallback would delete every recording.
    await AsyncStorage.setItem(JOURNAL_KEY, '{ this is not json');
    await mount();

    expect(api.journal).toEqual([]);
    expect(mockPrune).not.toHaveBeenCalled();
  });
});

describe('clearing the journal', () => {
  it('deletes the recordings with the entries', async () => {
    await mount();
    await act(async () => {
      api.addNote('voice', 'one', { file: 'a.wav' });
      api.addNote('voice', 'two', { file: 'b.wav' });
      api.addNote('note', 'three');
    });

    await act(async () => {
      api.clearJournal();
    });

    expect(api.journal).toEqual([]);
    expect(mockDelete).toHaveBeenCalledTimes(2);
    expect(mockDelete.mock.calls.map((c) => c[0]!.file).sort()).toEqual(['a.wav', 'b.wav']);
  });
});
