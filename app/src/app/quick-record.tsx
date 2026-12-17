import { requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder } from 'expo-audio';
import { Stack, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { type CaptureIntent } from '@/ai/classify';
import { classifyForVoice } from '@/ai/classifyPolicy';
import { BYO_TOKEN, aiToken } from '@/ai/byoKey';
import { WHISPER_RECORDING } from '@/ai/recording';
import { SoundWave } from '@/components/SoundWave';
import { BackLink } from '@/components/ui/BackLink';
import { GhostButton, PrimaryButton } from '@/components/ui/Buttons';
import { useCaptureSaver, useSessionVoiceCommands, type CaptureAudio, type SavedCapture } from '@/ai/useCapture';
import { useWhisperModel } from '@/ai/useWhisperModel';
import { transcribeAudio } from '@/ai/whisper';
import { VoiceNotePlayer } from '@/components/VoiceNotePlayer';
import { type TransKey } from '@/lib/translations';
import { useAuth } from '@/state/AuthContext';
import { useEntitlement } from '@/state/EntitlementContext';
import { useLanguage } from '@/state/LanguageContext';
import { CONTACT_COLOR } from '@/components/outreach/useSaveNetworkingContact';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

type Phase = 'starting' | 'recording' | 'processing' | 'done' | 'undone' | 'error';

const KIND_META: Record<CaptureIntent['kind'], { labelKey: TransKey; color: string }> = {
  event: { labelKey: 'common.event', color: Palette.cyan },
  reminder: { labelKey: 'common.reminder', color: Palette.green },
  task: { labelKey: 'add.type.task', color: '#FFD700' },
  // Same chip colour as the typed path's Contact card — one verb, one colour,
  // whether it was spoken or written.
  contact: { labelKey: 'add.type.contact', color: CONTACT_COLOR },
  note: { labelKey: 'add.type.note', color: '#C8A2FF' },
};

/**
 * Quick voice capture — the target a home/lock-screen widget deep-links to
 * (skeyprapp://quick-record). Starts recording on open; on stop it transcribes
 * on-device (Whisper), classifies the transcript on-device (Gemma with a
 * deterministic regex fallback), and creates the matching object: calendar event,
 * reminder, task, or journal note. Confirmation shows what was made, with undo.
 * Nothing ever leaves the phone, and a capture is never lost — the floor is
 * "saved as a journal note".
 */
export default function QuickRecord() {
  const router = useRouter();
  const { t } = useLanguage();
  const auth = useAuth();
  const entitlement = useEntitlement();
  const { saveCapture, undoCapture, saveAsNote } = useCaptureSaver();
  const trySessionCommand = useSessionVoiceCommands();
  // Metering feeds the recording waveform (SoundWave) — it does not affect the audio file.
  const recorder = useAudioRecorder({ ...WHISPER_RECORDING, isMeteringEnabled: true });
  // First recording on a fresh install pulls ~190 MB; percent drives the label.
  const { ensureModel, percent: modelPercent } = useWhisperModel();
  const [phase, setPhase] = useState<Phase>('starting');
  const [transcript, setTranscript] = useState('');
  const [saved, setSaved] = useState<SavedCapture | null>(null);
  const [sessionMsg, setSessionMsg] = useState('');
  const [error, setError] = useState('');
  const started = useRef(false);

  // Begin recording as soon as the screen opens.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      try {
        const perm = await requestRecordingPermissionsAsync();
        if (!perm.granted) {
          setError(t('add.micDenied'));
          setPhase('error');
          return;
        }
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        await recorder.prepareToRecordAsync();
        recorder.record();
        setPhase('recording');
      } catch (e) {
        setError(e instanceof Error ? e.message : t('add.recordFail'));
        setPhase('error');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recorder]);

  const stopAndProcess = async () => {
    setPhase('processing');
    let text = '';
    // Read the elapsed time BEFORE stop() — the recorder zeroes currentTime, and
    // this is the only exact duration available without decoding the file.
    const recordedMs = Math.round((recorder.currentTime || 0) * 1000);
    let audio: CaptureAudio | undefined;
    try {
      await recorder.stop();
      const uri = recorder.uri;
      if (!uri) throw new Error(t('add.noAudio'));
      audio = { uri, ms: recordedMs };
      await ensureModel();
      text = await transcribeAudio(uri);
      if (!text) throw new Error(t('add.nothingTranscribed'));
      setTranscript(text);
      // Session voice commands ("start/stop tracking …") short-circuit the
      // classifier: they start/stop a study session instead of creating objects.
      const sessionResult = trySessionCommand(text);
      if (sessionResult) {
        setSessionMsg(sessionResult);
        setPhase('done');
        return;
      }
      // Classify — the parser, or the cloud when the account allows — and
      // create the matching object. The policy never throws; saveCapture is
      // guarded below so the transcript still lands in the journal if anything
      // goes wrong.
      const token = await aiToken(auth.getIdToken);
      const byo = token === BYO_TOKEN;
      const result = await classifyForVoice(text, {
        token,
        tier: byo ? 'plus' : (entitlement.me?.tier ?? 'free'),
        remaining: byo || !entitlement.me ? null : entitlement.me.usage.remaining,
      });
      if (result.allowance) entitlement.applyAllowance(result.allowance);
      const capture = await saveCapture(result.items, audio);
      setSaved(capture);
      setPhase('done');
    } catch (e) {
      if (text) {
        // We heard the words — never lose them. Floor: journal note.
        setSaved(await saveAsNote(text, audio));
        setPhase('done');
        return;
      }
      setError(e instanceof Error ? e.message : t('qr.processFail'));
      setPhase('error');
    }
  };

  const handleUndo = async () => {
    if (!saved) return;
    await undoCapture(saved);
    setSaved(null);
    setPhase('undone');
  };

  // Backing out mid-recording is a decision, not an error: stop the mic,
  // keep nothing, leave quietly. The temp file is dropped by the next capture.
  const cancel = async () => {
    try {
      if (recorder.isRecording) await recorder.stop();
    } catch {
      // nothing was recording, or the recorder is already gone
    }
    router.back();
  };

  const meta = saved ? KIND_META[saved.intent.kind] : null;

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <Stack.Screen options={{ headerShown: false, presentation: 'modal' }} />

      <View style={styles.body}>
        <Text style={styles.title}>{t('qr.title')}</Text>

        {phase === 'starting' && (
          <>
            <ActivityIndicator color={Palette.green} />
            <BackLink style={styles.dismiss} onPress={cancel} label={t('common.cancel')} />
          </>
        )}

        {phase === 'recording' && (
          <>
            {/* TestFlight-parity waveform: green bars ripple with the live mic level. */}
            <SoundWave recorder={recorder} active />
            <Text style={styles.hint}>{t('qr.listening')}</Text>
            <PrimaryButton style={styles.primary} onPress={stopAndProcess} label={t('qr.stopSave')} />
            <BackLink style={styles.dismiss} onPress={cancel} label={t('common.cancel')} />
          </>
        )}

        {phase === 'processing' && (
          <>
            <ActivityIndicator color={Palette.green} />
            {modelPercent === null ? (
              <Text style={styles.hint}>{t('qr.processing')}</Text>
            ) : (
              <>
                <Text style={styles.hint}>
                  {t('ai.modelDownloading').replace('{pct}', String(modelPercent))}
                </Text>
                <Text style={styles.modelSub}>{t('ai.modelFirstUse')}</Text>
                <View style={styles.modelTrack}>
                  <View style={[styles.modelFill, { width: `${modelPercent}%` }]} />
                </View>
              </>
            )}
          </>
        )}

        {phase === 'done' && !!sessionMsg && (
          <>
            <View style={[styles.chip, { backgroundColor: Palette.green }]}>
              <Text style={styles.chipText}>{t('qr.session')}</Text>
            </View>
            <Text style={styles.transcript}>{transcript}</Text>
            <Text style={styles.label}>{sessionMsg}</Text>
            <GhostButton style={styles.secondary} onPress={() => router.replace('/sessions')} label={t('qr.openSessions')} />
            <PrimaryButton style={styles.primary} onPress={() => router.back()} label={t('common.done')} />
          </>
        )}

        {phase === 'done' && !sessionMsg && saved && meta && (
          <>
            <View style={[styles.chip, { backgroundColor: meta.color }]}>
              <Text style={styles.chipText}>{t(meta.labelKey)}</Text>
            </View>
            <Text style={styles.transcript}>{transcript}</Text>
            <Text style={styles.label}>{saved.description}</Text>
            {saved.audio ? <VoiceNotePlayer memo={saved.audio} /> : null}
            {saved.undoable ? (
              <GhostButton style={styles.secondary} onPress={handleUndo} label={t('common.undo')} />
            ) : (
              <GhostButton style={styles.secondary} onPress={() => router.replace('/assistant')} label={t('qr.openJournal')} />
            )}
            <PrimaryButton style={styles.primary} onPress={() => router.back()} label={t('common.done')} />
          </>
        )}

        {phase === 'undone' && (
          <>
            <Text style={styles.label}>{t('qr.removed')}</Text>
            {!!transcript && (
              <>
                <Text style={styles.transcript}>{transcript}</Text>
                <GhostButton
                  style={styles.secondary}
                  onPress={() => {
                    // The temp recording is still there until the next capture,
                    // so a misread event kept as a note keeps its audio too.
                    void (async () => {
                      setSaved(await saveAsNote(transcript, { uri: recorder.uri }));
                      setPhase('done');
                    })();
                  }}
                  label={t('qr.keepNote')}
                />
              </>
            )}
            <PrimaryButton style={styles.primary} onPress={() => router.back()} label={t('common.done')} />
          </>
        )}

        {phase === 'error' && (
          <>
            <Text style={styles.error}>{error}</Text>
            <BackLink style={styles.dismiss} onPress={() => router.back()} label={t('common.close')} />
          </>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Palette.bg },
  body: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 20 },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 24 },
  hint: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, textAlign: 'center' },
  label: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, textAlign: 'center' },
  transcript: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.cardTitle, textAlign: 'center', lineHeight: 22 },
  chip: { paddingHorizontal: 12, paddingVertical: 4, borderRadius: Radius.pill },
  chipText: { fontFamily: Fonts.serifBold, color: Palette.black, fontSize: Type.caption },
  primary: { paddingHorizontal: 30 },
  secondary: { paddingVertical: 12, paddingHorizontal: 26 },
  dismiss: { marginTop: 4 },
  error: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: Type.body, textAlign: 'center' },
  modelSub: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, textAlign: 'center' },
  modelTrack: {
    width: '80%',
    height: 3,
    borderRadius: Radius.card,
    backgroundColor: Palette.ink25,
    overflow: 'hidden',
  },
  modelFill: { height: '100%', backgroundColor: Palette.green },
});
