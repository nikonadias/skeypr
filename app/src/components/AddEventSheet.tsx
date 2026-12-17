import { REMINDER_PRESETS, presetKeyOf, presetValue, reminderNotifyDefault, setReminderNotifyDefault } from '@/lib/reminderNotifyDefault';
import DateTimePicker, {
  type DateTimePickerEvent,
} from '@react-native-community/datetimepicker';
import { useEffect, useMemo, useState } from 'react';
import {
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
import { Path, Svg } from 'react-native-svg';

import { MONTHS_SHORT } from '@/lib/calendarUtils';
import type {
  CalendarEvent,
  Reminder,
  ReminderRecurrence,
  ReminderTone,
  SignalNotification,
} from '@/lib/types';
import {
  cancelNotification,
  intervalOccurrenceCount,
  scheduleEventReminder,
  scheduleReminderNotification,
} from '@/services/notifications';
import { SheetHeader } from '@/components/ui/SheetHeader';
import { useCalendar } from '@/state/CalendarContext';
import { useReminders } from '@/state/RemindersContext';
import { Fonts, Palette, Type } from '@/theme/skeypr';

type Tab = 'event' | 'reminder';

type Props = {
  visible: boolean;
  onClose: () => void;
  /** Day the sheet opens on for a NEW item (defaults to today). */
  initialDate?: Date;
  /** Hour (0–23) a NEW item starts at — set when the day timeline opened this. */
  initialHour?: number;
  /** Which tab to open on for a new item. */
  initialTab?: Tab;
  /** When set, the sheet edits this event instead of creating a new one. */
  editEvent?: CalendarEvent | null;
  /** When set, the sheet edits this reminder instead of creating a new one. */
  editReminder?: Reminder | null;
  /** Opens the AI "Speak to Skeypr" flow (the mic shortcut). */
  onVoiceAdd?: () => void;
};

const RECURRENCE_OPTIONS: { value: ReminderRecurrence['type']; label: string }[] = [
  { value: 'once', label: 'Once' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'bi-weekly', label: 'Bi-weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'quarterly', label: 'Quarterly' },
  { value: 'semi-annually', label: 'Semi-annually' },
  { value: 'yearly', label: 'Yearly' },
  { value: 'custom', label: 'Custom' },
];

/** Notification tones — the named ones are CAF files bundled with the app. */
const TONE_OPTIONS: { value: ReminderTone; label: string }[] = [
  { value: 'default', label: 'Default' },
  { value: 'chime', label: 'Chime' },
  { value: 'bell', label: 'Bell' },
  { value: 'pulse', label: 'Pulse' },
  { value: 'alarm', label: 'Alarm' },
  { value: 'silent', label: 'Silent' },
];

// Minutes came last: without it a misread "every 5 minutes" could not be
// corrected by hand, and the sheet was the only fallback.
const CUSTOM_UNITS: ReminderRecurrence['customUnit'][] = ['minutes', 'hours', 'days', 'weeks', 'months'];

/** Past this many fires the sheet asks before scheduling. */
const CONFIRM_FIRES_ABOVE = 20;

const NOTIFY_OPTIONS: { key: string; label: string; value: SignalNotification | null }[] = [
  { key: 'none', label: 'None', value: null },
  { key: 'at', label: 'At time', value: { value: 0, unit: 'minutes' } },
  { key: '10m', label: '10 min before', value: { value: 10, unit: 'minutes' } },
  { key: '1h', label: '1 hr before', value: { value: 1, unit: 'hours' } },
  { key: '1d', label: '1 day before', value: { value: 1, unit: 'days' } },
];

function parseISODate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y || new Date().getFullYear(), (m ?? 1) - 1, d ?? 1);
}
function toISODate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function fmtDateLabel(d: Date): string {
  return `${MONTHS_SHORT[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}
function fmtHM(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function hoursToDate(base: Date, hoursDecimal: number): Date {
  const d = new Date(base);
  const h = Math.floor(hoursDecimal);
  const m = Math.round((hoursDecimal - h) * 60);
  d.setHours(h, m, 0, 0);
  return d;
}
function hmToDate(base: Date, hm?: string): Date {
  const [h, m] = (hm ?? '09:00').split(':').map(Number);
  const d = new Date(base);
  d.setHours(h || 0, m || 0, 0, 0);
  return d;
}
function dateToHoursDecimal(d: Date): number {
  return d.getHours() + d.getMinutes() / 60;
}
/** Default start for a NEW item: the next half hour when creating on today, 9:00 otherwise. */
function defaultStart(base: Date): Date {
  const now = new Date();
  if (toISODate(base) !== toISODate(now)) return hoursToDate(base, 9);
  const d = new Date(now);
  d.setMinutes(now.getMinutes() < 30 ? 30 : 60, 0, 0);
  return d;
}
function notifyKeyOf(n?: SignalNotification): string {
  if (!n) return 'none';
  const found = NOTIFY_OPTIONS.find(
    (o) => o.value && o.value.value === n.value && o.value.unit === n.unit,
  );
  return found?.key ?? 'none';
}

/** A native date/time field: inline compact picker on iOS, tap-to-open on Android. */
function PickerField({
  value,
  mode,
  onChange,
}: {
  value: Date;
  mode: 'date' | 'time';
  onChange: (d: Date) => void;
}) {
  const [show, setShow] = useState(false);
  if (Platform.OS === 'ios') {
    return (
      <View style={styles.iosPicker}>
        <DateTimePicker
          value={value}
          mode={mode}
          display="compact"
          themeVariant="dark"
          accentColor={Palette.green}
          onChange={(_e: DateTimePickerEvent, d?: Date) => {
            if (d) onChange(d);
          }}
        />
      </View>
    );
  }
  return (
    <>
      <Pressable style={styles.pickerField} onPress={() => setShow(true)}>
        <Text style={styles.pickerText}>{mode === 'date' ? fmtDateLabel(value) : fmtHM(value)}</Text>
      </Pressable>
      {show && (
        <DateTimePicker
          value={value}
          mode={mode}
          display="default"
          onChange={(e: DateTimePickerEvent, d?: Date) => {
            setShow(false);
            if (e.type === 'set' && d) onChange(d);
          }}
        />
      )}
    </>
  );
}

function MicIcon() {
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24" fill="none" stroke={Palette.text} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
      <Path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <Path d="M12 19v4" />
      <Path d="M8 23h8" />
    </Svg>
  );
}

export function AddEventSheet({
  visible,
  onClose,
  initialDate,
  initialHour,
  initialTab = 'event',
  editEvent,
  editReminder,
  onVoiceAdd,
}: Props) {
  const { elements, signals, addEvent, updateEvent, deleteEvent } = useCalendar();
  const { categories, addReminder, updateReminder, deleteReminder } = useReminders();

  const isEditing = !!editEvent || !!editReminder;

  const [tab, setTab] = useState<Tab>(initialTab);
  const [title, setTitle] = useState('');
  const [date, setDate] = useState<Date>(() => initialDate ?? new Date());
  const [startAt, setStartAt] = useState<Date>(() => hoursToDate(initialDate ?? new Date(), 9));

  // Event-only
  const [eventTypeKey, setEventTypeKey] = useState<string>('');
  const [duration, setDuration] = useState(1);

  // Reminder-only
  const [categoryId, setCategoryId] = useState<string>('');
  const [endAt, setEndAt] = useState<Date>(() => hoursToDate(initialDate ?? new Date(), 10));
  const [recurrenceType, setRecurrenceType] = useState<ReminderRecurrence['type']>('once');
  const [customInterval, setCustomInterval] = useState(1);
  const [customUnit, setCustomUnit] = useState<NonNullable<ReminderRecurrence['customUnit']>>('days');
  const [endDateEnabled, setEndDateEnabled] = useState(false);
  const [endDate, setEndDate] = useState<Date>(() => initialDate ?? new Date());
  // Where an interval series stops. Minutes always have one (default: an hour
  // after the start); hours may run open-ended and re-arm on each foreground.
  const [untilEnabled, setUntilEnabled] = useState(false);
  const [untilAt, setUntilAt] = useState<Date>(() => new Date(Date.now() + 3_600_000));
  const [notifyKey, setNotifyKey] = useState(() => reminderNotifyDefault());
  const [tone, setTone] = useState<ReminderTone>('default');

  // Combined element + signal palette that drives an event's color + link id.
  const eventTypes = useMemo(
    () => [
      ...elements.map((e) => ({ key: `element:${e.id}`, kind: 'element' as const, id: e.id, color: e.color, name: e.name })),
      ...signals.map((s) => ({ key: `signal:${s.id}`, kind: 'signal' as const, id: s.id, color: s.color, name: s.name })),
    ],
    [elements, signals],
  );

  // Reset / prefill whenever the sheet opens.
  /* eslint-disable react-hooks/set-state-in-effect -- intentional reset-on-open of local form state */
  useEffect(() => {
    if (!visible) return;
    if (editEvent) {
      setTab('event');
      setTitle(editEvent.title);
      const d = parseISODate(editEvent.date);
      setDate(d);
      setStartAt(hoursToDate(d, editEvent.startTime));
      setDuration(editEvent.duration);
      setEventTypeKey(
        editEvent.elementId
          ? `element:${editEvent.elementId}`
          : editEvent.signalId
            ? `signal:${editEvent.signalId}`
            : (eventTypes[0]?.key ?? ''),
      );
    } else if (editReminder) {
      setTab('reminder');
      setTitle(editReminder.title);
      const d = parseISODate(editReminder.date);
      setDate(d);
      setStartAt(hmToDate(d, editReminder.startTime));
      setEndAt(hmToDate(d, editReminder.endTime ?? '10:00'));
      setCategoryId(editReminder.categoryId ?? categories[0]?.id ?? '');
      setRecurrenceType(editReminder.recurrence?.type ?? 'once');
      setCustomInterval(editReminder.recurrence?.customInterval ?? 1);
      setCustomUnit(editReminder.recurrence?.customUnit ?? 'days');
      const storedUntil = editReminder.recurrence?.until ? new Date(editReminder.recurrence.until) : null;
      const validUntil = storedUntil && !Number.isNaN(storedUntil.getTime()) ? storedUntil : null;
      setUntilEnabled(!!validUntil);
      setUntilAt(validUntil ?? new Date(hmToDate(d, editReminder.startTime).getTime() + 3_600_000));
      setEndDateEnabled(!!editReminder.endDate);
      setEndDate(editReminder.endDate ? parseISODate(editReminder.endDate) : d);
      setNotifyKey(presetKeyOf(editReminder.notifications?.[0]));
      setTone(editReminder.tone ?? 'default');
    } else {
      const base = initialDate ?? new Date();
      // Tapping an hour on the day pyramid lands here: start on that hour rather
      // than on the next half-hour from now.
      const start = initialHour != null ? hoursToDate(base, initialHour) : defaultStart(base);
      setTab(initialTab);
      setTitle('');
      setDate(base);
      setStartAt(start);
      setEndAt(new Date(start.getTime() + 60 * 60_000));
      setDuration(1);
      setEventTypeKey(eventTypes[0]?.key ?? '');
      setCategoryId(categories[0]?.id ?? '');
      setRecurrenceType('once');
      setCustomInterval(1);
      setCustomUnit('days');
      setUntilEnabled(false);
      setUntilAt(new Date(start.getTime() + 3_600_000));
      setEndDateEnabled(false);
      setEndDate(base);
      setNotifyKey(reminderNotifyDefault());
      setTone('default');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, editEvent, editReminder, initialHour]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const canCreate = title.trim().length > 0;

  // An interval cadence fans out as dated alerts, so the sheet shows exactly
  // how many before anything is scheduled. Count from NOW, the way the
  // scheduler walks, so the number shown is the number that lands.
  const isInterval =
    tab === 'reminder' && recurrenceType === 'custom' && (customUnit === 'minutes' || customUnit === 'hours');
  const intervalMinutes = Math.max(1, customInterval) * (customUnit === 'hours' ? 60 : 1);
  const untilActive = isInterval && (customUnit === 'minutes' || untilEnabled);
  const seriesStart = hmToDate(date, fmtHM(startAt));
  const effectiveUntil = (() => {
    if (!untilActive) return null;
    const u = hmToDate(date, fmtHM(untilAt));
    return u.getTime() > seriesStart.getTime() ? u : new Date(u.getTime() + 86_400_000);
  })();
  const fireCount = isInterval ? intervalOccurrenceCount(seriesStart, intervalMinutes, effectiveUntil, new Date()) : null;
  const untilIsTomorrow = !!effectiveUntil && toISODate(effectiveUntil) !== toISODate(date);

  const activeTypes = tab === 'event' ? eventTypes : categories.map((c) => ({ key: c.id, id: c.id, color: c.color, name: c.name }));
  const selectedTypeKey = tab === 'event' ? eventTypeKey : categoryId;
  const selectType = (key: string) => (tab === 'event' ? setEventTypeKey(key) : setCategoryId(key));

  const submit = () => {
    if (!canCreate) return;

    if (tab === 'event') {
      const t = eventTypes.find((x) => x.key === eventTypeKey);
      const fields = {
        title: title.trim(),
        date: toISODate(date),
        startTime: dateToHoursDecimal(startAt),
        duration,
        color: t?.color ?? Palette.green,
        elementId: t?.kind === 'element' ? t.id : undefined,
        signalId: t?.kind === 'signal' ? t.id : undefined,
      };
      if (editEvent) {
        updateEvent(editEvent.id, fields);
        // Cancel the previous alarm BEFORE rescheduling so edits never stack
        // duplicate notifications; then persist the new id for the next edit/delete.
        const prevNotificationId = editEvent.notificationId;
        void (async () => {
          await cancelNotification(prevNotificationId);
          const nid = await scheduleEventReminder({ ...editEvent, ...fields });
          updateEvent(editEvent.id, { notificationId: nid ?? undefined });
        })();
      } else {
        const created = addEvent({ ...fields, source: 'manual' });
        void scheduleEventReminder(created).then((nid) => {
          if (nid) updateEvent(created.id, { notificationId: nid });
        });
      }
    } else {
      const recurrence: ReminderRecurrence = { type: recurrenceType };
      if (recurrenceType === 'custom') {
        recurrence.customInterval = customInterval;
        recurrence.customUnit = customUnit;
        if (effectiveUntil) recurrence.until = effectiveUntil.toISOString();
      }
      const notif = presetValue(notifyKey);
      // What was picked here is what the next reminder starts with.
      setReminderNotifyDefault(notifyKey);
      const fields = {
        title: title.trim(),
        date: toISODate(date),
        startTime: fmtHM(startAt),
        endTime: fmtHM(endAt),
        endDate: recurrenceType !== 'once' && endDateEnabled ? toISODate(endDate) : undefined,
        categoryId: categoryId || undefined,
        recurrence,
        notifications: [notif],
        tone: tone === 'default' ? undefined : tone,
      };
      const commit = () => {
        if (editReminder) {
          updateReminder(editReminder.id, fields);
          // Cancel-then-reschedule: without this every edit of a (possibly
          // repeating) reminder left the old iOS notification firing forever.
          const prevNotificationId = editReminder.notificationId;
          void (async () => {
            await cancelNotification(prevNotificationId);
            const nid = await scheduleReminderNotification({ ...editReminder, ...fields });
            updateReminder(editReminder.id, { notificationId: nid ?? undefined });
          })();
        } else {
          const created = addReminder(fields);
          void scheduleReminderNotification(created).then((nid) => {
            if (nid) updateReminder(created.id, { notificationId: nid });
          });
        }
        onClose();
      };
      // A big series asks first: 116 alerts is a decision, not a side effect.
      // Cancel simply returns to the sheet with everything still filled in.
      if (fireCount !== null && Number.isFinite(fireCount) && fireCount > CONFIRM_FIRES_ABOVE && effectiveUntil) {
        Alert.alert(
          `Set ${fireCount} alerts?`,
          `That is one every ${customInterval} ${customUnit === 'hours' ? 'h' : 'min'} until ${fmtHM(effectiveUntil)}${untilIsTomorrow ? ' tomorrow' : ''}.`,
          [
            { text: 'Cancel', style: 'cancel' },
            { text: `Set ${fireCount} alerts`, onPress: commit },
          ],
        );
        return;
      }
      commit();
      return;
    }
    onClose();
  };

  const confirmDelete = () => {
    const name = editEvent?.title ?? editReminder?.title ?? '';
    Alert.alert('Delete', `Delete “${name}”?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          if (editEvent) deleteEvent(editEvent.id);
          else if (editReminder) deleteReminder(editReminder.id);
          onClose();
        },
      },
    ]);
  };

  const isReminder = tab === 'reminder';

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      {/* RN Modals don't resize with the keyboard (the TestFlight web viewport did), so
          without this the auto-focused title keeps the bottom-anchored sheet buried under
          the keyboard — the sheet "populates too low". Padding lifts it to the keyboard top. */}
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <Pressable style={styles.backdrop} onPress={onClose} accessible={false}>
          {/* accessible={false}: this Pressable exists only to swallow taps so
              they don't reach the dismissing backdrop. Left as an accessibility
              element it merges the entire sheet into one blob — VoiceOver reads
              "New, Event, Reminder, Title, Event Title, …" as a single label and
              cannot reach the title field or the create button at all. */}
          <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()} accessible={false}>
            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            {/* Header — the ✕ is the exit. Before it existed the only ways out
                were a sliver of backdrop above the keyboard, or filling in a
                title and pressing Create. */}
            <SheetHeader
              title={isEditing ? 'Edit' : 'New'}
              titleStyle={styles.header}
              onClose={onClose}
              right={
                !isEditing && onVoiceAdd ? (
                  <Pressable onPress={onVoiceAdd} style={styles.micBtn} hitSlop={8} accessibilityLabel="Use AI Voice">
                    <MicIcon />
                  </Pressable>
                ) : null
              }
            />

            {/* Tabs (hidden while editing a specific item) */}
            {!isEditing ? (
              <View style={styles.tabs}>
                {(['event', 'reminder'] as Tab[]).map((t) => (
                  <Pressable
                    key={t}
                    onPress={() => setTab(t)}
                    style={[styles.tab, tab === t ? styles.tabActive : styles.tabInactive]}>
                    <Text style={[styles.tabText, tab === t ? styles.tabTextActive : styles.tabTextInactive]}>
                      {t === 'event' ? 'Event' : 'Reminder'}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}

            {/* Title */}
            <Text style={styles.label}>Title</Text>
            <TextInput
              testID="event-title"
              value={title}
              onChangeText={setTitle}
              placeholder={isReminder ? 'Reminder Title' : 'Event Title'}
              placeholderTextColor={Palette.textMuted}
              style={styles.input}
              autoFocus={!isEditing}
            />

            {/* Type / color palette */}
            <Text style={styles.label}>Type</Text>
            <View style={styles.swatchRow}>
              {activeTypes.map((item) => {
                const selected = selectedTypeKey === item.key;
                return (
                  <View key={item.key} style={styles.swatchCol}>
                    <Pressable
                      onPress={() => selectType(item.key)}
                      style={[styles.swatchWrap, selected && styles.swatchActive]}
                      hitSlop={4}>
                      <View style={[styles.swatch, { backgroundColor: item.color }]} />
                    </Pressable>
                    {selected ? (
                      <Text style={styles.swatchName} numberOfLines={1}>
                        {item.name}
                      </Text>
                    ) : null}
                  </View>
                );
              })}
              {activeTypes.length === 0 ? (
                <Text style={styles.emptyTypes}>No {isReminder ? 'categories' : 'elements'} found.</Text>
              ) : null}
            </View>

            {/* Date + time */}
            <View style={styles.fieldRow}>
              <View style={styles.field}>
                <Text style={styles.label}>Start Time</Text>
                <PickerField value={startAt} mode="time" onChange={setStartAt} />
              </View>
              {isReminder ? (
                <View style={styles.field}>
                  <Text style={styles.label}>End Time</Text>
                  <PickerField value={endAt} mode="time" onChange={setEndAt} />
                </View>
              ) : (
                <View style={styles.field}>
                  <Text style={styles.label}>Hours</Text>
                  <View style={styles.stepper}>
                    <Pressable onPress={() => setDuration((d) => Math.max(0.5, +(d - 0.5).toFixed(2)))} hitSlop={8}>
                      <Text style={styles.stepBtn}>−</Text>
                    </Pressable>
                    <Text style={styles.stepVal}>{duration}</Text>
                    <Pressable onPress={() => setDuration((d) => Math.min(24, +(d + 0.5).toFixed(2)))} hitSlop={8}>
                      <Text style={styles.stepBtn}>+</Text>
                    </Pressable>
                  </View>
                </View>
              )}
              <View style={styles.field}>
                <Text style={styles.label}>Date</Text>
                <PickerField value={date} mode="date" onChange={setDate} />
              </View>
            </View>

            {/* Recurrence (reminder only) */}
            {isReminder ? (
              <>
                <Text style={styles.label}>Repeat</Text>
                <View style={styles.pillWrap}>
                  {RECURRENCE_OPTIONS.map((opt) => {
                    const active = recurrenceType === opt.value;
                    return (
                      <Pressable
                        key={opt.value}
                        onPress={() => setRecurrenceType(opt.value)}
                        style={[styles.pill, active ? styles.pillActive : styles.pillInactive]}>
                        <Text style={[styles.pillText, active ? styles.pillTextActive : styles.pillTextInactive]}>
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                {recurrenceType === 'custom' ? (
                  <View style={styles.customRow}>
                    <Text style={styles.customEvery}>Every</Text>
                    <TextInput
                      value={String(customInterval)}
                      onChangeText={(v) => setCustomInterval(Math.max(1, parseInt(v, 10) || 1))}
                      keyboardType="number-pad"
                      style={styles.customInput}
                    />
                    <View style={styles.unitPills}>
                      {CUSTOM_UNITS.map((u) => {
                        const active = customUnit === u;
                        return (
                          <Pressable
                            key={u}
                            onPress={() => u && setCustomUnit(u)}
                            style={[styles.pill, active ? styles.pillActive : styles.pillInactive]}>
                            <Text style={[styles.pillText, active ? styles.pillTextActive : styles.pillTextInactive]}>
                              {u}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                ) : null}

                {/* Where an interval series ends, and how many alerts that is. */}
                {isInterval ? (
                  <View>
                    <Text style={styles.label}>Ends</Text>
                    {untilActive ? (
                      <View style={styles.fieldRow}>
                        <View style={styles.field}>
                          <PickerField value={untilAt} mode="time" onChange={setUntilAt} />
                        </View>
                        {customUnit === 'hours' ? (
                          <Pressable onPress={() => setUntilEnabled(false)} hitSlop={6} style={styles.linkBtn}>
                            <Text style={styles.link}>No end</Text>
                          </Pressable>
                        ) : null}
                      </View>
                    ) : (
                      <Pressable onPress={() => setUntilEnabled(true)} hitSlop={6} style={styles.linkBtn}>
                        <Text style={styles.link}>Set an end time</Text>
                      </Pressable>
                    )}
                    <Text style={styles.hint}>
                      {fireCount === null || fireCount === Infinity || !effectiveUntil
                        ? 'Repeats until you delete it. Skeypr keeps the next 48 alerts scheduled.'
                        : `${fireCount} alert${fireCount === 1 ? '' : 's'} until ${fmtHM(effectiveUntil)}${untilIsTomorrow ? ' tomorrow' : ''}${
                            fireCount > 48 ? ' · 48 at a time, topped up whenever you open the app' : ''
                          }`}
                    </Text>
                  </View>
                ) : null}

                {/* Tone — which sound the alert plays. 'Alarm' is the loud urgent one. */}
                <Text style={styles.label}>Tone</Text>
                <View style={styles.pillWrap}>
                  {TONE_OPTIONS.map((opt) => {
                    const active = tone === opt.value;
                    return (
                      <Pressable
                        key={opt.value}
                        onPress={() => setTone(opt.value)}
                        style={[styles.pill, active ? styles.pillActive : styles.pillInactive]}>
                        <Text style={[styles.pillText, active ? styles.pillTextActive : styles.pillTextInactive]}>
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                {recurrenceType !== 'once' ? (
                  <>
                    <Pressable style={styles.toggleRow} onPress={() => setEndDateEnabled((v) => !v)} hitSlop={4}>
                      <View style={[styles.checkbox, endDateEnabled && styles.checkboxOn]}>
                        {endDateEnabled ? <Text style={styles.checkMark}>✓</Text> : null}
                      </View>
                      <Text style={styles.label}>End Date (optional)</Text>
                    </Pressable>
                    {endDateEnabled ? <PickerField value={endDate} mode="date" onChange={setEndDate} /> : null}
                  </>
                ) : null}

                <Text style={styles.label}>Notify</Text>
                <View style={styles.pillWrap}>
                  {REMINDER_PRESETS.map((opt) => {
                    const active = notifyKey === opt.key;
                    return (
                      <Pressable
                        key={opt.key}
                        onPress={() => setNotifyKey(opt.key)}
                        style={[styles.pill, active ? styles.pillActive : styles.pillInactive]}>
                        <Text style={[styles.pillText, active ? styles.pillTextActive : styles.pillTextInactive]}>
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </>
            ) : null}

            {/* Create / Save */}
            <Pressable
              onPress={submit}
              disabled={!canCreate}
              style={[styles.create, !canCreate && styles.createDisabled]}>
              <Text style={[styles.createText, !canCreate && styles.createTextDisabled]}>
                {isEditing ? 'Save Changes' : `Create ${isReminder ? 'Reminder' : 'Event'}`}
              </Text>
            </Pressable>

              {isEditing ? (
                <Pressable onPress={confirmDelete} style={styles.delete} hitSlop={6}>
                  <Text style={styles.deleteText}>Delete {editReminder ? 'Reminder' : 'Event'}</Text>
                </Pressable>
              ) : null}
            </ScrollView>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: Palette.surface0,
    borderTopLeftRadius: 32,
    borderTopRightRadius: 32,
    padding: 24,
    paddingBottom: 36,
    maxHeight: '88%',
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 },
  header: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 24 },
  micBtn: { padding: 8, borderRadius: 999, backgroundColor: Palette.ink08 },

  tabs: { flexDirection: 'row', gap: 12, marginBottom: 18 },
  tab: { flex: 1, paddingVertical: 12, borderRadius: 16, alignItems: 'center' },
  tabActive: { backgroundColor: '#008000' },
  tabInactive: { backgroundColor: Palette.surface3 },
  tabText: { fontFamily: Fonts.serif, fontSize: Type.body },
  tabTextActive: { color: Palette.onAccent },
  tabTextInactive: { color: Palette.ink60 },

  label: { fontFamily: Fonts.serif, color: Palette.ink40, fontSize: Type.caption, marginTop: 14, marginBottom: 6, marginLeft: 4 },
  input: {
    backgroundColor: Palette.surface3,
    borderRadius: 16,
    padding: 16,
    color: Palette.text,
    fontFamily: Fonts.serif,
    fontSize: Type.cardTitle,
  },

  swatchRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start' },
  swatchCol: { alignItems: 'center', width: 40 },
  swatchWrap: { padding: 2, borderRadius: 999, borderWidth: 2, borderColor: 'transparent' },
  swatchActive: { borderColor: Palette.text },
  swatch: { width: 32, height: 32, borderRadius: 16 },
  swatchName: { fontFamily: Fonts.serif, color: Palette.text, fontSize: 10, marginTop: 4, textAlign: 'center' },
  emptyTypes: { fontFamily: Fonts.serif, color: Palette.ink25, fontSize: Type.body, fontStyle: 'italic' },

  fieldRow: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  field: { flex: 1 },
  iosPicker: { alignItems: 'flex-start' },
  pickerField: { backgroundColor: Palette.surface3, borderRadius: 16, paddingVertical: 12, paddingHorizontal: 10, alignItems: 'center' },
  pickerText: { color: Palette.text, fontFamily: Fonts.serif, fontSize: Type.body },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: Palette.surface3,
    borderRadius: 16,
    paddingHorizontal: 8,
    paddingVertical: 10,
  },
  stepBtn: { color: Palette.text, fontSize: 22, fontFamily: Fonts.serifBold, paddingHorizontal: 4 },
  stepVal: { color: Palette.text, fontFamily: Fonts.serif, fontSize: Type.body },

  pillWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  pill: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999 },
  pillActive: { backgroundColor: '#008000' },
  pillInactive: { backgroundColor: Palette.surface3 },
  pillText: { fontFamily: Fonts.serif, fontSize: 11 },
  pillTextActive: { color: Palette.onAccent },
  pillTextInactive: { color: Palette.ink60 },

  customRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10, flexWrap: 'wrap' },
  customEvery: { fontFamily: Fonts.serif, color: Palette.ink60, fontSize: Type.caption },
  customInput: {
    width: 56,
    backgroundColor: Palette.surface3,
    borderRadius: 12,
    paddingVertical: 8,
    color: Palette.text,
    fontFamily: Fonts.serif,
    fontSize: Type.body,
    textAlign: 'center',
  },
  unitPills: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  hint: { fontFamily: Fonts.serif, color: Palette.ink50, fontSize: Type.caption, marginTop: 8, marginLeft: 4, lineHeight: 16 },
  linkBtn: { paddingVertical: 12, paddingHorizontal: 4, justifyContent: 'center' },
  link: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, textDecorationLine: 'underline' },

  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  checkbox: { width: 20, height: 20, borderRadius: 6, borderWidth: 2, borderColor: Palette.ink40, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  checkboxOn: { backgroundColor: Palette.green, borderColor: Palette.green },
  checkMark: { color: Palette.text, fontSize: 12, fontFamily: Fonts.serifBold },

  create: {
    backgroundColor: '#008000',
    borderRadius: 20,
    paddingVertical: 16,
    alignItems: 'center',
    marginTop: 22,
  },
  createDisabled: { backgroundColor: Palette.surface3 },
  createText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 16 },
  createTextDisabled: { color: 'rgba(255,255,255,0.2)' },
  delete: { alignItems: 'center', paddingVertical: 14, marginTop: 2 },
  deleteText: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: Type.body },
});
