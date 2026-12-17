import { useCallback, useRef, useState } from 'react';
import {
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
} from 'expo-audio';

import { appendTranscript } from './dictationText';
import { WHISPER_RECORDING } from './recording';
import { transcribeAudio } from './whisper';
import { useWhisperModel } from './useWhisperModel';

/**
 * Dictation into a text field: hold to talk, get words appended.
 *
 * WHY THIS EXISTS — the record → stop → transcribe sequence was hand-copied
 * into three screens (quick-record, the journal, the Add composer), each with
 * its own state machine, its own permission call and its own error handling.
 * That is why `downloadWhisperModel` shipped with no progress UI on all three
 * at once: a fix has to be made three times to count. Any *fourth* surface
 * that wants voice — a note field, a contact form — takes this instead.
 *
 * This hook deliberately does NOT classify. The three existing surfaces route
 * their transcript through `classifyCapture` to decide whether it becomes an
 * event or a reminder; a note field has already been told what the words are
 * for. The precedent is the dictation branch in AddView, which appends to a
 * composer the user already started instead of parsing it.
 *
 * Audio is transcribed and dropped. Nothing here saves a WAV — only the
 * journal has a player, so a memo kept for a note field would be storage the
 * user can neither reach nor delete.
 */

export type DictationState = 'idle' | 'recording' | 'transcribing';

export interface VoiceDictationLabels {
  /** Shown when the mic permission was refused. */
  denied: string;
  /** Shown when the recorder produced no file. */
  noAudio: string;
  /** Shown when Whisper returned an empty string. */
  empty: string;
  /** Shown when anything else threw. */
  failed: string;
}

export function useVoiceDictation(
  onTranscript: (text: string) => void,
  labels: VoiceDictationLabels,
) {
  const recorder = useAudioRecorder({ ...WHISPER_RECORDING, isMeteringEnabled: true });
  const { ensureModel, percent, downloading } = useWhisperModel();
  const [state, setState] = useState<DictationState>('idle');
  const [error, setError] = useState('');
  // Guards the double-fire when a press lands while stop() is still awaiting.
  const busy = useRef(false);

  const start = useCallback(async () => {
    if (busy.current || state !== 'idle') return;
    busy.current = true;
    setError('');
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) {
        setError(labels.denied);
        return;
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      setState('recording');
    } catch (e) {
      setError(e instanceof Error ? e.message : labels.failed);
    } finally {
      busy.current = false;
    }
  }, [labels.denied, labels.failed, recorder, state]);

  const stop = useCallback(async () => {
    if (busy.current || state !== 'recording') return;
    busy.current = true;
    setState('transcribing');
    try {
      await recorder.stop();
      const uri = recorder.uri;
      if (!uri) throw new Error(labels.noAudio);
      await ensureModel();
      const transcript = await transcribeAudio(uri);
      if (!transcript) throw new Error(labels.empty);
      onTranscript(transcript);
    } catch (e) {
      setError(e instanceof Error ? e.message : labels.failed);
    } finally {
      setState('idle');
      busy.current = false;
    }
  }, [ensureModel, labels.empty, labels.failed, labels.noAudio, onTranscript, recorder, state]);

  const toggle = useCallback(() => {
    if (state === 'recording') void stop();
    else if (state === 'idle') void start();
  }, [start, state, stop]);

  return {
    /** The live recorder, for <SoundWave recorder active />. */
    recorder,
    state,
    recording: state === 'recording',
    transcribing: state === 'transcribing',
    /** 0–100 while the 190 MB model downloads, null otherwise. */
    percent,
    downloading,
    error,
    clearError: useCallback(() => setError(''), []),
    start,
    stop,
    toggle,
  };
}

export { appendTranscript };
