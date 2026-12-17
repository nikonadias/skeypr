import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';
import Svg, { Path, Polyline } from 'react-native-svg';

import { Screen, ScreenTitle } from '@/components/Screen';
import { getWeekDays, getWeekEnd, getWeekStart, isSameDay } from '@/lib/calendarUtils';
import { firstOccurrenceInRange } from '@/lib/reminderOccurrences';
import { dayName, monthShort, weekRange, type Language } from '@/lib/translations';
import type { CalendarEvent, Reminder } from '@/lib/types';
import { UserString } from '@/state/UserTextContext';
import { useCalendar } from '@/state/CalendarContext';
import { useLanguage } from '@/state/LanguageContext';
import { useReminders } from '@/state/RemindersContext';
import { Fonts, Palette, Type } from '@/theme/skeypr';

const CARD_BG = Palette.surface0;
const DEFAULT_CATEGORY = '#808080';

type EventsViewProps = {
  /** The focused date — the list shows this date's week. */
  date?: Date;
  /** Wired to open the event detail modal (owned by another agent). */
  onEventClick?: (id: string) => void;
  /** Wired to open the reminder detail modal (owned by another agent). */
  onReminderClick?: (reminder: Reminder) => void;
};

/** Parse the date-only portion of an ISO string into a local Date (no TZ drift). */
function parseLocalDate(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

/** "JUN 5" / "JUN 5" — compact localized month + day. */
function formatDate(iso: string, lang: Language): string {
  const d = parseLocalDate(iso);
  return `${monthShort(lang, d.getMonth())} ${d.getDate()}`;
}

/** "Thursday, JUN 5" / "jueves, JUN 5" — day headers in the to-do list (style uppercases them). */
function formatDayHeader(d: Date, lang: Language): string {
  return `${dayName(lang, d.getDay())}, ${monthShort(lang, d.getMonth())} ${d.getDate()}`;
}

/** 6.75 -> "6:45 AM" */
function formatEventTime(startTime: number): string {
  const hour24 = Math.floor(startTime);
  const minutes = Math.floor((startTime % 1) * 60);
  const hour12 = hour24 % 12 || 12;
  const ampm = hour24 >= 12 ? 'PM' : 'AM';
  return `${hour12}:${String(minutes).padStart(2, '0')} ${ampm}`;
}

/** "13:30" -> "1:30 PM" */
function formatClock(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  const hour12 = h % 12 || 12;
  const ampm = h >= 12 ? 'PM' : 'AM';
  return `${hour12}:${String(m || 0).padStart(2, '0')} ${ampm}`;
}

/** The little "repeats" glyph shown on recurring reminders. */
function RepeatIcon() {
  return (
    <Svg width={10} height={10} viewBox="0 0 24 24" fill="none" stroke={Palette.text} strokeWidth={2}
      strokeLinecap="round" strokeLinejoin="round" opacity={0.6}>
      <Polyline points="17 1 21 5 17 9" />
      <Path d="M3 11V9a4 4 0 0 1 4-4h14" />
      <Polyline points="7 23 3 19 7 15" />
      <Path d="M21 13v2a4 4 0 0 1-4 4H3" />
    </Svg>
  );
}

/** One checkable row in the to-do list (event or reminder). */
type Todo = {
  key: string;
  title: string;
  timeLabel: string;
  color: string;
  done: boolean;
  date: Date;
  sortKey: number;
  onToggle: () => void;
  onOpen?: () => void;
};

export function EventsView({ date, onEventClick, onReminderClick }: EventsViewProps = {}) {
  const { events, updateEvent } = useCalendar();
  const { reminders, categories, toggleComplete } = useReminders();
  const { lang, t } = useLanguage();
  const [mode, setMode] = useState<'agenda' | 'todo'>('agenda');

  const day = useMemo(() => date ?? new Date(), [date]);
  const weekStart = useMemo(() => getWeekStart(day), [day]);
  const weekEnd = useMemo(() => getWeekEnd(day), [day]);
  const weekDays = useMemo(() => getWeekDays(weekStart), [weekStart]);
  const range = weekRange(lang, weekStart, weekEnd);

  const weekEvents = useMemo(() => {
    const inWeek = (iso: string) => {
      const d = parseLocalDate(iso);
      return d >= weekStart && d <= weekEnd;
    };
    return [...events]
      .filter((e) => inWeek(e.date))
      .sort((a, b) => {
        const d = parseLocalDate(a.date).getTime() - parseLocalDate(b.date).getTime();
        return d !== 0 ? d : a.startTime - b.startTime;
      });
  }, [events, weekStart, weekEnd]);

  // Recurrence-aware: a monthly/weekly reminder appears in EVERY week it occurs,
  // placed under its occurrence date for this week (not its creation date).
  const weekReminders = useMemo(() => {
    return reminders
      .map((r) => ({ reminder: r, occKey: firstOccurrenceInRange(r, weekStart, weekEnd) }))
      .filter((x): x is { reminder: Reminder; occKey: string } => x.occKey !== null)
      .sort((a, b) => a.occKey.localeCompare(b.occKey));
  }, [reminders, weekStart, weekEnd]);

  const categoryColor = (categoryId?: string): string => {
    if (!categoryId) return DEFAULT_CATEGORY;
    return categories.find((c) => c.id === categoryId)?.color ?? DEFAULT_CATEGORY;
  };

  // ---- To-do mode: everything in the week as one checkable list, grouped by day ----
  const todosByDay = useMemo(() => {
    const eventTodos: Todo[] = weekEvents.map((e: CalendarEvent) => ({
      key: `e_${e.id}`,
      title: e.title,
      timeLabel: formatEventTime(e.startTime),
      color: e.color,
      done: !!e.completed,
      date: parseLocalDate(e.date),
      sortKey: e.startTime,
      onToggle: () => updateEvent(e.id, { completed: !e.completed }),
      onOpen: () => onEventClick?.(e.id),
    }));
    const reminderTodos: Todo[] = weekReminders.map(({ reminder: r, occKey }) => {
      const [h, m] = (r.startTime ?? '09:00').split(':').map(Number);
      return {
        key: `r_${r.id}`,
        title: r.title,
        timeLabel: r.startTime ? formatClock(r.startTime) : '',
        color: categoryColor(r.categoryId),
        done: r.completed,
        date: parseLocalDate(occKey),
        sortKey: (h || 0) + (m || 0) / 60,
        onToggle: () => toggleComplete(r.id),
        onOpen: () => onReminderClick?.(r),
      };
    });
    const all = [...eventTodos, ...reminderTodos];
    return weekDays.map((d) => ({
      day: d,
      todos: all.filter((t) => isSameDay(t.date, d)).sort((a, b) => a.sortKey - b.sortKey),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weekEvents, weekReminders, weekDays, categories]);

  return (
    <Screen still>
      <ScreenTitle>{range}</ScreenTitle>

      {/* Agenda | To-do switch. Week-to-week nav = the calendar's edge arrows / swipe. */}
      <View style={styles.modeRow}>
        {(['agenda', 'todo'] as const).map((m) => (
          <Pressable key={m} onPress={() => setMode(m)} style={[styles.modePill, mode === m && styles.modePillActive]} hitSlop={6}>
            <Text style={[styles.modeText, mode === m && styles.modeTextActive]}>
              {m === 'agenda' ? t('cal.agenda') : t('cal.todo')}
            </Text>
          </Pressable>
        ))}
      </View>

      {mode === 'agenda' ? (
        <View style={styles.columns}>
          {/* Events — left */}
          <View style={styles.column}>
            <Text style={styles.columnHeader}>{t('calendar.events')}</Text>
            <ScrollView contentContainerStyle={styles.list} showsVerticalScrollIndicator={false}>
              {weekEvents.length === 0 ? (
                <Text style={styles.empty}>{t('calendar.noEvents')}</Text>
              ) : (
                weekEvents.map((event: CalendarEvent) => (
                  <Pressable
                    key={event.id}
                    onPress={() => onEventClick?.(event.id)}
                    style={[styles.card, { borderLeftColor: event.color }]}>
                    <Text style={styles.cardTitle} numberOfLines={1}>
                      <UserString text={event.title} />
                    </Text>
                    <Text style={styles.cardSub}>
                      {formatDate(event.date, lang)} • {formatEventTime(event.startTime)}
                      {event.duration > 1 ? ` • ${event.duration}h` : ''}
                    </Text>
                  </Pressable>
                ))
              )}
            </ScrollView>
          </View>

          {/* Divider */}
          <View style={styles.divider} />

          {/* Reminders — right */}
          <View style={styles.column}>
            <Text style={styles.columnHeader}>{t('calendar.reminders')}</Text>
            <ScrollView contentContainerStyle={styles.list} showsVerticalScrollIndicator={false}>
              {weekReminders.filter(({ reminder }) => !reminder.completed).length === 0 ? (
                <Text style={styles.empty}>{t('calendar.noReminders')}</Text>
              ) : (
                weekReminders
                  .filter(({ reminder }) => !reminder.completed)
                  .map(({ reminder, occKey }) => (
                    <Pressable
                      key={reminder.id}
                      onPress={() => onReminderClick?.(reminder)}
                      style={[styles.card, { borderLeftColor: categoryColor(reminder.categoryId) }]}>
                      <View style={styles.titleRow}>
                        <Text style={styles.cardTitle} numberOfLines={1}>
                          <UserString text={reminder.title} />
                        </Text>
                        {reminder.recurrence && reminder.recurrence.type !== 'once' ? (
                          <RepeatIcon />
                        ) : null}
                      </View>
                      <Text style={styles.cardSub}>
                        {formatDate(occKey, lang)}
                        {reminder.startTime ? ` • ${formatClock(reminder.startTime)}` : ''}
                      </Text>
                    </Pressable>
                  ))
              )}
            </ScrollView>
          </View>
        </View>
      ) : (
        /* ---- To-do list: one checkable list for the whole week ---- */
        <ScrollView contentContainerStyle={styles.todoList} showsVerticalScrollIndicator={false}>
          {todosByDay.every((g) => g.todos.length === 0) ? (
            <Text style={styles.empty}>{t('cal.emptyWeek')}</Text>
          ) : (
            todosByDay.map(({ day: d, todos }) =>
              todos.length === 0 ? null : (
                <View key={d.toISOString()} style={styles.dayGroup}>
                  <Text style={[styles.dayHeader, isSameDay(d, new Date()) && styles.dayHeaderToday]}>
                    {isSameDay(d, new Date()) ? t('calendar.today') : formatDayHeader(d, lang)}
                  </Text>
                  {todos.map((t) => (
                    <View key={t.key} style={styles.todoRow}>
                      <Pressable onPress={t.onToggle} hitSlop={10} style={[styles.checkbox, { borderColor: t.color }, t.done && { backgroundColor: t.color }]}>
                        {t.done && <Text style={styles.checkboxMark}>✓</Text>}
                      </Pressable>
                      <Pressable style={styles.todoBody} onPress={t.onOpen} hitSlop={4}>
                        <Text style={[styles.todoTitle, t.done && styles.todoDone]} numberOfLines={1}>
                          <UserString text={t.title} />
                        </Text>
                        {!!t.timeLabel && <Text style={styles.todoTime}>{t.timeLabel}</Text>}
                      </Pressable>
                    </View>
                  ))}
                </View>
              ),
            )
          )}
        </ScrollView>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  modeRow: { flexDirection: 'row', alignSelf: 'center', backgroundColor: Palette.ink08, borderRadius: 14, padding: 3, gap: 2, marginBottom: 12 },
  modePill: { paddingHorizontal: 16, paddingVertical: 5, borderRadius: 11 },
  modePillActive: { backgroundColor: 'rgba(0,128,0,0.35)' },
  modeText: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.body },
  modeTextActive: { color: Palette.text, fontFamily: Fonts.serifBold },

  columns: {
    flex: 1,
    flexDirection: 'row',
    gap: 16,
    paddingHorizontal: 16,
  },
  column: { flex: 1, minWidth: 0 },
  columnHeader: {
    fontFamily: Fonts.serif,
    color: Palette.ink80,
    fontSize: 12,
    textAlign: 'center',
    marginBottom: 12,
  },
  divider: { width: 1, backgroundColor: Palette.ink10 },
  list: { gap: 8, paddingBottom: 100 },
  card: {
    backgroundColor: CARD_BG,
    borderRadius: 12,
    padding: 12,
    borderLeftWidth: 3,
    gap: 4,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  cardTitle: { flexShrink: 1, fontFamily: Fonts.serif, color: Palette.text, fontSize: 12 },
  cardSub: { fontFamily: Fonts.serif, color: Palette.ink50, fontSize: 10 },
  empty: {
    fontFamily: Fonts.serif,
    color: Palette.ink40,
    fontSize: 11,
    fontStyle: 'italic',
    textAlign: 'center',
    marginTop: 16,
  },

  // To-do mode
  todoList: { paddingHorizontal: 20, paddingBottom: 110, gap: 4 },
  dayGroup: { marginBottom: 14, gap: 8 },
  dayHeader: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, letterSpacing: 1, textTransform: 'uppercase' },
  dayHeaderToday: { color: Palette.text, fontFamily: Fonts.serifBold },
  todoRow: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: CARD_BG, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  checkbox: { width: 22, height: 22, borderRadius: 7, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  checkboxMark: { color: Palette.black, fontSize: 13, fontFamily: Fonts.serifBold },
  todoBody: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  todoTitle: { flexShrink: 1, fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  todoDone: { textDecorationLine: 'line-through', color: Palette.textMuted },
  todoTime: { fontFamily: Fonts.serif, color: Palette.ink50, fontSize: Type.caption },
});
