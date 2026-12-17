import { Modal, StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import type { Reminder } from '@/lib/types';
import { type TransKey } from '@/lib/translations';
import { UserString } from '@/state/UserTextContext';
import { useLanguage } from '@/state/LanguageContext';
import { useReminders } from '@/state/RemindersContext';
import { Fonts, Palette } from '@/theme/skeypr';

interface ReminderDetailModalProps {
  reminder: Reminder | null;
  visible: boolean;
  onClose: () => void;
  onEdit?: (reminder: Reminder) => void;
  onDelete?: (reminder: Reminder) => void;
}

const RECURRENCE_KEYS: Record<string, TransKey> = {
  daily: 'recurrence.daily',
  weekly: 'recurrence.weekly',
  'bi-weekly': 'recurrence.biWeekly',
  monthly: 'recurrence.monthly',
  quarterly: 'recurrence.quarterly',
  'semi-annually': 'recurrence.semiAnnually',
  yearly: 'recurrence.yearly',
};

/** Stored customUnit values → catalog keys (falls back to the raw stored string). */
const CUSTOM_UNIT_KEYS: Record<string, TransKey> = {
  hours: 'recurrence.hours',
  days: 'recurrence.days',
  weeks: 'recurrence.weeks',
  months: 'recurrence.months',
};

function Row({
  label,
  value,
  color,
  last,
}: {
  label: string;
  value: string;
  color?: string;
  last?: boolean;
}) {
  return (
    <View style={[styles.row, last && styles.rowLast]}>
      <Text style={styles.rowLabel}>{label}</Text>
      <View style={styles.rowValueWrap}>
        {color ? <View style={[styles.dot, { backgroundColor: color }]} /> : null}
        <Text style={styles.rowValue}>{value}</Text>
      </View>
    </View>
  );
}

export default function ReminderDetailModal({ reminder, visible, onClose, onEdit, onDelete }: ReminderDetailModalProps) {
  const { categories, deleteReminder, toggleComplete } = useReminders();
  const { t } = useLanguage();

  if (!reminder) return null;

  const category = categories.find((c) => c.id === reminder.categoryId);
  const categoryColor = category?.color ?? '#808080';

  const recurrenceLabel = (() => {
    const rec = reminder.recurrence;
    if (!rec || rec.type === 'once') return t('recurrence.once');
    if (rec.type === 'custom') {
      const unitKey = rec.customUnit ? CUSTOM_UNIT_KEYS[rec.customUnit] : undefined;
      const unit = unitKey ? t(unitKey) : rec.customUnit ?? '';
      return `${t('recurrence.every')} ${rec.customInterval ?? 1} ${unit}`.trim();
    }
    const key = RECURRENCE_KEYS[rec.type];
    return key ? t(key) : t('recurrence.once');
  })();

  const handleDelete = () => {
    deleteReminder(reminder.id);
    onDelete?.(reminder);
    onClose();
  };

  const handleToggle = () => {
    toggleComplete(reminder.id);
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.card} onPress={(e) => e.stopPropagation()}>
          <Pressable
            style={styles.close}
            onPress={onClose}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}>
            <Text style={styles.closeText}>✕</Text>
          </Pressable>

          <View style={[styles.circle, { backgroundColor: categoryColor }]} />
          <Text style={styles.title}><UserString text={reminder.title} /></Text>
          <Text style={styles.desc}>{reminder.description || t('editor.noDescription')}</Text>

          <View style={styles.rows}>
            <Row label={t('editor.date')} value={reminder.date.slice(0, 10)} />
            {reminder.startTime ? (
              <Row
                label={t('editor.time')}
                value={`${reminder.startTime}${reminder.endTime ? ` - ${reminder.endTime}` : ''}`}
              />
            ) : null}
            <Row label={t('editor.repeat')} value={recurrenceLabel} />
            {reminder.endDate ? <Row label={t('editor.endDate')} value={reminder.endDate.slice(0, 10)} /> : null}
            <Row label={t('editor.category')} value={category?.name ?? t('editor.uncategorized')} color={categoryColor} />
            <Row label={t('editor.status')} value={reminder.completed ? t('editor.completed') : t('editor.pending')} last />
          </View>

          <View style={styles.buttons}>
            <Pressable style={[styles.button, styles.completeButton]} onPress={handleToggle}>
              <Text style={styles.completeText}>
                {reminder.completed ? t('editor.markPending') : t('editor.markComplete')}
              </Text>
            </Pressable>
            <Pressable style={[styles.button, styles.deleteButton]} onPress={handleDelete}>
              <Text style={styles.deleteText}>{t('common.delete')}</Text>
            </Pressable>
          </View>

          {onEdit ? (
            <Pressable style={styles.editButton} onPress={() => onEdit(reminder)}>
              <Text style={styles.editText}>{t('common.edit')}</Text>
            </Pressable>
          ) : null}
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
    padding: 32,
    borderWidth: 1,
    borderColor: Palette.ink10,
  },
  close: { position: 'absolute', top: 16, right: 16, zIndex: 1 },
  closeText: { color: Palette.ink50, fontSize: 16 },
  circle: { width: 48, height: 48, borderRadius: 24, marginBottom: 24 },
  title: { color: Palette.text, fontSize: 24, fontFamily: Fonts.serifBold, marginBottom: 8 },
  desc: { color: Palette.ink60, fontSize: 14, fontFamily: Fonts.serif, marginBottom: 32 },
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
  rowValueWrap: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowValue: { color: Palette.text, fontSize: 14 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  buttons: { flexDirection: 'row', gap: 12, marginTop: 32 },
  button: { flex: 1, paddingVertical: 12, borderRadius: 12, alignItems: 'center' },
  completeButton: { backgroundColor: Palette.green },
  completeText: { color: Palette.text, fontWeight: '700', fontSize: 14 },
  deleteButton: { backgroundColor: 'rgba(239,68,68,0.2)' },
  deleteText: { color: '#EF4444', fontWeight: '700', fontSize: 14 },
  editButton: {
    marginTop: 12,
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: 'center',
    backgroundColor: Palette.ink10,
  },
  editText: { color: Palette.text, fontWeight: '700', fontSize: 14 },
});
