import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, StyleSheet, Text, View, type ListViewToken } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import RemindersBar from '@/components/RemindersBar';
import { Screen } from '@/components/Screen';
import { dayKey, getMonthMatrix, isSameDay, parseDayKeyLocal } from '@/lib/calendarUtils';
import { dayShort, monthName, monthShort } from '@/lib/translations';
import type { CalendarEvent, Reminder } from '@/lib/types';
import { selectionFeedback, tapFeedback } from '@/services/haptics';
import { useEventsOnScreen } from '@/state/AppleHealthContext';
import { useCalendar } from '@/state/CalendarContext';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette } from '@/theme/skeypr';

/** The calendar draws reminders along with events. A constant, so the hook's memo holds. */
const CALENDAR_ITEMS = { reminders: true } as const;

/**
 * The month, laid out the way Apple Calendar does it, in Skeypr's own colors.
 *
 *   details (default)  months scroll continuously, top to bottom; each starts
 *                      with its name over its first week, and every day shows
 *                      its events as colored titles, with "+N" past what fits.
 *                      Tap a day to open it.
 *   list               one month as a compact grid with dots; tap a day to
 *                      select it and see its events and reminders underneath,
 *                      tap it again to open it.
 *
 * Days outside a month are left blank rather than repeated, so the scroll
 * reads as one calendar. Today is a filled green circle; the selected day a
 * white one. The choice of layout is remembered on this phone.
 */

type Props = {
  /** Any date within the month to show. Defaults to today. */
  date?: Date;
  /** Open a day in the day view. */
  onSelectDate?: (d: Date) => void;
  /** The year arrows move the calendar's current date (a year at a time). */
  onNavigate?: (d: Date) => void;
  /** List layout: tap an event or reminder under the grid. */
  onEventPress?: (e: CalendarEvent) => void;
  onReminderPress?: (r: Reminder) => void;
};

type Layout = 'details' | 'list';
const LAYOUT_KEY = 'skeypr_month_layout';

/** Months either side of the focused one in the details scroll. */
const SPAN = 24;
const HEADER_H = 40;
const ROW_DETAILS = 96;
const ROW_LIST = 46;
/** Colour bars a details cell holds. No titles and no "+N" (Eli, 2026-10-31: just a colour bar, like Apple). */
const MAX_BARS = 6;

function monthStart(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}
function addMonths(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth() + n, 1);
}

/** The month's weeks, trimmed to the ones that hold at least one of its days. */
export function monthWeeks(month: Date): Date[][] {
  return getMonthMatrix(month).filter((week) => week.some((d) => d.getMonth() === month.getMonth()));
}

export function MonthView({ date, onSelectDate, onNavigate, onEventPress, onReminderPress }: Props) {
  const { events: stored } = useCalendar();
  const events = useEventsOnScreen(stored, CALENDAR_ITEMS);
  const { lang, t } = useLanguage();
  const focus = useMemo(() => monthStart(date ?? new Date()), [date]);
  const [layout, setLayout] = useState<Layout>('details');
  // Tap the year and the calendar zooms out to the months, like Apple's (Eli, 2026-10-31).
  const [zoomYear, setZoomYear] = useState(false);
  const [selected, setSelected] = useState<Date>(() => date ?? new Date());
  const today = new Date();

  useEffect(() => {
    void (async () => {
      try {
        const saved = await AsyncStorage.getItem(LAYOUT_KEY);
        if (saved === 'details' || saved === 'list') setLayout(saved);
      } catch {
        // the default layout is fine
      }
    })();
  }, []);
  const switchLayout = (next: Layout) => {
    selectionFeedback();
    setLayout(next);
    AsyncStorage.setItem(LAYOUT_KEY, next).catch(() => {});
  };

  // Events by local day. parseDayKeyLocal, not new Date(iso): a bare date
  // parsed as UTC is the previous day everywhere west of Greenwich.
  const byDay = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const e of events) {
      const k = dayKey(parseDayKeyLocal(e.date));
      const arr = map.get(k);
      if (arr) arr.push(e);
      else map.set(k, [e]);
    }
    for (const arr of map.values()) arr.sort((a, b) => a.startTime - b.startTime);
    return map;
  }, [events]);

  const weekdayRow = (
    <View style={styles.weekdays}>
      {Array.from({ length: 7 }, (_, i) => (
        <Text key={i} style={styles.weekday}>
          {dayShort(lang, i).charAt(0)}
        </Text>
      ))}
    </View>
  );

  const toggle = (
    <View style={styles.toggle}>
      {(['details', 'list'] as const).map((l) => (
        <Pressable
          key={l}
          onPress={() => switchLayout(l)}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityState={{ selected: layout === l }}
          style={[styles.toggleItem, layout === l && styles.toggleActive]}
          testID={`month-${l}`}>
          <Text style={[styles.toggleText, layout === l && styles.toggleTextActive]}>{t(l === 'details' ? 'month.details' : 'month.list')}</Text>
        </Pressable>
      ))}
    </View>
  );

  // A year at a time, from the arrows beside the title (Eli, 2026-10-31).
  const jumpYear = (n: 1 | -1) => {
    tapFeedback();
    onNavigate?.(addMonths(focus, 12 * n));
  };
  const yearArrow = (n: 1 | -1) => (
    <Pressable onPress={() => jumpYear(n)} hitSlop={10} accessibilityRole="button" accessibilityLabel={t(n < 0 ? 'month.prevYear' : 'month.nextYear')} style={styles.yearArrow} testID={n < 0 ? 'month-prev-year' : 'month-next-year'}>
      <Text style={styles.yearArrowText}>{n < 0 ? '‹' : '›'}</Text>
    </Pressable>
  );

  return (
    <Screen still>
      {/* The row ends before the Utilities gear (absolute, top right, 40 wide plus 14 of margin
          in the tabs layout), so the layout switch never sits under it (Eli, 2026-10-31:
          "those two buttons dont have more buttons underneath"). */}
      <View style={styles.top}>
        <View style={styles.titleRow}>
          {yearArrow(-1)}
          <Pressable
            onPress={() => {
              selectionFeedback();
              setZoomYear((v) => !v);
            }}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityState={{ expanded: zoomYear }}
            testID="month-year-title">
            {layout === 'list' && !zoomYear ? (
              <Text style={styles.listTitle} numberOfLines={1}>
                {monthName(lang, focus.getMonth())} {focus.getFullYear()}
              </Text>
            ) : (
              <Text style={[styles.yearTitle, zoomYear && styles.yearTitleOn]}>{focus.getFullYear()}</Text>
            )}
          </Pressable>
          {yearArrow(1)}
        </View>
        {zoomYear ? null : toggle}
      </View>
      {zoomYear ? (
        <YearZoom
          focus={focus}
          today={today}
          lang={lang}
          onPick={(m) => {
            tapFeedback();
            setZoomYear(false);
            onNavigate?.(m);
          }}
        />
      ) : null}
      {zoomYear ? null : weekdayRow}
      {zoomYear ? null : layout === 'details' ? (
        <DetailsScroll
          focus={focus}
          byDay={byDay}
          today={today}
          lang={lang}
          onOpen={(d) => {
            tapFeedback();
            onSelectDate?.(d);
          }}
        />
      ) : (
        <ListLayout
          focus={focus}
          byDay={byDay}
          today={today}
          selected={selected}
          onPick={(d) => {
            if (isSameDay(d, selected)) {
              tapFeedback();
              onSelectDate?.(d);
            } else {
              selectionFeedback();
              setSelected(d);
            }
          }}
          onEventPress={onEventPress}
          onReminderPress={onReminderPress}
        />
      )}
    </Screen>
  );
}

// --- details: the continuous scroll ---------------------------------------------

function DetailsScroll({
  focus,
  byDay,
  today,
  lang,
  onOpen,
}: {
  focus: Date;
  byDay: Map<string, CalendarEvent[]>;
  today: Date;
  lang: Parameters<typeof monthName>[0];
  onOpen: (d: Date) => void;
}) {
  const listRef = useRef<FlatList<Date>>(null);
  // The months are anchored once, around the month first shown; "today" or a
  // swipe to a month inside the range scrolls there instead of rebuilding.
  const [anchor, setAnchor] = useState(focus);
  const months = useMemo(() => Array.from({ length: SPAN * 2 + 1 }, (_, i) => addMonths(anchor, i - SPAN)), [anchor]);
  const heights = useMemo(() => months.map((m) => HEADER_H + monthWeeks(m).length * ROW_DETAILS), [months]);
  const offsets = useMemo(() => {
    const out: number[] = [];
    let y = 0;
    for (const h of heights) {
      out.push(y);
      y += h;
    }
    return out;
  }, [heights]);
  const indexOf = useCallback(
    (m: Date) => (m.getFullYear() - anchor.getFullYear()) * 12 + (m.getMonth() - anchor.getMonth()) + SPAN,
    [anchor],
  );
  const visible = useRef(SPAN);

  useEffect(() => {
    const i = indexOf(focus);
    if (i < 0 || i >= months.length) {
      // Outside the window (a few year jumps): rebuild it around the new focus.
      visible.current = SPAN;
      setAnchor(focus);
      return;
    }
    if (i !== visible.current) listRef.current?.scrollToIndex({ index: i, animated: true });
  }, [focus, indexOf, months.length]);

  const onViewable = useCallback(({ viewableItems }: { viewableItems: ListViewToken[] }) => {
    const first = viewableItems[0];
    if (first?.index != null) visible.current = first.index;
  }, []);

  return (
    <FlatList
      key={`${anchor.getFullYear()}-${anchor.getMonth()}`}
      ref={listRef}
      data={months}
      keyExtractor={(m) => `${m.getFullYear()}-${m.getMonth()}`}
      initialScrollIndex={SPAN}
      getItemLayout={(_, index) => ({ length: heights[index]!, offset: offsets[index]!, index })}
      onViewableItemsChanged={onViewable}
      viewabilityConfig={{ itemVisiblePercentThreshold: 40 }}
      windowSize={5}
      initialNumToRender={2}
      contentContainerStyle={styles.scrollPad}
      showsVerticalScrollIndicator={false}
      renderItem={({ item: month }) => (
        <MonthBlock month={month} byDay={byDay} today={today} lang={lang} onOpen={onOpen} />
      )}
    />
  );
}

function MonthBlock({
  month,
  byDay,
  today,
  lang,
  onOpen,
}: {
  month: Date;
  byDay: Map<string, CalendarEvent[]>;
  today: Date;
  lang: Parameters<typeof monthName>[0];
  onOpen: (d: Date) => void;
}) {
  const weeks = monthWeeks(month);
  // The month's name sits over the column of its first day, as Apple's does.
  const firstCol = new Date(month.getFullYear(), month.getMonth(), 1).getDay();
  const isThisMonth = month.getFullYear() === today.getFullYear() && month.getMonth() === today.getMonth();
  return (
    <View>
      <View style={styles.monthHeader}>
        <Text
          style={[styles.monthName, isThisMonth && styles.monthNameNow, { marginLeft: `${(firstCol / 7) * 100}%` }]}
          numberOfLines={1}>
          {monthName(lang, month.getMonth())}
        </Text>
      </View>
      {weeks.map((week, wi) => (
        <View key={wi} style={[styles.row, { height: ROW_DETAILS }]}>
          {week.map((d) => {
            if (d.getMonth() !== month.getMonth()) return <View key={d.toISOString()} style={styles.cell} />;
            const dayEvents = byDay.get(dayKey(d)) ?? [];
            const shown = dayEvents.slice(0, MAX_BARS);
            const isToday = isSameDay(d, today);
            return (
              <Pressable
                key={d.toISOString()}
                style={[styles.cell, styles.cellLine]}
                onPress={() => onOpen(d)}
                accessibilityRole="button"
                accessibilityLabel={`${monthName(lang, d.getMonth())} ${d.getDate()}, ${dayEvents.length}`}>
                <View style={[styles.num, isToday && styles.numToday]}>
                  <Text style={[styles.numText, isToday && styles.numTextToday]}>{d.getDate()}</Text>
                </View>
                {shown.map((e) => (
                  <View key={e.id} style={[styles.bar, { backgroundColor: e.color || Palette.green }]} />
                ))}
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

// --- year: every month of the year, tap one to land on it -------------------------

const YEARS_EITHER_SIDE = 3;
const MINI_NAME_H = 16;
const MINI_ROW_H = 11;
const MINI_H = MINI_NAME_H + 6 * MINI_ROW_H;
const MINI_GAP = 10;
const YEAR_HEAD_H = 30;
const YEAR_H = YEAR_HEAD_H + 4 * (MINI_H + MINI_GAP);

function YearZoom({ focus, today, lang, onPick }: { focus: Date; today: Date; lang: Parameters<typeof monthName>[0]; onPick: (m: Date) => void }) {
  const years = useMemo(() => Array.from({ length: YEARS_EITHER_SIDE * 2 + 1 }, (_, i) => focus.getFullYear() - YEARS_EITHER_SIDE + i), [focus]);
  return (
    <FlatList
      data={years}
      keyExtractor={(y) => String(y)}
      initialScrollIndex={YEARS_EITHER_SIDE}
      getItemLayout={(_, index) => ({ length: YEAR_H, offset: YEAR_H * index, index })}
      contentContainerStyle={styles.scrollPad}
      showsVerticalScrollIndicator={false}
      renderItem={({ item: year }) => (
        <View style={[styles.yearBlock, { height: YEAR_H }]}>
          <Text style={[styles.yearHead, year === today.getFullYear() && styles.monthNameNow]}>{year}</Text>
          <View style={styles.yearGrid}>
            {Array.from({ length: 12 }, (_, mi) => {
              const month = new Date(year, mi, 1);
              const weeks = monthWeeks(month);
              const isNow = year === today.getFullYear() && mi === today.getMonth();
              return (
                <Pressable key={mi} onPress={() => onPick(month)} style={[styles.mini, { height: MINI_H }]} accessibilityRole="button" accessibilityLabel={`${monthName(lang, mi)} ${year}`} testID={`year-month-${year}-${mi}`}>
                  <Text style={[styles.miniName, isNow && styles.monthNameNow]}>{monthShort(lang, mi)}</Text>
                  {weeks.map((week, wi) => (
                    <View key={wi} style={styles.miniRow}>
                      {week.map((d) => {
                        const inMonth = d.getMonth() === mi;
                        const isToday = inMonth && isSameDay(d, today);
                        return (
                          <View key={d.toISOString()} style={[styles.miniCell, isToday && styles.miniToday]}>
                            <Text style={[styles.miniNum, !inMonth && styles.miniNumOut, isToday && styles.miniNumToday]}>{inMonth ? d.getDate() : ''}</Text>
                          </View>
                        );
                      })}
                    </View>
                  ))}
                </Pressable>
              );
            })}
          </View>
        </View>
      )}
    />
  );
}

// --- list: compact grid + the selected day ----------------------------------------

function ListLayout({
  focus,
  byDay,
  today,
  selected,
  onPick,
  onEventPress,
  onReminderPress,
}: {
  focus: Date;
  byDay: Map<string, CalendarEvent[]>;
  today: Date;
  selected: Date;
  onPick: (d: Date) => void;
  onEventPress?: (e: CalendarEvent) => void;
  onReminderPress?: (r: Reminder) => void;
}) {
  const weeks = monthWeeks(focus);
  return (
    <View style={styles.flex}>
      {weeks.map((week, wi) => (
        <View key={wi} style={[styles.row, { height: ROW_LIST }]}>
          {week.map((d) => {
            if (d.getMonth() !== focus.getMonth()) return <View key={d.toISOString()} style={styles.cell} />;
            const dayEvents = byDay.get(dayKey(d)) ?? [];
            const isToday = isSameDay(d, today);
            const isSel = isSameDay(d, selected);
            return (
              <Pressable
                key={d.toISOString()}
                style={[styles.cell, styles.cellLine, styles.cellCompact]}
                onPress={() => onPick(d)}
                accessibilityRole="button"
                accessibilityState={{ selected: isSel }}>
                <View style={[styles.num, isSel && styles.numSelected, isToday && styles.numToday]}>
                  <Text style={[styles.numText, isSel && styles.numTextSelected, isToday && styles.numTextToday]}>
                    {d.getDate()}
                  </Text>
                </View>
                <View style={styles.dots}>
                  {dayEvents.slice(0, 3).map((e) => (
                    <View key={e.id} style={[styles.dot, { backgroundColor: e.color || Palette.green }]} />
                  ))}
                </View>
              </Pressable>
            );
          })}
        </View>
      ))}
      <View style={styles.dayList}>
        <RemindersBar viewMode="daily" date={selected} onEventPress={onEventPress} onReminderPress={onReminderPress} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 8, paddingRight: 62, paddingTop: 6, gap: 8 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 1 },
  yearArrow: { paddingHorizontal: 8, paddingVertical: 2 },
  yearArrowText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: 26, lineHeight: 28 },
  yearTitle: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 22 },
  yearTitleOn: { color: Palette.green },
  yearBlock: { paddingHorizontal: 10 },
  yearHead: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 20, height: YEAR_HEAD_H },
  yearGrid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: MINI_GAP, columnGap: 10 },
  mini: { width: '31%' },
  miniName: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 12, height: MINI_NAME_H },
  miniRow: { flexDirection: 'row', height: MINI_ROW_H },
  miniCell: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  miniToday: { backgroundColor: Palette.green, borderRadius: 5 },
  miniNum: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: 8 },
  miniNumOut: { color: 'transparent' },
  miniNumToday: { color: Palette.text, fontFamily: Fonts.serifBold },
  listTitle: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 20, flexShrink: 1 },
  toggle: { flexDirection: 'row', backgroundColor: Palette.surface0, borderRadius: 14, padding: 2 },
  toggleItem: { paddingVertical: 5, paddingHorizontal: 12, borderRadius: 12 },
  toggleActive: { backgroundColor: Palette.text },
  toggleText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: 13 },
  toggleTextActive: { color: Palette.bg },
  weekdays: {
    flexDirection: 'row',
    paddingHorizontal: 4,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: Palette.ink15,
  },
  weekday: { flex: 1, textAlign: 'center', fontFamily: Fonts.serif, color: Palette.textDim, fontSize: 12 },
  scrollPad: { paddingHorizontal: 4, paddingBottom: 140 },
  monthHeader: { height: HEADER_H, justifyContent: 'flex-end', paddingBottom: 4 },
  monthName: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 20, paddingLeft: 4 },
  monthNameNow: { color: Palette.green },
  row: { flexDirection: 'row' },
  cell: { flex: 1, alignItems: 'stretch', paddingTop: 3, paddingHorizontal: 1, gap: 2 },
  cellLine: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Palette.ink15 },
  cellCompact: { alignItems: 'center' },
  num: { alignSelf: 'center', minWidth: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  numToday: { backgroundColor: Palette.green },
  numSelected: { backgroundColor: Palette.text },
  numText: { fontFamily: Fonts.serif, color: Palette.text, fontSize: 15 },
  numTextToday: { fontFamily: Fonts.serifBold, color: Palette.onAccent },
  numTextSelected: { color: Palette.bg },
  bar: { height: 5, borderRadius: 2.5, marginHorizontal: 2, borderWidth: StyleSheet.hairlineWidth, borderColor: Palette.ink35 },
  dots: { flexDirection: 'row', gap: 3, height: 6, marginTop: 3 },
  dot: { width: 5, height: 5, borderRadius: 3, borderWidth: StyleSheet.hairlineWidth, borderColor: Palette.ink35 },
  dayList: { marginTop: 'auto', paddingBottom: 96 },
});
