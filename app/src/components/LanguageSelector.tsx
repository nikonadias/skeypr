import { useState } from 'react';
import { ActivityIndicator, Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { LANGUAGE_OPTIONS } from '@/lib/translations';
import { PACK_LANGUAGES } from '@/services/languagePacks';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette } from '@/theme/skeypr';

interface LanguageSelectorProps {
  visible: boolean;
  onClose: () => void;
}

/**
 * Dark, serif-styled language picker. English and Spanish ship in the app;
 * every other language downloads as a pack the first time it is chosen and
 * stays on the phone (services/languagePacks). A language the relay has not
 * published yet says so instead of switching to a blank screen.
 */
export default function LanguageSelector({ visible, onClose }: LanguageSelectorProps) {
  const { locale, setLocale, downloading, t } = useLanguage();
  const [note, setNote] = useState<string>('');

  const choose = async (code: string) => {
    setNote('');
    const outcome = await setLocale(code);
    if (outcome === 'ok') onClose();
    else setNote(t(outcome === 'offline' ? 'settings.langOffline' : 'settings.langUnavailable'));
  };

  const rows: { code: string; nativeLabel: string; pack: boolean }[] = [
    ...LANGUAGE_OPTIONS.map((o) => ({ code: o.value, nativeLabel: o.nativeLabel, pack: false })),
    ...PACK_LANGUAGES.map((p) => ({ code: p.code, nativeLabel: p.nativeLabel, pack: true })),
  ];

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.card} onPress={(e) => e.stopPropagation()}>
          <Pressable style={styles.close} onPress={onClose} hitSlop={8} accessibilityRole="button" accessibilityLabel={t('common.close')}>
            <Text style={styles.closeText}>✕</Text>
          </Pressable>

          <Text style={styles.title}>{t('settings.language')}</Text>
          <Text style={styles.sub}>{t('settings.langPacks')}</Text>

          <ScrollView style={styles.scroll} contentContainerStyle={styles.options}>
            {rows.map((row) => {
              const active = row.code === locale;
              const busy = downloading === row.code;
              return (
                <Pressable
                  key={row.code}
                  style={[styles.option, active && styles.optionActive]}
                  onPress={() => void choose(row.code)}
                  disabled={downloading !== null}
                  testID={`lang-${row.code}`}>
                  <Text style={[styles.optionText, active && styles.optionTextActive]}>{row.nativeLabel}</Text>
                  {busy ? <ActivityIndicator color={Palette.text} size="small" /> : active ? <Text style={styles.check}>✓</Text> : row.pack ? <Text style={styles.download}>↓</Text> : null}
                </Pressable>
              );
            })}
          </ScrollView>
          {note ? <Text style={styles.note}>{note}</Text> : null}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.9)', alignItems: 'center', justifyContent: 'center' },
  card: { width: 320, maxHeight: '80%', backgroundColor: Palette.surface0, borderRadius: 24, padding: 28, borderWidth: 1, borderColor: Palette.ink10 },
  close: { position: 'absolute', top: 16, right: 16, zIndex: 1 },
  closeText: { color: Palette.ink50, fontSize: 16 },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 22, marginBottom: 4 },
  sub: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: 12, lineHeight: 16, marginBottom: 12 },
  scroll: { flexGrow: 0 },
  options: { gap: 6, paddingBottom: 4 },
  option: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, paddingHorizontal: 14, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.04)' },
  optionActive: { backgroundColor: Palette.greenDeep },
  optionText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: 16 },
  optionTextActive: { color: Palette.onAccent, fontFamily: Fonts.serifBold },
  check: { color: Palette.text, fontSize: 16 },
  download: { color: Palette.textMuted, fontSize: 16 },
  note: { fontFamily: Fonts.serif, color: '#FFB86B', fontSize: 12, marginTop: 10 },
});
