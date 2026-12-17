import { useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, useColorScheme } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withTiming } from 'react-native-reanimated';

import { formatEventTime } from '@/components/RemindersBar';
import { Pressable } from '@/components/ui/Press';
import { eventsForDay, getWeekDays, getWeekStart, isAllDay } from '@/lib/calendarUtils';
import { dayName as dayLong, type TransKey } from '@/lib/translations';
import { dedupeForDisplay } from '@/lib/dedupeEvents';
import { isReminderEvent, remindersAsEvents } from '@/lib/remindersOnCalendar';
import { useCalendar } from '@/state/CalendarContext';
import { useLanguage } from '@/state/LanguageContext';
import { useReminders } from '@/state/RemindersContext';
import { useUserText } from '@/state/UserTextContext';
import { Fonts, Palette, Type, faces } from '@/theme/skeypr';

/** Points a second. Slow enough to read a title as it passes. */
const SPEED = 42;
const LEAD = 30;
/** How far the fade reaches in from each end, and the bar's inner height. */
const FADE_W = 34;
const FADE_H = 26;

/**
 * The line above the Month, Week, Day, List selector (Eli, 2026-11-18: "maybe
 * we have a little scroll bar right above the date selector and in here the
 * events and the things that are going on that will play. 'today is ...' and
 * 'you have ...'", "'this week you have ... and ...'").
 * The day's line was cut down the same night to a plain list, "Thanksgiving,
 * Gym 6:00 AM, Dinner 7:00 PM"; the week keeps its sentence.
 *
 * It is also where a holiday lives now. An all day event used to be a label
 * above the day's funnel, which pushed that one day's drawing down and made
 * its face a different size from its neighbours in the fan.
 *
 * One line. If it fits it sits still; if not it waits a moment, runs off to
 * the left and starts again.
 */
export function CalendarTicker({ mode, date, bottom, onPress }: { mode: 'week' | 'day'; date: Date; bottom: number; onPress?: () => void }) {
  const { t, lang } = useLanguage();
  const { tx } = useUserText();
  // The person's own calendar only. Apple Health's sleep and workouts are
  // drawn on the calendar views and nowhere else, this line included.
  const { events: stored } = useCalendar();
  const { reminders, categories } = useReminders();
  const events = useMemo(() => [...dedupeForDisplay(stored), ...remindersAsEvents(reminders, categories)], [stored, reminders, categories]);

  const text = useMemo(() => {
    const say = (key: TransKey, parts: Record<string, string>) => Object.entries(parts).reduce((s, [k, v]) => s.replace(`{${k}}`, v), t(key));
    const list = (items: string[]) => (items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} ${t('ticker.and')} ${items[items.length - 1]}`);
    const count = (n: number) => (n === 1 ? t('ticker.eventsOne') : t('ticker.eventsMany').replace('{n}', String(n)));
    const name = (e: (typeof events)[number]) => tx(e.title);

    if (mode === 'day') {
      // Eli, 2026-11-18: "it says thursday is thanksgiving it should just say
      // thanksgiving, and then instead of saying you have. just list the event
      // or reminder at the bottom. event title + time". So the day's line is a
      // plain list: what the day is, then each thing with its time, in order.
      const today = eventsForDay(events, date);
      const whole = today.filter(isAllDay).map(name);
      const timed = today.filter((e) => !isAllDay(e)).map((e) => `${name(e)} ${formatEventTime(e.startTime)}`);
      const items = [...whole, ...timed];
      // A bar between one thing and the next (Eli, same night: "to separate events lets give them '|' dividers").
      return items.length ? items.join('   |   ') : t('ticker.dayNothing');
    }

    const days = getWeekDays(getWeekStart(date));
    const whole: string[] = [];
    let timed = 0;
    for (const d of days) {
      for (const e of eventsForDay(events, d)) {
        if (isAllDay(e) && isReminderEvent(e)) timed++;
        else if (isAllDay(e)) whole.push(say('ticker.on', { title: name(e), day: dayLong(lang, d.getDay()) }));
        else timed++;
      }
    }
    const items = [...whole, ...(timed ? [count(timed)] : [])];
    return items.length ? say('ticker.thisWeek', { list: list(items) }) : t('ticker.weekNothing');
  }, [mode, date, events, lang, t, tx]);

  const [boxW, setBoxW] = useState(0);
  const [textW, setTextW] = useState(0);
  const moving = boxW > 0 && textW > boxW - 2 * LEAD;
  const x = useSharedValue(0);
  useEffect(() => {
    // Assigning replaces whatever was running.
    if (!moving) {
      x.value = 0;
      return;
    }
    // Back to the start, a beat to read the opening words, then off to the left.
    x.value = withRepeat(
      withSequence(
        withTiming(LEAD, { duration: 0 }),
        withDelay(1400, withTiming(-textW, { duration: ((textW + LEAD) / SPEED) * 1000, easing: Easing.linear })),
      ),
      -1,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moving, textW, text]);
  const card = faces.card[useColorScheme() === 'light' ? 'light' : 'dark'];
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));

  return (
    <Pressable
      still
      onPress={onPress}
      onLayout={(e) => setBoxW(e.nativeEvent.layout.width)}
      style={[styles.box, { bottom }]}
      accessibilityRole="text"
      accessibilityLabel={text}
      testID="calendar-ticker">
      {/* A horizontal scroller only so the line is laid out at its full width; it never scrolls by hand. */}
      <ScrollView horizontal scrollEnabled={false} showsHorizontalScrollIndicator={false} pointerEvents="none" contentContainerStyle={moving ? undefined : styles.centred}>
        <Animated.View style={slide}>
          <Text style={styles.text} numberOfLines={1} onLayout={(e) => setTextW(e.nativeEvent.layout.width)}>
            {text}
          </Text>
        </Animated.View>
      </ScrollView>
      {/* The bar's own colour coming in over each end, so the line seems to
          rise out of the screen and sink back into it instead of being cut
          off at the edge (Eli, 2026-11-18). */}
      <Svg width={boxW} height={FADE_H} style={StyleSheet.absoluteFill} pointerEvents="none">
        <Defs>
          <LinearGradient id="tickerL" x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor={card} stopOpacity={1} />
            <Stop offset="0.35" stopColor={card} stopOpacity={0.9} />
            <Stop offset="1" stopColor={card} stopOpacity={0} />
          </LinearGradient>
          <LinearGradient id="tickerR" x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor={card} stopOpacity={0} />
            <Stop offset="0.65" stopColor={card} stopOpacity={0.9} />
            <Stop offset="1" stopColor={card} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect x={0} y={0} width={FADE_W} height={FADE_H} fill="url(#tickerL)" />
        <Rect x={Math.max(0, boxW - FADE_W)} y={0} width={FADE_W} height={FADE_H} fill="url(#tickerR)" />
      </Svg>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: {
    position: 'absolute',
    left: 14,
    right: 14,
    height: 26,
    justifyContent: 'center',
    borderRadius: 13,
    backgroundColor: Palette.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Palette.ringDim,
    overflow: 'hidden',
  },
  centred: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: LEAD },
  // The line height is the pill's inner height, so the words sit in its middle.
  text: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.caption, lineHeight: 25 },
});
