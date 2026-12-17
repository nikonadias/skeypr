import {
  cacheDirectory,
  copyAsync,
  deleteAsync,
  documentDirectory,
  getInfoAsync,
  makeDirectoryAsync,
  readDirectoryAsync,
} from 'expo-file-system/legacy';

/**
 * Voice memos — the audio behind a journal entry, kept on disk.
 *
 * WHY THIS EXISTS — the bug it removes:
 * Ramble recorded to a temp file, transcribed it, saved the TEXT, and dropped
 * the WAV on the floor. `JournalEntry` had no audio field and the app had no
 * player, so "whenever I push add, everything becomes a voice note and I can't
 * even listen to it" had no recording to listen to. It was never saved.
 *
 * The rules here:
 *  1. A memo is stored as a FILE NAME, never an absolute URI. iOS regenerates
 *     the app-container UUID on every install, so `file:///var/mobile/…/<uuid>/
 *     Documents/x.wav` written to AsyncStorage today is a dead path after the
 *     next app update. The directory is resolved at read time instead.
 *     (`HourAttachment.uri` still stores the absolute path and has this bug —
 *     it needs a migration of its own; see NEXT_UP.)
 *  2. Nothing here throws. Audio is the nice-to-have; the transcript is the
 *     capture. A failed copy costs the recording, never the words.
 *  3. Names are validated on the way back out. A corrupted store must not be
 *     able to point deleteVoiceMemo() at `../../../Documents`.
 */

export interface VoiceMemo {
  /** File name inside VOICE_MEMO_DIR. Not a path, and never absolute — see rule 1. */
  file: string;
  /** Recording length in milliseconds, when it could be determined. */
  ms?: number;
  /** File size in bytes. */
  bytes?: number;
}

export const VOICE_MEMO_DIR = `${documentDirectory ?? cacheDirectory ?? ''}voice-memos/`;

/** WHISPER_RECORDING is 16 kHz mono 16-bit LPCM — 32,000 bytes per second. */
const WAV_BYTES_PER_SECOND = 16000 * 1 * 2;
/** Canonical RIFF header written ahead of the samples. */
const WAV_HEADER_BYTES = 44;

/**
 * A safe on-disk name: no separators, no traversal, no control characters.
 * Everything this module writes matches; everything it reads is checked.
 */
export function isSafeMemoFileName(name: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(name) && !name.includes('..');
}

/** Extension (with dot, lowercased) from a URI, defaulting to `.wav`. */
export function memoExtension(sourceUri: string): string {
  const base = sourceUri.split(/[?#]/)[0] ?? '';
  const match = /\.([A-Za-z0-9]{1,8})$/.exec(base);
  return match ? `.${match[1]!.toLowerCase()}` : '.wav';
}

export function memoFileName(id: string, sourceUri: string): string {
  return `${id}${memoExtension(sourceUri)}`;
}

/**
 * Absolute URI for a stored memo, or null when the name fails validation.
 * Callers treat null exactly like a missing file: the entry keeps its text and
 * says the audio is gone, rather than rendering a button that cannot work.
 */
export function voiceMemoUri(memo: VoiceMemo | string | null | undefined): string | null {
  const file = typeof memo === 'string' ? memo : memo?.file;
  if (!file || !isSafeMemoFileName(file)) return null;
  return `${VOICE_MEMO_DIR}${file}`;
}

/**
 * Duration of a 16 kHz mono 16-bit WAV from its size. Used only when the
 * recorder could not report an elapsed time — a label of "0:00" on a real
 * recording reads as a broken file, which is the impression to avoid.
 */
export function estimateWavDurationMs(bytes?: number, fileName = '.wav'): number | undefined {
  if (!bytes || bytes <= WAV_HEADER_BYTES) return undefined;
  if (!/\.wav$/i.test(fileName)) return undefined;
  return Math.round(((bytes - WAV_HEADER_BYTES) / WAV_BYTES_PER_SECOND) * 1000);
}

/** "0:07", "1:12", "12:00" — the label under a journal entry. */
export function formatMemoDuration(ms?: number): string {
  if (!ms || ms < 0 || !Number.isFinite(ms)) return '0:00';
  const total = Math.round(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function memoId(): string {
  return `${Date.now()}_${Math.round(Math.random() * 1e6)}`;
}

/**
 * Copy a just-finished recording out of the recorder's temp file into the
 * app's documents directory, so it survives the next recording and the next
 * launch. Returns null — never throws — when anything goes wrong, because the
 * caller is mid-capture and must still save the transcript.
 *
 * Copy rather than move: a failed move loses the audio the transcript came
 * from, and the temp file is in the cache directory iOS reclaims on its own.
 */
export async function saveVoiceMemo(
  sourceUri: string | null | undefined,
  opts: { ms?: number } = {},
): Promise<VoiceMemo | null> {
  if (!sourceUri) return null;
  try {
    const info = await getInfoAsync(VOICE_MEMO_DIR);
    if (!info.exists) await makeDirectoryAsync(VOICE_MEMO_DIR, { intermediates: true });

    const file = memoFileName(memoId(), sourceUri);
    const target = `${VOICE_MEMO_DIR}${file}`;
    await copyAsync({ from: sourceUri, to: target });

    const saved = await getInfoAsync(target).catch(() => null);
    if (!saved?.exists) return null;
    const bytes = saved.size ?? undefined;
    // A recorder-reported elapsed time beats a size estimate; 0 means it had none.
    const ms = opts.ms && opts.ms > 0 ? Math.round(opts.ms) : estimateWavDurationMs(bytes, file);
    return { file, ...(ms ? { ms } : {}), ...(bytes ? { bytes } : {}) };
  } catch {
    return null;
  }
}

/** True when the audio is still on this device. */
export async function voiceMemoExists(memo: VoiceMemo | null | undefined): Promise<boolean> {
  const uri = voiceMemoUri(memo);
  if (!uri) return false;
  try {
    const info = await getInfoAsync(uri);
    return info.exists === true;
  } catch {
    return false;
  }
}

/** Idempotent, never throws. */
export async function deleteVoiceMemo(memo: VoiceMemo | null | undefined): Promise<void> {
  const uri = voiceMemoUri(memo);
  if (!uri) return;
  try {
    await deleteAsync(uri, { idempotent: true });
  } catch {
    // nothing to do — a memo we cannot delete is a wasted file, not a failure
  }
}

/**
 * Delete every file in the directory that no journal entry points at.
 *
 * Orphans accumulate from undone captures, transcription failures, and crashes
 * between the copy and the store write. This is the only thing that reclaims
 * them, so it runs on hydrate — but ONLY when the journal was read successfully.
 * Pruning against a journal that failed to load would delete every recording the
 * app owns while the entries sit in quarantine waiting to be recovered.
 */
export async function pruneVoiceMemos(keep: Iterable<string>): Promise<string[]> {
  const wanted = new Set(keep);
  let names: string[];
  try {
    const info = await getInfoAsync(VOICE_MEMO_DIR);
    if (!info.exists) return [];
    names = await readDirectoryAsync(VOICE_MEMO_DIR);
  } catch {
    return [];
  }

  const removed: string[] = [];
  for (const name of names) {
    if (wanted.has(name) || !isSafeMemoFileName(name)) continue;
    try {
      await deleteAsync(`${VOICE_MEMO_DIR}${name}`, { idempotent: true });
      removed.push(name);
    } catch {
      // leave it; it will be offered again next launch
    }
  }
  return removed;
}
