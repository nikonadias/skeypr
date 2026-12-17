/**
 * Text rules for dictation, kept apart from the recorder hook so they can be
 * tested without pulling in `expo-audio` (which needs a native module and a
 * mock to even import).
 */

/**
 * Append dictated words to whatever the field already holds.
 *
 * Appending rather than replacing is the whole behaviour: the mic beside a
 * note field is for extending a thought, and a field the user has already
 * typed into must never be overwritten by it.
 */
export function appendTranscript(prev: string, transcript: string): string {
  const base = prev.trimEnd();
  if (!base) return transcript;
  return `${base} ${transcript}`;
}
