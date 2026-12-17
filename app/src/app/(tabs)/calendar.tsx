import { type ComponentProps, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BlurView } from 'expo-blur';
import { useRouter, type Href } from 'expo-router';
import { StyleSheet, Text, useColorScheme, useWindowDimensions, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { Directions, Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { type SharedValue, cancelAnimation, runOnJS, useAnimatedStyle, useSharedValue, withSpring, withTiming, Easing } from 'react-native-reanimated';

import { AddEventSheet } from '@/components/AddEventSheet';
import { CalendarTicker } from '@/components/CalendarTicker';
import { READABLE_WIDTH } from '@/components/useLayout';
import EventDetailModal from '@/components/EventDetailModal';
import { HeptaMenu, MENU_BUTTON, menuButtonBottom } from '@/components/HeptaMenu';
import { ConnectIcon, DayIcon, TodayIcon, WeekIcon } from '@/components/icons/NavIcons';
import ReminderDetailModal from '@/components/ReminderDetailModal';
import { dayKey, getNextMonth, getPreviousMonth, isSameDay } from '@/lib/calendarUtils';
import type { TransKey } from '@/lib/translations';
import { reminderIdOf } from '@/lib/remindersOnCalendar';
import type { CalendarEvent, Reminder } from '@/lib/types';
import { DayView, type DayFunnel } from '@/screens/DayView';
import { EventsView } from '@/screens/EventsView';
import { MonthView } from '@/screens/MonthView';
import { rollFeedback, tapFeedback } from '@/services/haptics';
import { WeekView } from '@/screens/WeekView';
import { useCalendar } from '@/state/CalendarContext';
import { useReminders } from '@/state/RemindersContext';
import { useLanguage } from '@/state/LanguageContext';
import { tourSignal, useTourTarget } from '@/state/TourContext';
import { Fonts, Palette, Type, faces } from '@/theme/skeypr';

/** Skeypr Voice: not in the generated route table until the next Metro start. */

// Eli, 2026-11-17: the timeframe selector is back, Month, Week, Day, List, in
// that order, beside the heptagon menu. (2026-11-14 had cut the calendar to
// the week wheel and the day; the menu still carries everything else.)
type Mode = 'month' | 'week' | 'day' | 'list';
const MODES: Mode[] = ['month', 'week', 'day', 'list'];
/** The letter on the selector, and the word VoiceOver reads for it. */
const MODE_LABEL: Record<Mode, { short: TransKey; full: TransKey }> = {
  month: { short: 'cal.mode.month', full: 'menu.month' },
  week: { short: 'cal.mode.week', full: 'menu.week' },
  day: { short: 'cal.mode.day', full: 'menu.day' },
  list: { short: 'cal.mode.list', full: 'month.list' },
};
const DAY_MS = 86400000;
function addDays(d: Date, n: number): Date {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}
function startOfDay(d: Date): Date {
  const r = new Date(d);
  r.setHours(0, 0, 0, 0);
  return r;
}

/** A fling in month pages a month, in the list a week (the list shows a week). */
function flingTo(date: Date, mode: Mode, dir: 1 | -1): Date {
  if (mode === 'month') return dir === 1 ? getNextMonth(date) : getPreviousMonth(date);
  return addDays(date, dir * 7);
}

/** The view we are moving into: from a little small and clear, to full size. */
const zoomInto = () => {
  'worklet';
  return {
    initialValues: { opacity: 0, transform: [{ scale: 0.86 }] },
    animations: {
      opacity: withTiming(1, { duration: 260 }),
      transform: [{ scale: withTiming(1, { duration: 320, easing: Easing.out(Easing.cubic) }) }],
    },
  };
};
/** The view we are leaving: it grows past the camera and goes. */
const zoomPast = () => {
  'worklet';
  return {
    initialValues: { opacity: 1, transform: [{ scale: 1 }] },
    animations: {
      opacity: withTiming(0, { duration: 200 }),
      transform: [{ scale: withTiming(1.3, { duration: 280, easing: Easing.in(Easing.cubic) }) }],
    },
  };
};

/**
 * One day of the fan (Eli, 2026-11-14: "connected, as if we zoomed in"). The
 * day pyramid is a face of the week wheel seen up close: its narrow top points
 * at the wheel's centre. Every day turns about the point where its funnel's
 * sides meet, one funnel's spread apart, so neighbours lie edge to edge the
 * way the faces do on the wheel, and a swipe turns the wheel.
 *
 * A day is two sheets (Eli, 2026-11-17: the blur and the gradients are
 * overlays, not part of a day). The base sheets turn under the screen's edge
 * overlay; the sheet of text boxes turns over it and fades with the day's
 * distance from the middle. Both follow the finger through `scroll`, never
 * which day React calls current, so nothing jumps when a swipe commits.
 */
function DayPage({ index, scroll, left, width, pivot, spread, labels, front, children }: { index: number; scroll: SharedValue<number>; left: number; width: number; pivot: [number, number]; spread: number; labels?: boolean; front: boolean; children: ReactNode }) {
  const turn = useAnimatedStyle(() => {
    const away = Math.abs(index - scroll.value);
    return {
      // The words are gone by half a turn. A base sheet is whole for one
      // turn and gone by two, so the far days never show past the wheel's top.
      opacity: labels ? Math.max(0, 1 - 2 * away) : Math.min(1, Math.max(0, 2 - away)),
      transform: [{ rotateZ: `${-(index - scroll.value) * spread}deg` }],
    };
  });
  // Only the day in front takes touches: a turned neighbour's page is a full
  // rectangle that would otherwise lie over it and swallow them. The top
  // sheet passes everything but its own header through to the base.
  const touch = !front ? 'none' : labels ? 'box-none' : 'auto';
  return (
    <Animated.View pointerEvents={touch} style={[styles.page, { left, width, transformOrigin: [pivot[0], pivot[1], 0] }, turn]}>
      {children}
    </Animated.View>
  );
}

/**
 * The screen's edges in the day fan: a blur that builds toward each edge and
 * the background colour coming in over it. Fixed to the screen. The days turn
 * underneath it, so a day blurs and dims as it leaves the middle and clears as
 * it arrives, with nothing attached to any one day.
 */
const BLUR_LAYERS = 5;
function EdgeOverlay({ width }: { width: number }) {
  const mode = useColorScheme() === 'light' ? 'light' : 'dark';
  const bg = faces.bg[mode];
  const half = width / 2;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {Array.from({ length: BLUR_LAYERS }, (_, i) => {
        // Layers overlap more the further out they reach, each blurring the
        // ones under it. The innermost stops short of the middle day's spine.
        const w = (half - 40) * (1 - i / BLUR_LAYERS);
        return [
          <BlurView key={`l${i}`} tint={mode} intensity={9} style={[styles.blurStrip, { left: 0, width: w }]} />,
          <BlurView key={`r${i}`} tint={mode} intensity={9} style={[styles.blurStrip, { right: 0, width: w }]} />,
        ];
      })}
      <Svg width={width} height="100%" style={StyleSheet.absoluteFill}>
        <Defs>
          <LinearGradient id="edgeFocus" x1={0} y1={0} x2={width} y2={0} gradientUnits="userSpaceOnUse">
            <Stop offset="0" stopColor={bg} stopOpacity={0.75} />
            <Stop offset="0.25" stopColor={bg} stopOpacity={0.3} />
            <Stop offset="0.4" stopColor={bg} stopOpacity={0} />
            <Stop offset="0.6" stopColor={bg} stopOpacity={0} />
            <Stop offset="0.75" stopColor={bg} stopOpacity={0.3} />
            <Stop offset="1" stopColor={bg} stopOpacity={0.75} />
          </LinearGradient>
        </Defs>
        <Rect x={0} y={0} width={width} height="100%" fill="url(#edgeFocus)" />
      </Svg>
    </View>
  );
}

/** One letter of the selector. The tour rings each of them in turn, so each reports where it is. */
function ModePill({ tourName, ...props }: ComponentProps<typeof Pressable> & { tourName?: string }) {
  const target = useTourTarget(tourName ?? 'mode-unused');
  return <Pressable {...props} ref={target.ref} onLayout={target.onLayout} />;
}

export default function CalendarRoute() {
  const { t } = useLanguage();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { events } = useCalendar();
  const [mode, setMode] = useState<Mode>('week');
  const [menuOpen, setMenuOpen] = useState(false);
  const [current, setCurrent] = useState(() => new Date());
  const [editEvent, setEditEvent] = useState<CalendarEvent | null>(null);
  const [editReminder, setEditReminder] = useState<Reminder | null>(null);
  // Floating "+" → the AddEventSheet in create mode (no editEvent/editReminder).
  // Tap an event/reminder → detail modal first (view), Edit → the add/edit sheet.
  const [detailEvent, setDetailEvent] = useState<CalendarEvent | null>(null);
  const [detailReminder, setDetailReminder] = useState<Reminder | null>(null);
  // Tap a future hour on the day pyramid → the add sheet, prefilled to that hour.
  const [createAt, setCreateAt] = useState<{ date: Date; hour: number } | null>(null);

  // What the calendar draws is events and reminders together; a tap on a
  // reminder's entry opens the reminder.
  const { reminders } = useReminders();
  const openEvent = (e: CalendarEvent) => {
    const rid = reminderIdOf(e);
    if (rid === null) return setDetailEvent(e);
    const found = reminders.find((r) => r.id === rid);
    if (found) setDetailReminder(found);
  };

  // The day pager, rebuilt 2026-11-04 after Eli's "it's still doing the
  // glitch". Measured frame by frame on the simulator: every earlier version
  // started a time based slide the instant the finger lifted, and the first
  // frame it could draw landed a quarter of the way in (an ease out start
  // plus the React commit stalling the main thread). So now:
  //   1. The page follows the finger. Nothing is time based until release.
  //   2. Positions are absolute. Every day layer sits at (its day index from a
  //      fixed origin) times the width, and the strip is translated by one
  //      continuous shared value, so a React commit (the new neighbour day
  //      mounting, the old one leaving) never moves a pixel.
  //   3. On release the strip settles to the nearest page from where the
  //      finger left it, at the finger's speed.
  const [origin] = useState(() => startOfDay(new Date()));
  const dayIndex = (d: Date) => Math.round((startOfDay(d).getTime() - origin.getTime()) / DAY_MS);
  const scroll = useSharedValue(0); // continuous day index from origin
  const scrollTarget = useSharedValue(0); // where the strip is settling (an integer)
  const dragBase = useSharedValue(0);

  // The day the strip settled on becomes the current day (and a tick plays).
  const commitDay = (target: number) => {
    rollFeedback();
    setCurrent(addDays(origin, target));
    tourSignal('day:swipe');
  };

  const goToday = () => {
    setCurrent(new Date());
  };
  // True while the week is zooming into a day: the day view is already
  // mounted underneath, and the week stays on top of it until it has
  // dissolved (Eli, 2026-11-19: "a clean fade out / fade in").
  const [leavingWeek, setLeavingWeek] = useState(false);
  const switchMode = (m: Mode) => {
    if (m !== mode) tapFeedback();
    setMode(m);
    tourSignal(`mode:${m}`);
  };
  const fling = (dir: 1 | -1) => {
    rollFeedback();
    setCurrent(flingTo(current, mode, dir));
  };
  // Drill into a specific day (from month/week/day-strip taps).
  const drillToDay = (d: Date) => {
    // Drilling in is a movement too, just a shorter one than a period swipe.
    rollFeedback('tick');
    setCurrent(d);
    setMode('day');
    tourSignal('mode:day');
  };

  /** A face of the week was tapped: bring the day in underneath while the week zooms. */
  const zoomIntoDay = (d: Date) => {
    leaving.current = true;
    setLeavingWeek(true);
    setCurrent(d);
    setMode('day');
    tourSignal('mode:day');
  };

  // The page travels the width of the column it is drawn in: the window on a
  // phone, the readable column on a wide one.
  const { width: windowW } = useWindowDimensions();
  const SCREEN_W = Math.min(windowW, READABLE_WIDTH);
  const columnLeft = (windowW - SCREEN_W) / 2;
  // Where today's funnel sits; the fan is worked out from it (see DayPage).
  const [funnel, setFunnel] = useState<DayFunnel | null>(null);
  // Counts the times the day view has reported itself laid out while the week
  // was zooming into it: the week holds its zoom until this moves.
  const [dayReady, setDayReady] = useState(0);
  const leaving = useRef(false);
  const onFunnel = useCallback((f: DayFunnel) => {
    if (leaving.current) setDayReady((n) => n + 1);
    setFunnel((was) => (was && Math.abs(was.topY - f.topY) < 0.5 && Math.abs(was.botY - f.botY) < 0.5 && Math.abs(was.cx - f.cx) < 0.5 && was.botW === f.botW ? was : f));
  }, []);
  const fan = useMemo(() => {
    // One face of the heptagon per day: 360/7, about 51.4 degrees.
    const spread = 360 / 7;
    if (!funnel) return { pivot: [SCREEN_W / 2, 60] as [number, number], spread };
    const apexY = funnel.topY - funnel.topW / 2 / Math.tan(Math.PI / 7);
    return { pivot: [funnel.cx, apexY] as [number, number], spread };
  }, [funnel, SCREEN_W]);
  /** Finger travel for one day of the fan. */
  const PAGE = SCREEN_W * 0.7;

  const swipe = useMemo(() => {
    // Month and list page on a fling; the day is the finger driven fan below.
    const flings = mode === 'month' || mode === 'list';
    const left = Gesture.Fling().direction(Directions.LEFT).enabled(flings).onEnd(() => runOnJS(fling)(1));
    const right = Gesture.Fling().direction(Directions.RIGHT).enabled(flings).onEnd(() => runOnJS(fling)(-1));
    const W = PAGE;
    const pan = Gesture.Pan()
      .enabled(mode === 'day')
      .activeOffsetX([-12, 12])
      .failOffsetY([-18, 18])
      .onBegin(() => {
        cancelAnimation(scroll);
        dragBase.value = scroll.value;
      })
      .onUpdate((e) => {
        scroll.value = dragBase.value - e.translationX / W;
      })
      .onEnd((e) => {
        const base = Math.round(dragBase.value);
        const v = -e.velocityX / W; // pages per second, the finger's own speed
        const thrown = scroll.value + v * 0.12;
        const target = Math.max(base - 1, Math.min(base + 1, Math.round(thrown)));
        scrollTarget.value = target;
        // A spring that starts at the finger's speed: no step at the release.
        scroll.value = withSpring(target, { velocity: v, damping: 28, stiffness: 220, mass: 1, overshootClamping: true });
        if (target !== base) runOnJS(commitDay)(target);
      });
    return Gesture.Race(left, right, pan);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, current, SCREEN_W]);

  // A day set from elsewhere (Today, a tap on the week wheel): bring the strip
  // there. After a swipe the target already matches and this does nothing.
  useEffect(() => {
    if (mode !== 'day') return;
    const want = dayIndex(current);
    if (want === scrollTarget.value) return;
    scrollTarget.value = want;
    // A neighbour is on the strip: slide. Anything further: just be there.
    scroll.value = Math.abs(scroll.value - want) <= 1.5
      ? withTiming(want, { duration: 260, easing: Easing.out(Easing.quad) })
      : want;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, mode]);

  const renderView = (d: Date, part?: 'base' | 'labels') => {
    switch (mode) {
      case 'month':
        return (
          <MonthView date={d} onSelectDate={drillToDay} onNavigate={setCurrent} onEventPress={openEvent} onReminderPress={setDetailReminder} />
        );
      case 'list':
        return (
          <EventsView
            date={d}
            onEventClick={(id) => setDetailEvent(events.find((e) => e.id === id) ?? null)}
            onReminderClick={setDetailReminder}
          />
        );
      case 'week':
        // The week is a layer of its own, above the others (see below).
        return null;
      case 'day':
        return (
          <DayView
            date={d}
            onSelectDate={drillToDay}
            onEventPress={openEvent}
            onReminderPress={setDetailReminder}
            onAddEvent={(date, hour) => setCreateAt({ date, hour })}
            width={SCREEN_W}
            onFunnel={part === 'base' && isSameDay(d, current) ? onFunnel : undefined}
            side={!isSameDay(d, current)}
            part={part}
          />
        );
    }
  };

  return (
    <View style={styles.root}>
      <GestureDetector gesture={swipe}>
        {/* Key on mode only so the views persist across date changes; mode switches fade. */}
        {/* Eli, 2026-11-04: a transition between each view, and tapping a day on the
            week should feel like zooming into it: the old view grows and fades, the
            new one settles in from slightly small. */}
        <Animated.View key={mode} entering={leavingWeek ? undefined : zoomInto} exiting={zoomPast} style={styles.viewFill}>
          {mode === 'day' ? (
            <View style={styles.viewFill}>
              {/* Always in date order, so a commit never restacks a day. */}
              {[-2, -1, 0, 1, 2].map((k) => {
                const d = addDays(current, k);
                return (
                  <DayPage key={`base-${dayKey(d)}`} index={dayIndex(d)} scroll={scroll} left={columnLeft} width={SCREEN_W} pivot={fan.pivot} spread={fan.spread} front={k === 0}>
                    {renderView(d, 'base')}
                  </DayPage>
                );
              })}
              <EdgeOverlay width={windowW} />
              {[-1, 0, 1].map((k) => {
                const d = addDays(current, k);
                return (
                  <DayPage key={`labels-${dayKey(d)}`} index={dayIndex(d)} scroll={scroll} left={columnLeft} width={SCREEN_W} pivot={fan.pivot} spread={fan.spread} front={k === 0} labels>
                    {renderView(d, 'labels')}
                  </DayPage>
                );
              })}
            </View>
          ) : (
            renderView(current)
          )}
        </Animated.View>
      </GestureDetector>

      {/* The week, on a layer of its own so that it can outlive the change of
          view: when a day is tapped the day view mounts underneath at once
          and this layer stays on top, zooming and then dissolving, until
          WeekView says it has finished. Any other way out of the week (the
          selector, the menu) leaves the way it always did. */}
      {mode === 'week' || leavingWeek ? (
        <Animated.View key="week" entering={zoomInto} exiting={leavingWeek ? undefined : zoomPast} style={StyleSheet.absoluteFill} pointerEvents={leavingWeek ? 'none' : 'auto'}>
          <WeekView
            date={current}
            onZoomStart={zoomIntoDay}
            onSelectDate={() => {
              leaving.current = false;
              setLeavingWeek(false);
            }}
            dayReady={dayReady}
            onNavigate={setCurrent}
            onEventPress={openEvent}
            onReminderPress={setDetailReminder}
            funnel={funnel}
          />
        </Animated.View>
      ) : null}

      {/* Month, Week, Day, List, sitting directly on top of the heptagon
          button (Eli, 2026-11-17). It steps aside while the menu is open, so
          its letters never show between the menu's corners. */}
      {/* What is on, read out in one line above the selector. A tap opens the
          List, where every one of them can be opened. */}
      {!menuOpen && (mode === 'week' || mode === 'day') ? (
        <CalendarTicker mode={mode} date={current} bottom={menuButtonBottom(insets.bottom) + MENU_BUTTON + 8 + 40} onPress={() => switchMode('list')} />
      ) : null}

      {menuOpen ? null : (
      <View style={[styles.segment, { bottom: menuButtonBottom(insets.bottom) + MENU_BUTTON + 8 }]} accessibilityRole="tablist">
        {MODES.map((m) => (
          <ModePill
            key={m}
            tourName={`mode-${m}`}
            onPress={() => switchMode(m)}
            hitSlop={6}
            accessibilityRole="tab"
            accessibilityState={{ selected: mode === m }}
            accessibilityLabel={t(MODE_LABEL[m].full)}
            testID={`mode-${m}`}
            style={[styles.segItem, mode === m && styles.segItemActive]}>
            <Text style={[styles.segText, mode === m && styles.segActive]}>{t(MODE_LABEL[m].short)}</Text>
          </ModePill>
        ))}
      </View>
      )}

      {/* A tap on the heptagon opens Add, the Skeypr input; a hold spreads it
          into its choices (Eli, 2026-11-19: "for the main heptagon button on
          the bottom have it open the skeypr input"). Add is no longer one of
          the choices, since the button itself is Add. Call notes, Lists and
          the live Voice screen left the menu earlier. */}
      <HeptaMenu
        onTap={() => router.push('/add')}
        onOpenChange={(open) => {
          setMenuOpen(open);
          if (open) tourSignal('menu:open');
        }}
        items={[
          mode === 'week'
            ? { key: 'day', label: t('menu.day'), icon: <DayIcon size={22} />, onPress: () => drillToDay(current) }
            : { key: 'week', label: t('menu.week'), icon: <WeekIcon size={22} />, onPress: () => setMode('week') },
          { key: 'connect', label: t('tab.connect'), icon: <ConnectIcon size={22} />, onPress: () => router.push('/connect') },
          { key: 'today', label: t('menu.today'), icon: <TodayIcon size={22} />, onPress: goToday },
        ]}
      />

      <AddEventSheet
        visible={!!editEvent || !!editReminder || !!createAt}
        editEvent={editEvent}
        editReminder={editReminder}
        initialDate={createAt?.date}
        initialHour={createAt?.hour}
        onClose={() => {
          setEditEvent(null);
          setEditReminder(null);
          setCreateAt(null);
        }}
      />

      <EventDetailModal
        event={detailEvent}
        visible={!!detailEvent}
        onClose={() => setDetailEvent(null)}
        onEdit={(e) => {
          setDetailEvent(null);
          setEditEvent(e);
        }}
      />
      <ReminderDetailModal
        reminder={detailReminder}
        visible={!!detailReminder}
        onClose={() => setDetailReminder(null)}
        onEdit={(r) => {
          setDetailReminder(null);
          setEditReminder(r);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Palette.bg },
  viewFill: { flex: 1 },
  page: { position: 'absolute', top: 0, bottom: 0 },
  blurStrip: { position: 'absolute', top: 0, bottom: 0 },
  // Eli, 2026-11-18: "the timeframe bar needs more contrast". It was the
  // background colour with a hairline and muted letters, which vanished over
  // the wheel and the day. Now a card with a full border, letters at full
  // ink, and the chosen one white on green like today's tag on the week.
  segment: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    backgroundColor: Palette.card,
    borderColor: Palette.text,
    borderWidth: 1,
    borderRadius: 15,
    padding: 3,
    gap: 2,
  },
  segItem: { minWidth: 34, alignItems: 'center', paddingHorizontal: 9, paddingVertical: 5, borderRadius: 11 },
  segItemActive: { backgroundColor: Palette.green },
  segText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  segActive: { color: Palette.onAccent },
});
