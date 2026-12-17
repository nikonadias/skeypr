import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';
import Svg, { Path, Polyline } from 'react-native-svg';

import { firstOccurrenceInRange, parseDayKey } from '@/lib/reminderOccurrences';
import { eventIsUpcoming } from '@/lib/upcoming';
import { monthShort } from '@/lib/translations';
import { rollFeedback, selectionFeedback, tapFeedback } from '@/services/haptics';
import type { CalendarEvent, Reminder } from '@/lib/types';
import { UserString } from '@/state/UserTextContext';
import { useCalendar } from '@/state/CalendarContext';
import { useLanguage } from '@/state/LanguageContext';
import { useReminders } from '@/state/RemindersContext';
import { Fonts, Palette } from '@/theme/skeypr';

interface RemindersBarProps {
  viewMode: 'daily' | 'weekly';
  date: Date;
  onEventPress?: (event: CalendarEvent) => void;
  onReminderPress?: (reminder: Reminder) => void;
  /**
   * The day view's slim form: one line with what is next and a reminders
   * count; tapping the count opens the full two-column panel. It gives the
   * pyramid the height the panel used to take, without hiding anything.
   */
  compact?: boolean;
}

/** Local yyyy-mm-dd for a Date (avoids UTC shift from toISOString). */
function toKey(d: Date): string {
  const y = d.getFullYear();
  const m = `${d.getMonth() + 1}`.padStart(2, '0');
  const day = `${d.getDate()}`.padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Normalize a stored ISO/date string to its yyyy-mm-dd prefix. */
function dayKey(iso: string): string {
  return iso.slice(0, 10);
}

function formatDate(dateStr: string, lang: 'en' | 'es'): string {
  const d = parseDayKey(dayKey(dateStr));
  return `${monthShort(lang, d.getMonth())} ${d.getDate()}`;
}

export function formatEventTime(startTime: number): string {
  const h = Math.floor(startTime);
  const m = Math.round((startTime % 1) * 60);
  const period = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 || 12;
  return `${hour12}:${m.toString().padStart(2, '0')} ${period}`;
}

function RepeatGlyph() {
  return (
    <Svg width={10} height={10} viewBox="0 0 24 24" fill="none" stroke={Palette.text} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" opacity={0.6}>
      <Polyline points="17 1 21 5 17 9" />
      <Path d="M3 11V9a4 4 0 0 1 4-4h14" />
      <Polyline points="7 23 3 19 7 15" />
      <Path d="M21 13v2a4 4 0 0 1-4 4H3" />
    </Svg>
  );
}

function CheckGlyph() {
  return (
    <Svg width={8} height={8} viewBox="0 0 24 24" fill={Palette.text}>
      <Path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" />
    </Svg>
  );
}

export default function RemindersBar({ viewMode, date, onEventPress, onReminderPress, compact = false }: RemindersBarProps) {
  const [expanded, setExpanded] = useState(false);
  const { events } = useCalendar();
  const { reminders, categories, toggleComplete } = useReminders();
  const { lang, t } = useLanguage();

  // Build the [start, end] inclusive key range for the current filter.
  const todayKey = toKey(date);
  let startKey: string;
  let endKey: string;
  if (viewMode === 'daily') {
    const tomorrow = new Date(date);
    tomorrow.setDate(tomorrow.getDate() + 1);
    startKey = todayKey;
    endKey = toKey(tomorrow);
  } else {
    const d = new Date(date);
    const start = new Date(d);
    start.setDate(d.getDate() - d.getDay()); // Sunday
    const end = new Date(start);
    end.setDate(start.getDate() + 6); // Saturday
    startKey = toKey(start);
    endKey = toKey(end);
  }

  // The week list is upcoming only (eventIsUpcoming); what has passed stays on
  // the wheel. The day view keeps the whole day, it is the day's record.
  const nowForList = new Date();
  const filteredEvents = events
    .filter((e) => {
      const k = dayKey(e.date);
      if (viewMode === 'daily') return k === todayKey;
      return k >= startKey && k <= endKey && eventIsUpcoming(e, nowForList);
    })
    .sort((a, b) => {
      const ka = dayKey(a.date);
      const kb = dayKey(b.date);
      if (ka !== kb) return ka < kb ? -1 : 1;
      return a.startTime - b.startTime;
    });

  // Recurrence-aware: repeating reminders surface in every day/week they occur,
  // shown under this range's occurrence date rather than their creation date.
  const filteredReminders = reminders
    .map((r) => ({
      reminder: r,
      occKey: firstOccurrenceInRange(r, parseDayKey(startKey), parseDayKey(endKey)),
    }))
    .filter((x): x is { reminder: Reminder; occKey: string } => x.occKey !== null)
    .sort((a, b) => {
      if (a.occKey !== b.occKey) return a.occKey < b.occKey ? -1 : 1;
      const at = a.reminder.startTime;
      const bt = b.reminder.startTime;
      if (at && bt) return at < bt ? -1 : 1;
      return 0;
    });

  const categoryColor = (categoryId?: string) => {
    if (!categoryId) return '#666666';
    return categories.find((c) => c.id === categoryId)?.color ?? '#666666';
  };

  if (compact && !expanded) {
    // What is next: on today, events not yet over; on any other day, its first ones.
    const now = new Date();
    const hourNow = now.getHours() + now.getMinutes() / 60;
    const isToday = toKey(now) === todayKey;
    const next = filteredEvents.filter((e) => !isToday || e.startTime + e.duration > hourNow).slice(0, 2);
    const open = filteredReminders.filter((x) => !x.reminder.completed).length;
    return (
      <View style={[styles.container, styles.compact]} testID="day-next">
        <View style={styles.nextRow}>
          <Text style={styles.nextLabel}>{t(isToday ? 'day.next' : 'day.first')}</Text>
          {next.length === 0 ? (
            <Text style={styles.empty}>{t(isToday ? 'day.nothingNext' : 'calendar.noEvents')}</Text>
          ) : (
            next.map((e) => (
              <Pressable
                key={e.id}
                onPress={() => {
                  tapFeedback();
                  onEventPress?.(e);
                }}
                hitSlop={6}
                style={styles.nextItem}>
                <View style={[styles.nextSwatch, { backgroundColor: e.color }]} />
                <Text style={styles.nextTitle} numberOfLines={1}>
                  <UserString text={e.title} /> <Text style={styles.nextTime}>{formatEventTime(e.startTime)}</Text>
                </Text>
              </Pressable>
            ))
          )}
        </View>
        <Pressable
          onPress={() => {
            selectionFeedback();
            setExpanded(true);
          }}
          hitSlop={6}
          accessibilityRole="button"
          style={styles.chip}>
          <Text style={styles.chipText}>
            {open === 0 ? t('day.noReminders') : open === 1 ? t('day.oneReminder') : t('day.reminders').replace('{n}', String(open))} ›
          </Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {compact ? (
        <Pressable
          onPress={() => {
            selectionFeedback();
            setExpanded(false);
          }}
          hitSlop={6}
          accessibilityRole="button"
          style={styles.collapse}>
          <Text style={styles.chipText}>{t('day.less')}</Text>
        </Pressable>
      ) : null}
      <View style={styles.columns}>
        {/* Events — left */}
        <View style={[styles.column, styles.leftColumn]}>
          <Text style={styles.header}>{t('calendar.events')}</Text>
          <ScrollView style={styles.list} contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false}>
            {filteredEvents.length === 0 ? (
              <Text style={styles.empty}>{t('calendar.noEvents')}</Text>
            ) : (
              filteredEvents.map((event) => (
                <View
                  key={event.id}
                  onStartShouldSetResponder={() => true}
                  onResponderRelease={() => {
                    tapFeedback();
                    onEventPress?.(event);
                  }}
                  style={[styles.card, { borderLeftColor: event.color, borderLeftWidth: 2 }]}>
                  <Text style={styles.eventTitle} numberOfLines={1}>
                    <UserString text={event.title} />
                  </Text>
                  <Text style={styles.eventTime} numberOfLines={1}>
                    {dayKey(event.date) !== todayKey ? `${formatDate(event.date, lang)} • ` : ''}
                    {formatEventTime(event.startTime)}
                  </Text>
                </View>
              ))
            )}
          </ScrollView>
        </View>

        {/* Reminders — right */}
        <View style={styles.column}>
          <Text style={styles.header}>{t('calendar.reminders')}</Text>
          <ScrollView style={styles.list} contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false}>
            {filteredReminders.length === 0 ? (
              <Text style={styles.empty}>{t('calendar.noReminders')}</Text>
            ) : (
              filteredReminders.map(({ reminder }) => {
                const repeats = reminder.recurrence && reminder.recurrence.type !== 'once';
                return (
                  <View
                    key={reminder.id}
                    onStartShouldSetResponder={() => true}
                    onResponderRelease={() => {
                      tapFeedback();
                      onReminderPress?.(reminder);
                    }}
                    style={[
                      styles.card,
                      styles.reminderCard,
                      { borderLeftColor: categoryColor(reminder.categoryId), borderLeftWidth: 2 },
                      reminder.completed && styles.completed,
                    ]}>
                    <View
                      onStartShouldSetResponder={() => true}
                      onResponderRelease={() => {
                        // Finishing something earns the weightier feel; taking
                        // the tick back is a correction, not an achievement.
                        if (reminder.completed) selectionFeedback();
                        else rollFeedback('complete');
                        toggleComplete(reminder.id);
                      }}
                      onResponderTerminationRequest={() => false}
                      style={[styles.checkbox, reminder.completed && styles.checkboxChecked]}>
                      {reminder.completed ? <CheckGlyph /> : null}
                    </View>
                    <View style={styles.reminderTextWrap}>
                      <Text
                        style={[styles.reminderTitle, reminder.completed && styles.reminderTitleDone]}
                        numberOfLines={1}>
                        <UserString text={reminder.title} />
                      </Text>
                      {repeats ? <RepeatGlyph /> : null}
                    </View>
                  </View>
                );
              })
            )}
          </ScrollView>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  compact: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10 },
  nextRow: { flex: 1, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 12, rowGap: 4 },
  nextLabel: { fontFamily: Fonts.serifBold, color: Palette.textDim, fontSize: 13 },
  nextItem: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' },
  nextSwatch: { width: 8, height: 8, borderRadius: 4 },
  nextTitle: { fontFamily: Fonts.serif, color: Palette.text, fontSize: 14, flexShrink: 1 },
  nextTime: { color: Palette.textDim, fontSize: 12 },
  chip: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: 12, backgroundColor: Palette.surface1 },
  chipText: { fontFamily: Fonts.serif, color: Palette.text, fontSize: 13 },
  collapse: { alignSelf: 'flex-end', paddingTop: 8, paddingBottom: 2 },
  container: {
    width: '100%',
    backgroundColor: Palette.surface00,
    borderTopWidth: 1,
    borderTopColor: Palette.ink10,
    borderTopRightRadius: 12,
    borderBottomRightRadius: 12,
    paddingHorizontal: 16,
    paddingTop: 12,
    // Reserve room for the calendar route's floating bottom controls (LiveClock +
    // M/W/D/L segment, absolute bottom:30) so they never cover list content.
    paddingBottom: 84,
  },
  columns: { flexDirection: 'row', gap: 16 },
  column: { flex: 1, minWidth: 0 },
  leftColumn: {
    borderRightWidth: 1,
    borderRightColor: Palette.ink10,
    paddingRight: 8,
  },
  header: {
    fontFamily: Fonts.serif,
    fontSize: 14,
    color: Palette.text,
    textAlign: 'center',
    marginBottom: 12,
  },
  list: { maxHeight: 180 },
  listContent: { gap: 8 },
  empty: {
    fontSize: 11,
    color: Palette.ink40,
    fontStyle: 'italic',
    textAlign: 'center',
  },
  card: {
    backgroundColor: Palette.ink10,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  reminderCard: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  completed: { backgroundColor: Palette.ink05, opacity: 0.5 },
  eventTitle: { fontSize: 12, color: Palette.text, fontFamily: Fonts.serif },
  eventTime: { fontSize: 10, color: Palette.ink50, marginTop: 2 },
  checkbox: {
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: Palette.ink30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxChecked: { backgroundColor: Palette.green, borderColor: Palette.green },
  reminderTextWrap: { flexDirection: 'row', alignItems: 'center', gap: 4, flex: 1, minWidth: 0 },
  reminderTitle: { fontSize: 12, color: Palette.text, fontFamily: Fonts.serif, flexShrink: 1 },
  reminderTitleDone: { color: Palette.ink40, textDecorationLine: 'line-through' },
});
