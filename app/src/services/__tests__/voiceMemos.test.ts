/**
 * Voice memos — the storage layer behind "I can't even listen to it".
 *
 * The recording used to be transcribed and dropped. These cases pin the three
 * properties that make keeping it safe: names never escape the memo directory,
 * a failed copy costs the audio but never the transcript, and pruning only ever
 * removes files no journal entry points at.
 */

const mockFs: Record<string, number> = {};
const mockDirs = new Set<string>();
let mockFailCopy = false;

jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///doc/',
  cacheDirectory: 'file:///cache/',
  getInfoAsync: jest.fn(async (uri: string) => {
    if (mockDirs.has(uri)) return { exists: true, isDirectory: true };
    return uri in mockFs ? { exists: true, size: mockFs[uri] } : { exists: false };
  }),
  makeDirectoryAsync: jest.fn(async (uri: string) => {
    mockDirs.add(uri);
  }),
  copyAsync: jest.fn(async ({ from, to }: { from: string; to: string }) => {
    if (mockFailCopy) throw new Error('disk full');
    mockFs[to] = mockFs[from] ?? 64_044;
  }),
  deleteAsync: jest.fn(async (uri: string) => {
    delete mockFs[uri];
  }),
  readDirectoryAsync: jest.fn(async (dir: string) =>
    Object.keys(mockFs)
      .filter((k) => k.startsWith(dir))
      .map((k) => k.slice(dir.length)),
  ),
}));

/* eslint-disable import/first -- the mock above reads as the setup it is;
   babel-plugin-jest-hoist lifts jest.mock() above these imports at runtime. */
import {
  VOICE_MEMO_DIR,
  deleteVoiceMemo,
  estimateWavDurationMs,
  formatMemoDuration,
  isSafeMemoFileName,
  memoExtension,
  pruneVoiceMemos,
  saveVoiceMemo,
  voiceMemoExists,
  voiceMemoUri,
} from '../voiceMemos';

beforeEach(() => {
  for (const k of Object.keys(mockFs)) delete mockFs[k];
  mockDirs.clear();
  mockFailCopy = false;
});

describe('file names never escape the memo directory', () => {
  it('accepts the names this module writes', () => {
    expect(isSafeMemoFileName('1756512000000_123456.wav')).toBe(true);
    expect(isSafeMemoFileName('a-b_c.m4a')).toBe(true);
  });

  it('rejects traversal, separators and empties', () => {
    for (const bad of ['../secret.wav', 'a/b.wav', 'a\\b.wav', '', '..', 'x/../y.wav']) {
      expect(isSafeMemoFileName(bad)).toBe(false);
    }
  });

  it('resolves an unsafe stored name to null rather than a path', () => {
    expect(voiceMemoUri({ file: '../../Documents/journal.json' })).toBeNull();
    expect(voiceMemoUri({ file: 'ok.wav' })).toBe(`${VOICE_MEMO_DIR}ok.wav`);
    expect(voiceMemoUri(null)).toBeNull();
  });

  it('is a bare name, never an absolute path — the container UUID changes on update', async () => {
    const memo = await saveVoiceMemo('file:///cache/rec.wav');
    expect(memo!.file).not.toContain('/');
    expect(memo!.file).not.toContain('file://');
  });
});

describe('extensions and duration labels', () => {
  it('defaults to .wav and reads real extensions', () => {
    expect(memoExtension('file:///tmp/rec')).toBe('.wav');
    expect(memoExtension('file:///tmp/rec.M4A')).toBe('.m4a');
    expect(memoExtension('file:///tmp/rec.wav?x=1')).toBe('.wav');
  });

  it('derives a duration from the size of a 16 kHz mono 16-bit WAV', () => {
    // 44-byte header + one second of samples.
    expect(estimateWavDurationMs(44 + 32000, 'a.wav')).toBe(1000);
    expect(estimateWavDurationMs(44 + 16000, 'a.wav')).toBe(500);
  });

  it('refuses to guess for a header-only file or a non-WAV', () => {
    expect(estimateWavDurationMs(44, 'a.wav')).toBeUndefined();
    expect(estimateWavDurationMs(0, 'a.wav')).toBeUndefined();
    expect(estimateWavDurationMs(1_000_000, 'a.m4a')).toBeUndefined();
  });

  it('formats mm:ss', () => {
    expect(formatMemoDuration(0)).toBe('0:00');
    expect(formatMemoDuration(undefined)).toBe('0:00');
    expect(formatMemoDuration(7_000)).toBe('0:07');
    expect(formatMemoDuration(72_000)).toBe('1:12');
    expect(formatMemoDuration(600_000)).toBe('10:00');
    expect(formatMemoDuration(NaN)).toBe('0:00');
  });
});

describe('saving a recording', () => {
  it('creates the directory and copies the file out of the temp path', async () => {
    mockFs['file:///cache/rec.wav'] = 44 + 32000 * 3;
    const memo = await saveVoiceMemo('file:///cache/rec.wav');

    expect(mockDirs.has(VOICE_MEMO_DIR)).toBe(true);
    expect(memo).not.toBeNull();
    expect(mockFs[`${VOICE_MEMO_DIR}${memo!.file}`]).toBe(44 + 32000 * 3);
    expect(memo!.bytes).toBe(44 + 32000 * 3);
  });

  it('prefers the recorder-reported length over the size estimate', async () => {
    mockFs['file:///cache/rec.wav'] = 44 + 32000 * 3;
    const memo = await saveVoiceMemo('file:///cache/rec.wav', { ms: 3210 });
    expect(memo!.ms).toBe(3210);
  });

  it('falls back to the size estimate when the recorder reported nothing', async () => {
    mockFs['file:///cache/rec.wav'] = 44 + 32000 * 2;
    const memo = await saveVoiceMemo('file:///cache/rec.wav', { ms: 0 });
    expect(memo!.ms).toBe(2000);
  });

  it('returns null instead of throwing when the copy fails — the words still save', async () => {
    mockFailCopy = true;
    await expect(saveVoiceMemo('file:///cache/rec.wav')).resolves.toBeNull();
  });

  it('returns null for a recorder that produced no file', async () => {
    await expect(saveVoiceMemo(null)).resolves.toBeNull();
    await expect(saveVoiceMemo(undefined)).resolves.toBeNull();
  });
});

describe('existence and deletion', () => {
  it('reports a memo whose file is gone as missing', async () => {
    mockFs['file:///cache/rec.wav'] = 1024;
    const memo = await saveVoiceMemo('file:///cache/rec.wav');
    await expect(voiceMemoExists(memo)).resolves.toBe(true);

    await deleteVoiceMemo(memo);
    await expect(voiceMemoExists(memo)).resolves.toBe(false);
  });

  it('will not delete through an unsafe stored name', async () => {
    mockFs['file:///doc/journal.json'] = 10;
    await deleteVoiceMemo({ file: '../journal.json' });
    expect(mockFs['file:///doc/journal.json']).toBe(10);
  });
});

describe('pruning orphans', () => {
  it('removes only files no entry points at', async () => {
    mockFs[`${VOICE_MEMO_DIR}keep.wav`] = 1;
    mockFs[`${VOICE_MEMO_DIR}orphan-a.wav`] = 1;
    mockFs[`${VOICE_MEMO_DIR}orphan-b.wav`] = 1;
    mockDirs.add(VOICE_MEMO_DIR);

    const removed = await pruneVoiceMemos(['keep.wav']);

    expect(removed.sort()).toEqual(['orphan-a.wav', 'orphan-b.wav']);
    expect(mockFs[`${VOICE_MEMO_DIR}keep.wav`]).toBe(1);
    expect(mockFs[`${VOICE_MEMO_DIR}orphan-a.wav`]).toBeUndefined();
  });

  it('is a no-op before the first recording, when the directory does not exist', async () => {
    await expect(pruneVoiceMemos([])).resolves.toEqual([]);
  });

  it('leaves anything it cannot name safely alone', async () => {
    mockFs[`${VOICE_MEMO_DIR}not a memo!.wav`] = 1;
    mockDirs.add(VOICE_MEMO_DIR);
    await expect(pruneVoiceMemos([])).resolves.toEqual([]);
    expect(mockFs[`${VOICE_MEMO_DIR}not a memo!.wav`]).toBe(1);
  });
});
