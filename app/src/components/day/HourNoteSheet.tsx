import * as DocumentPicker from 'expo-document-picker';
import { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { DictateButton } from '@/components/DictateButton';
import { formatBytes, formatHourRange } from '@/services/hourNotes';
import { useHourNotes } from '@/state/HourNotesContext';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * Tap an hour on the day pyramid → this sheet. Add a note, attach files, or
 * both. Text saves as you type (the store drops a note that ends up empty), so
 * there is no "did that save?" moment and no way to lose a half-typed thought
 * by dismissing.
 */
export function HourNoteSheet({
  visible,
  date,
  hour,
  onClose,
  onAddEvent,
}: {
  visible: boolean;
  date: string;
  hour: number | null;
  onClose: () => void;
  /** Put a calendar event on this hour instead of (or as well as) a note. */
  onAddEvent?: (hour: number) => void;
}) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      {/* Keyed by the hour so opening a different one remounts with fresh
          state — no effect syncing props into state. */}
      {visible && hour !== null ? (
        <SheetBody
          key={`${date}#${hour}`}
          date={date}
          hour={hour}
          onClose={onClose}
          onAddEvent={onAddEvent}
        />
      ) : null}
    </Modal>
  );
}

function SheetBody({
  date,
  hour,
  onClose,
  onAddEvent,
}: {
  date: string;
  hour: number;
  onClose: () => void;
  onAddEvent?: (hour: number) => void;
}) {
  const { t } = useLanguage();
  const { noteFor, setNoteText, addAttachment, removeAttachment, deleteNote } = useHourNotes();
  const note = noteFor(date, hour);
  const [text, setText] = useState(note?.text ?? '');
  const [busy, setBusy] = useState(false);

  const commit = (next: string) => {
    setText(next);
    void setNoteText(date, hour, next);
  };

  const attach = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await DocumentPicker.getDocumentAsync({
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (res.canceled || res.assets.length === 0) return;
      const asset = res.assets[0]!;
      await addAttachment(date, hour, {
        uri: asset.uri,
        name: asset.name,
        mimeType: asset.mimeType,
        size: asset.size ?? undefined,
      });
    } catch {
      Alert.alert(t('hour.attachFailed'));
    } finally {
      setBusy(false);
    }
  };

  const confirmDeleteAttachment = (id: string, name: string) =>
    Alert.alert(t('hour.removeAttachment'), name, [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: () => void removeAttachment(date, hour, id),
      },
    ]);

  const confirmDeleteNote = () =>
    Alert.alert(t('hour.deleteTitle'), t('hour.deleteBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: () => {
          void deleteNote(date, hour);
          onClose();
        },
      },
    ]);

  const attachments = noteFor(date, hour)?.attachments ?? [];

  return (
    // accessible={false} on both containers: without it iOS merges every control
    // in the sheet into ONE element spanning the whole screen — VoiceOver reads
    // the sheet as a single blob and cannot reach any button, and a tap aimed at
    // "Add an event on this hour" lands on the backdrop and just closes it.
    // AddEventSheet had exactly this bug and exactly this fix; this sheet was
    // missed. Found on 2026-08-31 when Maestro matched bounds [0,0][440,956].
    <Pressable style={styles.backdrop} onPress={onClose} accessible={false}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()} accessible={false}>
          <Text style={styles.title}>{formatHourRange(hour)}</Text>
          <Text style={styles.subtitle}>{date}</Text>

          <TextInput
            style={styles.input}
            value={text}
            onChangeText={commit}
            multiline
            placeholder={t('hour.notePlaceholder')}
            placeholderTextColor={Palette.textMuted}
          />

          {/* Dictation appends through the same `commit` the keyboard uses, so a
              spoken note persists on exactly the path a typed one does. */}
          <DictateButton value={text} onChangeText={commit} testID="hour-note-dictate" />

          {attachments.length > 0 && (
            <ScrollView style={styles.list} keyboardShouldPersistTaps="handled">
              {attachments.map((a) => (
                <View key={a.id} style={styles.row}>
                  <View style={styles.rowMain}>
                    <Text style={styles.rowName} numberOfLines={1}>
                      {a.name}
                    </Text>
                    {!!formatBytes(a.size) && (
                      <Text style={styles.rowMeta}>{formatBytes(a.size)}</Text>
                    )}
                  </View>
                  <Pressable hitSlop={8} onPress={() => confirmDeleteAttachment(a.id, a.name)}>
                    <Text style={styles.remove}>{t('common.delete')}</Text>
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          )}

          <View style={styles.actions}>
            <Pressable style={styles.attachBtn} onPress={attach} disabled={busy}>
              {busy ? (
                <ActivityIndicator color={Palette.text} size="small" />
              ) : (
                <Text style={styles.attachText}>{t('hour.attach')}</Text>
              )}
            </Pressable>
            <Pressable style={styles.doneBtn} onPress={onClose}>
              <Text style={styles.doneText}>{t('common.done')}</Text>
            </Pressable>
          </View>

          {onAddEvent && (
            <Pressable style={styles.eventBtn} onPress={() => onAddEvent(hour)}>
              <Text style={styles.eventText}>{t('hour.addEvent')}</Text>
            </Pressable>
          )}

          {!!note && (
            <Pressable style={styles.deleteRow} onPress={confirmDeleteNote} hitSlop={6}>
              <Text style={styles.deleteText}>{t('hour.deleteTitle')}</Text>
            </Pressable>
          )}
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
    gap: 8,
    borderWidth: 1,
    borderColor: Palette.ink08,
    maxHeight: '80%',
  },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle },
  subtitle: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  input: {
    backgroundColor: Palette.surface1,
    borderRadius: Radius.card,
    padding: 12,
    color: Palette.text,
    fontFamily: Fonts.serif,
    fontSize: Type.body,
    minHeight: 96,
    marginTop: 6,
  },
  list: { flexGrow: 0, marginTop: 4 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: Palette.ink05,
    borderRadius: Radius.card,
    padding: 10,
    marginBottom: 6,
  },
  rowMain: { flex: 1, gap: 2 },
  rowName: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  rowMeta: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  remove: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: Type.caption },
  actions: { flexDirection: 'row', gap: 10, marginTop: 8 },
  attachBtn: {
    flex: 1,
    borderWidth: 1,
    borderColor: Palette.ink35,
    borderRadius: 14,
    paddingVertical: 12,
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.25)',
  },
  attachText: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  doneBtn: {
    flex: 1,
    backgroundColor: Palette.greenDeep,
    borderRadius: 14,
    paddingVertical: 12,
    alignItems: 'center',
  },
  doneText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  eventBtn: {
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    borderRadius: 14,
    paddingVertical: 11,
    alignItems: 'center',
    marginTop: 2,
  },
  eventText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  deleteRow: { alignItems: 'center', marginTop: 10 },
  deleteText: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: Type.body },
});
