import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * The last captures typed into Add, and what became of each.
 *
 * On 2026-10-06 a list of names plus an instruction was filed as one journal
 * note, and there was nothing to look at afterwards: the Add thread lives in
 * memory, and the relay keeps no prompt and no reply. This is that missing
 * record — what was typed, what the parser said, whether the cloud was asked,
 * what it answered, and which answer won.
 *
 * It stays on the device. It is not in the sync table and is never sent to the
 * relay. Being a `skeypr_` key it rides along in the data export (Settings →
 * Data & backup) and is wiped with everything else.
 */

export const CAPTURE_TRACE_KEY = 'skeypr_capture_trace';
export const CAPTURE_TRACE_MAX = 50;
/** A pasted page is not worth keeping whole; the head is what explains the result. */
const MAX_INPUT_CHARS = 4000;

export interface CaptureTraceEntry {
  at: string;
  path: 'typed' | 'voice';
  input: string;
  /** What the on-device parser produced. */
  parser: unknown[];
  /** Whether the relay was asked at all. */
  asked: boolean;
  /** The logical model asked, when one was. */
  model?: string;
  /** What the cloud answered, after normalising. Absent when not asked or when the call failed. */
  cloud?: unknown[];
  /** Why the cloud answer was not used, or why it could not be had. */
  notice?: string;
  /** Whose answer was shown. */
  source: 'parser' | 'cloud';
}

export async function readCaptureTrace(): Promise<CaptureTraceEntry[]> {
  try {
    const raw = await AsyncStorage.getItem(CAPTURE_TRACE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as CaptureTraceEntry[]) : [];
  } catch {
    return [];
  }
}

/** Append one capture, newest last, keeping the most recent CAPTURE_TRACE_MAX. Never throws. */
export async function recordCapture(entry: Omit<CaptureTraceEntry, 'at'> & { at?: string }): Promise<void> {
  try {
    const next = [
      ...(await readCaptureTrace()),
      { ...entry, at: entry.at ?? new Date().toISOString(), input: entry.input.slice(0, MAX_INPUT_CHARS) },
    ].slice(-CAPTURE_TRACE_MAX);
    await AsyncStorage.setItem(CAPTURE_TRACE_KEY, JSON.stringify(next));
  } catch {
    // A trace that cannot be written must never cost the person their capture.
  }
}
