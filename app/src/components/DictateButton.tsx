import { StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';
import Svg, { Path } from 'react-native-svg';

import { appendTranscript } from '@/ai/dictationText';
import { useVoiceDictation } from '@/ai/useVoiceDictation';
import { SoundWave } from '@/components/SoundWave';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * A mic beside a text field: tap to talk, tap to stop, words land in the field.
 *
 * Renders its own state rather than only its button, because every failure
 * here is invisible otherwise — a refused permission, a 190 MB model still
 * downloading, and a transcription that came back empty all look identical to
 * "the mic did nothing". The waveform is the proof it is listening; the
 * percent is the proof it is not hung; the error line is the proof it tried.
 */

export function DictateButton({
  value,
  onChangeText,
  disabled,
  testID,
}: {
  /** Current field contents — dictation appends rather than replaces. */
  value: string;
  onChangeText: (next: string) => void;
  disabled?: boolean;
  testID?: string;
}) {
  const { t } = useLanguage();
  const dictation = useVoiceDictation(
    (transcript) => onChangeText(appendTranscript(value, transcript)),
    {
      denied: t('add.micDenied'),
      noAudio: t('add.noAudio'),
      empty: t('add.nothingTranscribed'),
      failed: t('add.recordFail'),
    },
  );

  const { recording, transcribing, downloading, percent, error } = dictation;

  return (
    <View style={styles.root}>
      <View style={styles.row}>
        <Pressable
          style={[styles.btn, recording && styles.btnActive, disabled && styles.btnOff]}
          onPress={dictation.toggle}
          disabled={disabled || transcribing}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={recording ? t('dictate.stop') : t('dictate.start')}
          testID={testID ?? 'dictate-button'}>
          {recording ? <Text style={styles.stopGlyph}>■</Text> : <MicIcon />}
        </Pressable>

        {recording ? (
          <SoundWave recorder={dictation.recorder} active />
        ) : (
          <Text style={styles.hint}>
            {transcribing
              ? downloading
                ? t('dictate.downloading').replace('{pct}', String(percent ?? 0))
                : t('dictate.transcribing')
              : t('dictate.hint')}
          </Text>
        )}
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

function MicIcon() {
  return (
    <Svg
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke={Palette.text}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round">
      <Path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
      <Path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <Path d="M12 19v4" />
      <Path d="M8 23h8" />
    </Svg>
  );
}

const styles = StyleSheet.create({
  root: { gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  btn: {
    width: 36,
    height: 36,
    borderRadius: Radius.pill,
    backgroundColor: 'rgba(255,255,255,0.06)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnActive: { backgroundColor: Palette.greenDeep, borderWidth: 1, borderColor: Palette.green },
  btnOff: { opacity: 0.35 },
  stopGlyph: { color: Palette.text, fontSize: 12 },
  hint: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.body, flexShrink: 1 },
  error: { fontFamily: Fonts.serif, color: '#ef4444', fontSize: Type.body },
});
