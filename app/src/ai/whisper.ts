import {
  cacheDirectory,
  createDownloadResumable,
  deleteAsync,
  documentDirectory,
  getInfoAsync,
  makeDirectoryAsync,
} from 'expo-file-system/legacy';


/** Byte-level progress for the Whisper download (was shared with the Gemma manager). */
export type DownloadProgress = { totalBytes: number; writtenBytes: number; fraction: number };

/**
 * On-device speech-to-text via whisper.rn (whisper.cpp). Privacy-consistent with
 * Gemma — audio never leaves the device. The model downloads on first use.
 * Default = ggml small, quantized (~190 MB, one download, not in the app); override
 * with EXPO_PUBLIC_WHISPER_MODEL_URL. It was tiny.en until 2026-11-01: the smallest
 * model there is, and English only, so Spanish came out as nonsense (Eli: "we
 * have to go ahead and use better voice recognition").
 */
export const WHISPER_MODEL_URL =
  process.env.EXPO_PUBLIC_WHISPER_MODEL_URL ??
  'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin';

const DIR = `${documentDirectory ?? cacheDirectory ?? ''}models/`;
const MODEL_PATH = `${DIR}whisper-small-q5.bin`;
const OLD_MODEL_PATH = `${DIR}whisper-tiny-en.bin`;
/** Anything smaller is a truncated download, not a model. */
const MIN_MODEL_BYTES = 100_000_000;

export async function isWhisperDownloaded(): Promise<boolean> {
  try {
    const info = await getInfoAsync(MODEL_PATH);
    return info.exists && (info.size ?? 0) > MIN_MODEL_BYTES;
  } catch {
    return false;
  }
}

export async function downloadWhisperModel(onProgress?: (p: DownloadProgress) => void): Promise<string> {
  if (await isWhisperDownloaded()) return MODEL_PATH;
  const dirInfo = await getInfoAsync(DIR);
  if (!dirInfo.exists) await makeDirectoryAsync(DIR, { intermediates: true });

  const resumable = createDownloadResumable(WHISPER_MODEL_URL, MODEL_PATH, {}, (p) => {
    const total = p.totalBytesExpectedToWrite || 0;
    const written = p.totalBytesWritten || 0;
    onProgress?.({ totalBytes: total, writtenBytes: written, fraction: total > 0 ? written / total : 0 });
  });
  const result = await resumable.downloadAsync();
  if (!result?.uri) throw new Error('Whisper model download failed');
  // The old model is 75 MB nobody will read again.
  void deleteAsync(OLD_MODEL_PATH, { idempotent: true }).catch(() => undefined);
  return result.uri;
}

// whisper.rn is native — dynamic import so it never evaluates during web/static export.
let context: any = null;
let loading: Promise<any> | null = null;

async function getContext(): Promise<any> {
  if (context) return context;
  if (loading) return loading;
  loading = (async () => {
    if (!(await isWhisperDownloaded())) {
      throw new Error('Whisper model not downloaded.');
    }
    const { initWhisper } = await import('whisper.rn');
    context = await initWhisper({ filePath: MODEL_PATH });
    return context;
  })();
  try {
    return await loading;
  } finally {
    loading = null;
  }
}

/** Transcribe a recorded audio file (16 kHz mono WAV) to text. */
export async function transcribeAudio(fileUri: string): Promise<string> {
  const ctx = await getContext();
  const { promise } = ctx.transcribe(fileUri, { language: 'auto', prompt: 'Skeypr, calendar, meeting, reminder, tomorrow at 3pm.' });
  const res = await promise;
  return (res?.result ?? '').trim();
}

export async function releaseWhisper(): Promise<void> {
  try {
    await context?.release?.();
  } catch {
    // ignore
  } finally {
    context = null;
  }
}
