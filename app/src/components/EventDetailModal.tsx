import { useState } from 'react';
import { Linking, Modal, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { hasActionable, isLongNotes, linkLabel, mapsUrl } from '@/ai/eventNotesRules';
import { useEventActionable } from '@/ai/useEventActionable';

import type { CalendarEvent } from '@/lib/types';
import { UserString } from '@/state/UserTextContext';
import { useCalendar } from '@/state/CalendarContext';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette } from '@/theme/skeypr';

type Translator = (key: import('@/lib/translations').TransKey) => string;

interface EventDetailModalProps {
  event: CalendarEvent | null;
  visible: boolean;
  onClose: () => void;
  onEdit?: (event: CalendarEvent) => void;
  onDelete?: (event: CalendarEvent) => void;
}

function formatTimeRange(startTime: number, duration: number, t: Translator): string {
  const sH = Math.floor(startTime);
  const sM = Math.round((startTime % 1) * 60);
  const totalEnd = startTime + duration;
  const eH = Math.floor(totalEnd % 24);
  const eM = Math.round((totalEnd % 1) * 60);
  const addedDays = Math.floor(totalEnd / 24);
  const timeStr = `${sH}:${sM.toString().padStart(2, '0')} - ${eH}:${eM.toString().padStart(2, '0')}`;
  return addedDays > 0
    ? `${timeStr} (+${addedDays} ${addedDays > 1 ? t('common.days') : t('common.day')})`
    : timeStr;
}

function Row({ label, value, last }: { label: string; value: string; last?: boolean }) {
  return (
    <View style={[styles.row, last && styles.rowLast]}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

function ActionRow({ label, value, onPress, hint }: { label: string; value: string; onPress: () => void; hint: string }) {
  return (
    <Pressable style={styles.action} onPress={onPress} accessibilityRole="link" accessibilityLabel={`${hint}: ${value}`}>
      <View style={styles.actionText}>
        <Text style={styles.rowLabel}>{label}</Text>
        <Text style={styles.actionValue} numberOfLines={2}>
          {value}
        </Text>
      </View>
      <Text style={styles.chevron}>›</Text>
    </Pressable>
  );
}

/**
 * The notes under the title. A short note shows as it always has. A long
 * pasted invite shows only what a person acts on (the address to tap, the
 * link, the times) and keeps the whole text behind "Full details".
 */
function EventNotes({ event, t }: { event: CalendarEvent; t: Translator }) {
  const actionable = useEventActionable(event);
  const [open, setOpen] = useState(false);

  const text = event.description ?? '';
  if (!hasActionable(actionable) && !isLongNotes(text)) {
    return <Text style={styles.desc}>{text || t('editor.noDescription')}</Text>;
  }
  const { address, link, agenda } = actionable ?? {};
  return (
    <View style={styles.notes}>
      {address ? (
        <ActionRow label={t('event.address')} hint={t('event.openMaps')} value={address} onPress={() => void Linking.openURL(mapsUrl(address))} />
      ) : null}
      {link ? <ActionRow label={t('event.link')} hint={t('event.openLink')} value={linkLabel(link)} onPress={() => void Linking.openURL(link)} /> : null}
      {agenda?.length ? (
        <View style={styles.agenda}>
          <Text style={styles.rowLabel}>{t('event.agenda')}</Text>
          {agenda.map((item, i) => (
            <View key={`${item.time}${i}`} style={styles.agendaLine}>
              <Text style={styles.agendaTime}>{item.time}</Text>
              <Text style={styles.agendaLabel}>{item.label}</Text>
            </View>
          ))}
        </View>
      ) : null}
      <Pressable
        style={styles.fullToggle}
        onPress={() => setOpen((o) => !o)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}>
        <Text style={styles.fullToggleText}>{t('event.fullDetails')}</Text>
        <Text style={styles.chevron}>{open ? '▾' : '▸'}</Text>
      </Pressable>
      {open ? (
        <Text style={styles.fullText} selectable>
          {text}
        </Text>
      ) : null}
    </View>
  );
}

export default function EventDetailModal({ event, visible, onClose, onEdit, onDelete }: EventDetailModalProps) {
  const { deleteEvent } = useCalendar();
  const { t } = useLanguage();
  const { height } = useWindowDimensions();

  if (!event) return null;

  const category = event.signalId ? t('editor.signal') : event.elementId ? t('editor.element') : t('common.event');

  const handleDelete = () => {
    deleteEvent(event.id);
    onDelete?.(event);
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={[styles.card, { maxHeight: height * 0.88 }]} onPress={(e) => e.stopPropagation()}>
          <Pressable
            style={styles.close}
            onPress={onClose}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}>
            <Text style={styles.closeText}>✕</Text>
          </Pressable>

          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent} showsVerticalScrollIndicator={false}>
            <View style={[styles.circle, { backgroundColor: event.color }]} />
            <Text style={styles.title}><UserString text={event.title} /></Text>
            <EventNotes key={event.id} event={event} t={t} />

            <View style={styles.rows}>
              <Row label={t('editor.time')} value={formatTimeRange(event.startTime, event.duration, t)} />
              <Row label={t('editor.date')} value={event.date.slice(0, 10)} />
              <Row
                label={t('editor.notifications')}
                value={event.notifications && event.notifications.length > 0 ? t('editor.enabled') : t('editor.disabled')}
              />
              <Row label={t('addMenu.type')} value={category} last />
            </View>

            <View style={styles.buttons}>
              <Pressable style={[styles.button, styles.editButton]} onPress={() => onEdit?.(event)}>
                <Text style={styles.editText}>{t('common.edit')}</Text>
              </Pressable>
              <Pressable style={[styles.button, styles.deleteButton]} onPress={handleDelete}>
                <Text style={styles.deleteText}>{t('common.delete')}</Text>
              </Pressable>
            </View>
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.9)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    width: 340,
    backgroundColor: Palette.surface0,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: Palette.ink10,
    overflow: 'hidden',
  },
  body: { flexGrow: 0 },
  bodyContent: { padding: 32 },
  close: { position: 'absolute', top: 16, right: 16, zIndex: 2 },
  closeText: { color: Palette.ink50, fontSize: 16 },
  circle: { width: 48, height: 48, borderRadius: 24, marginBottom: 24 },
  title: { color: Palette.text, fontSize: 24, fontFamily: Fonts.serifBold, marginBottom: 8 },
  desc: { color: Palette.ink60, fontSize: 14, fontFamily: Fonts.serif, marginBottom: 32 },
  notes: { marginBottom: 24 },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: Palette.ink05,
  },
  actionText: { flex: 1, gap: 4 },
  actionValue: { color: Palette.green, fontSize: 15, fontFamily: Fonts.serif },
  chevron: { color: Palette.ink40, fontSize: 18, marginLeft: 12 },
  agenda: { paddingVertical: 12, gap: 6, borderBottomWidth: 1, borderBottomColor: Palette.ink05 },
  agendaLine: { flexDirection: 'row', gap: 12 },
  agendaTime: { color: Palette.text, fontSize: 14, minWidth: 72 },
  agendaLabel: { color: Palette.ink60, fontSize: 14, flex: 1 },
  fullToggle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 12 },
  fullToggleText: { color: Palette.ink60, fontSize: 14 },
  fullText: { color: Palette.ink60, fontSize: 13, fontFamily: Fonts.serif, lineHeight: 19, paddingBottom: 8 },
  rows: { gap: 0 },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: Palette.ink05,
  },
  rowLast: { borderBottomWidth: 0 },
  rowLabel: { color: Palette.ink40, fontSize: 12 },
  rowValue: { color: Palette.text, fontSize: 14 },
  buttons: { flexDirection: 'row', gap: 12, marginTop: 32 },
  button: { flex: 1, paddingVertical: 12, borderRadius: 12, alignItems: 'center' },
  editButton: { backgroundColor: Palette.ink10 },
  editText: { color: Palette.text, fontWeight: '700', fontSize: 14 },
  deleteButton: { backgroundColor: 'rgba(239,68,68,0.2)' },
  deleteText: { color: '#EF4444', fontWeight: '700', fontSize: 14 },
});
