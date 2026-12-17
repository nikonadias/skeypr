import { useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { DictateButton } from '@/components/DictateButton';
import type { TransKey } from '@/lib/translations';
import { STATUS_KEY } from '@/services/outreachHelpers';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';
import type { TouchKind, TouchOutcome } from '@/types/outreach';

/**
 * Bottom sheet for logging an outreach touch (kind + outcome + optional note).
 * Shown automatically when the app returns to the foreground after a `tel:`
 * launch, and manually from the contact detail "Log touch" button.
 */

const KINDS: { key: TouchKind; labelKey: TransKey }[] = [
  { key: 'call', labelKey: 'outreach.kind.call' },
  { key: 'text', labelKey: 'outreach.kind.text' },
  { key: 'email', labelKey: 'outreach.kind.email' },
  { key: 'meet', labelKey: 'outreach.kind.meet' },
];

const OUTCOMES: TouchOutcome[] = ['reached', 'voicemail', 'no-answer', 'replied', 'booked'];

interface SheetProps {
  contactName: string;
  initialKind?: TouchKind;
  /** Sheet heading — defaults to "Log outreach"; the call-return flow passes
   * "How did it go?" since the call itself is already logged. */
  titleKey?: TransKey;
  onSave: (touch: { kind: TouchKind; outcome: TouchOutcome; note?: string }) => void;
  onClose: () => void;
}

export function LogTouchSheet({ visible, ...rest }: SheetProps & { visible: boolean }) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={rest.onClose}>
      {/* Body remounts per open so the form always starts fresh. */}
      {visible ? <SheetBody {...rest} /> : null}
    </Modal>
  );
}

function SheetBody({
  contactName,
  initialKind = 'call',
  titleKey = 'lists.logOutreach',
  onSave,
  onClose,
}: SheetProps) {
  const { t } = useLanguage();
  const [kind, setKind] = useState<TouchKind>(initialKind);
  const [outcome, setOutcome] = useState<TouchOutcome | null>(null);
  const [note, setNote] = useState('');

  const save = () => {
    if (!outcome) return;
    onSave({ kind, outcome, note: note.trim() || undefined });
    onClose();
  };

  return (
    <Pressable style={styles.backdrop} onPress={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.title}>{t(titleKey)}</Text>
            <Text style={styles.subtitle}>{contactName}</Text>

            <Text style={styles.sectionLabel}>{t('outreach.type').toUpperCase()}</Text>
            <View style={styles.pillRow}>
              {KINDS.map((k) => (
                <Pressable
                  key={k.key}
                  style={[styles.pill, kind === k.key && styles.pillActive]}
                  onPress={() => setKind(k.key)}>
                  <Text style={[styles.pillText, kind === k.key && styles.pillTextActive]}>
                    {t(k.labelKey)}
                  </Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.sectionLabel}>{t('outreach.outcome').toUpperCase()}</Text>
            <View style={styles.pillRow}>
              {OUTCOMES.map((o) => (
                <Pressable
                  key={o}
                  style={[styles.pill, outcome === o && styles.pillActive]}
                  onPress={() => setOutcome(o)}>
                  <Text style={[styles.pillText, outcome === o && styles.pillTextActive]}>
                    {t(STATUS_KEY[o])}
                  </Text>
                </Pressable>
              ))}
            </View>

            <TextInput
              style={styles.noteInput}
              placeholder={t('outreach.notePlaceholder')}
              placeholderTextColor={Palette.textMuted}
              value={note}
              onChangeText={setNote}
              multiline
            />

            <DictateButton value={note} onChangeText={setNote} testID="touch-note-dictate" />

            <View style={styles.actions}>
              <Pressable style={styles.skipBtn} onPress={onClose} hitSlop={6}>
                <Text style={styles.skipText}>{t('common.skip')}</Text>
              </Pressable>
              <Pressable
                style={[styles.saveBtn, !outcome && styles.saveBtnOff]}
                onPress={save}
                disabled={!outcome}>
                <Text style={styles.saveText}>{t('common.save')}</Text>
              </Pressable>
            </View>
        </Pressable>
      </KeyboardAvoidingView>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: Palette.surface01,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    padding: 20,
    paddingBottom: 36,
    gap: 10,
    borderWidth: 1,
    borderColor: Palette.ink08,
  },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle },
  subtitle: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, marginBottom: 4 },
  sectionLabel: {
    fontFamily: Fonts.serif,
    color: Palette.textMuted,
    fontSize: 9,
    letterSpacing: 1.5,
    marginTop: 6,
  },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  pill: {
    borderRadius: Radius.pill,
    paddingHorizontal: 14,
    paddingVertical: 7,
    backgroundColor: 'rgba(255,255,255,0.06)',
  },
  pillActive: { backgroundColor: Palette.greenDeep, borderWidth: 1, borderColor: Palette.green },
  pillText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  pillTextActive: { color: Palette.onAccent },
  noteInput: {
    backgroundColor: Palette.surface1,
    borderRadius: Radius.card,
    padding: 12,
    color: Palette.text,
    fontFamily: Fonts.serif,
    fontSize: Type.body,
    minHeight: 52,
    marginTop: 8,
  },
  actions: { flexDirection: 'row', gap: 10, marginTop: 8 },
  skipBtn: {
    paddingHorizontal: 18,
    justifyContent: 'center',
    backgroundColor: Palette.surface2,
    borderRadius: 14,
  },
  skipText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  saveBtn: {
    flex: 1,
    backgroundColor: Palette.greenDeep,
    borderRadius: 14,
    paddingVertical: 12,
    alignItems: 'center',
  },
  saveBtnOff: { backgroundColor: Palette.surface3, opacity: 0.7 },
  saveText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.body },
});
