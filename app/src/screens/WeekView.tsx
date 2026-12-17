import { useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react';
import { type ViewInstance, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { Extrapolation,
  Easing,
  cancelAnimation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

import { HeptagonDays, faceIndexForPoint } from '@/components/geometry/HeptagonDays';
import { HeptagonElementBands } from '@/components/geometry/HeptagonElementBands';
import { HeptagonRings } from '@/components/geometry/HeptagonRings';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Screen, ScreenTitle } from '@/components/Screen';
import { useLayout } from '@/components/useLayout';
import { getWeekEnd, getWeekStart } from '@/lib/calendarUtils';
import { sundialBandsFromEvents, sundialDotsFromEvents } from '@/lib/elementBands';
import { dayShort, monthShort, weekRange } from '@/lib/translations';
import type { CalendarEvent, Reminder } from '@/lib/types';
import { rollFeedback } from '@/services/haptics';
import { useEventsOnScreen } from '@/state/AppleHealthContext';
import { useCalendar } from '@/state/CalendarContext';
import { useConnect } from '@/state/ConnectContext';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, LabelType, Palette, Radius, Type } from '@/theme/skeypr';

/** The calendar draws reminders along with events. A constant, so the hook's memo holds. */
const CALENDAR_ITEMS = { reminders: true } as const;

/** The wheel on a phone. A wide window (an iPad) gets a bigger one, see wheelFor. */
const PHONE_HEPT = 320;
const STEP = 360 / 7; // one day-face of rotation
/** The one rotation the SVG is ever drawn at: Sunday's face at the bottom. The wheel view turns from here. */
const ROT0 = 90 - 0.5 * STEP;
// Wide enough for the longest tag on one line. At 64 "MON 16" was a hair too
// wide, wrapped, and its plate came out two lines tall (Eli, 2026-11-18 and
// again 2026-11-19: "the monday tab in the week is still thicker than the
// other ones").
const LABEL_W = 96;
const LABEL_H = 24;
/** Week to day: how long the turn and the grow take, how far it grows, and where its centre ends up below the stage's top. */
const ZOOM_MS = 620;
/** Week to day, a face that is not at the bottom: the turn that brings it there, and how long after the turn starts the grow may start. */
const TURN_MS = 160;
const TURN_MS_PER_FACE = 80;
const ZOOM_AFTER_TURN_MS = 100;
const ZOOM_SCALE = 3.6;
const ZOOM_CENTRE_TOP = 6;
/** The stage's bottom padding (room for the menu and the selector), also in styles.stage. */
const STAGE_PAD_BOTTOM = 154;
/** Finger travel for one face of the wheel. */
const DRAG_PX_PER_FACE = 150;
/**
 * The wheel's centre is the way in to Add: the innermost ring (HeptagonRings'
 * innerFraction, 0.3 of the radius) plus a little give for a thumb.
 */
const HUB = 0.3;
/**
 * The centre heptagon is black and carries only the all day dots (Eli,
 * 2026-11-19: "make the inner heptagon black and only have the dots appear").
 */
const HUB_INK = '#0B0B0C';
const PLUS = 44;

/**
 * Every length that follows from the wheel's size. Eli on the iPad,
 * 2026-11-21: "make the heptagon bigger". The phone's 320 sat in the middle
 * of an iPad like a stamp, so a wide window sizes the wheel to its room: most
 * of the width, or what the height leaves between the title and the menu.
 * A phone, and an iPad window narrowed to phone width, keep 320 exactly.
 */
function wheelFor(width: number, height: number, regular: boolean, topInset: number) {
  const room = Math.min(width * 0.74, height - topInset - 46 - STAGE_PAD_BOTTOM - 90);
  const HEPT = regular ? Math.round(Math.max(PHONE_HEPT, Math.min(room, 720))) : PHONE_HEPT;
  const radius = HEPT / 2 - 2;
  // The day tags and their type grow with the wheel, half as fast.
  const k = Math.min(1.5, 1 + (HEPT / PHONE_HEPT - 1) * 0.5);
  return {
    HEPT,
    k,
    /** How far the faded heptagons sit above and below. */
    GHOST_OFFSET: HEPT * 0.82,
    /** Weekday labels, just outside the ring edge. */
    LABEL_R: radius + 14 * k,
    CENTRE_R: radius * HUB * 1.15,
    /** Centre to the middle of a face, at rest. */
    APOTHEM: radius * Math.cos(Math.PI / 7),
    /** Finger travel for one face, so a bigger wheel still follows the finger. */
    DRAG: (DRAG_PX_PER_FACE * HEPT) / PHONE_HEPT,
  };
}
type Wheel = ReturnType<typeof wheelFor>;

function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}


/** "Mon 3" for each day of the week starting at `start`. */
function tagsFor(lang: Parameters<typeof dayShort>[0], start: Date): string[] {
  return Array.from({ length: 7 }, (_, i) => `${dayShort(lang, i)} ${addDays(start, i).getDate()}`);
}

type Props = {
  date?: Date;
  /** Tap a day face → drill into that day. Called when the zoom into it has finished. */
  onSelectDate?: (d: Date) => void;
  /**
   * The zoom into a day has just begun. The calendar puts the day view on
   * screen underneath right away, so it is drawn and waiting by the time
   * this view dissolves over it.
   */
  onZoomStart?: (d: Date) => void;
  /** Swipe → move to another day/week while staying in the week view. */
  onNavigate?: (d: Date) => void;
  /** Tap an event in the docked reminders bar. */
  onEventPress?: (e: CalendarEvent) => void;
  /** Tap a reminder in the docked reminders bar. */
  onReminderPress?: (r: Reminder) => void;
  /**
   * Where the day view draws the top of its funnel, in the window: its centre
   * line, the top edge and that edge's width. The zoom lands the tapped face
   * on it. Known once the day view has been on screen.
   */
  funnel?: { cx: number; topY: number; botY: number; topW: number } | null;
  /**
   * Goes up each time the day view underneath reports that it is laid out.
   * The zoom waits for it, so it never runs while the day is still being
   * built.
   */
  dayReady?: number;
};

/** The seven day tags around one wheel. They ride on it and are turned back upright. */
function DayTags({ labels, activeDay, upright, fade, mode, wheel }: { labels: string[]; activeDay: number; upright: object; fade: object; mode: 'light' | 'dark'; wheel: Wheel }) {
  const { HEPT, LABEL_R, k } = wheel;
  const w = LABEL_W * k;
  const h = LABEL_H * k;
  return (
    <>
      {labels.slice(0, 7).map((label, i) => {
        const a = ((ROT0 + (i + 0.5) * STEP) * Math.PI) / 180;
        const x = HEPT / 2 + LABEL_R * Math.cos(a);
        const y = HEPT / 2 + LABEL_R * Math.sin(a);
        return (
          <Animated.View key={`d${i}`} pointerEvents="none" style={[styles.dayLabel, { left: x - w / 2, top: y - h / 2, width: w, height: h }, upright]}>
            <Animated.View style={fade}>
              <Text numberOfLines={1} style={[styles.dayLabelText, { fontFamily: LabelType.dayFont[mode], fontSize: LabelType.daySize[mode] * k }, i === activeDay && styles.dayLabelActive, i === activeDay && { fontSize: 14 * k }]}>
                {label}
              </Text>
            </Animated.View>
          </Animated.View>
        );
      })}
    </>
  );
}

export function WeekView({ date, onSelectDate, onNavigate, onZoomStart, funnel, dayReady = 0 }: Props) {
  const { events: stored } = useCalendar();
  const events = useEventsOnScreen(stored, CALENDAR_ITEMS);
  const { lang, t } = useLanguage();
  const connect = useConnect();
  const waiting = connect.proposals.length;
  const day = useMemo(() => date ?? new Date(), [date]);
  const weekStart = useMemo(() => getWeekStart(day), [day]);
  const range = useMemo(() => weekRange(lang, weekStart, getWeekEnd(day)), [lang, day, weekStart]);
  const mode = useColorScheme() === 'light' ? 'light' : 'dark';
  // "Mon 3": the day and its date, so the wheel reads without the title (Eli, 2026-10-31).
  const dayLabels = useMemo(() => tagsFor(lang, weekStart), [lang, weekStart]);
  // The weeks either side carry their tags too, unseen at rest, so that when a
  // week rolls in its dates roll in with it (Eli, 2026-11-19: "the dates just
  // sort of appear lets have them already be on the top and bottom weeks so
  // that they roll in too").
  const prevLabels = useMemo(() => tagsFor(lang, addDays(weekStart, -7)), [lang, weekStart]);
  const nextLabels = useMemo(() => tagsFor(lang, addDays(weekStart, 7)), [lang, weekStart]);
  // The wheel colors in from COLLECTED data — the events actually on the week —
  // not the planned schedule (that colored version lives in Settings while the
  // user builds their perfect week).
  const elementBands = useMemo(() => sundialBandsFromEvents(events, weekStart), [events, weekStart]);
  const prevElementBands = useMemo(() => sundialBandsFromEvents(events, addDays(weekStart, -7)), [events, weekStart]);
  const nextElementBands = useMemo(() => sundialBandsFromEvents(events, addDays(weekStart, 7)), [events, weekStart]);
  // Holidays and all-day events are dots in the centre heptagon, on their day.
  const allDayDots = useMemo(() => sundialDotsFromEvents(events, weekStart), [events, weekStart]);
  const activeDay = day.getDay();
  // Active day's face at the bottom (90°).
  const rot = 90 - (activeDay + 0.5) * STEP;
  const prevWeekStart = useMemo(() => addDays(weekStart, -7), [weekStart]);
  const nextWeekStart = useMemo(() => addDays(weekStart, 7), [weekStart]);

  // reel = vertical week shift (−1…1). wheel = the wheel's rotation in
  // degrees, owned by the UI thread.
  //
  // Rebuilt 2026-11-04 after Eli's "it's still doing the glitch". Measured
  // frame by frame: a time based turn started the instant the finger lifted,
  // and the first frame drawn was already a fifth of the way round. So the
  // wheel now follows the finger (one face per DRAG_PX_PER_FACE points) and
  // settles to the nearest face on release, from where the finger left it.
  // The SVG is drawn once at a fixed base rotation (ROT0) and only this one
  // shared value turns it; the weekday labels ride on the wheel and are
  // counter rotated. A React commit never moves anything.
  const reel = useSharedValue(0);
  const wheel = useSharedValue(-activeDay * STEP);
  const wheelTarget = useSharedValue(-activeDay * STEP); // always a multiple of STEP
  const dragStart = useSharedValue(0);
  const axis = useSharedValue(0); // 0 undecided, 1 turning the wheel, 2 reeling weeks
  const turnTo = (target: number) => {
    wheelTarget.value = target;
    wheel.value = withTiming(target, { duration: 260, easing: Easing.out(Easing.quad) });
  };
  // The wheel settled on a new face: that day becomes the day. Saturday to
  // Sunday is one more face round, never six back, so the target is continuous.
  const commitTurn = (target: number) => {
    const faces = Math.round((target - wheelTarget.value) / STEP);
    wheelTarget.value = target;
    if (faces === 0) return;
    rollFeedback('tick');
    onNavigate?.(addDays(day, -faces));
  };
  const commitWeek = (dir: 1 | -1) => {
    onNavigate?.(addDays(day, dir * 7));
  };
  // Vertical swipe: push the reel one slot, current into the faded slot in the
  // swipe direction, the opposite faded heptagon up to the foreground.
  const changeWeek = (dir: 1 | -1) => {
    rollFeedback('swipe');
    reel.value = withTiming(dir, { duration: 340 }, (finished) => {
      if (!finished) return;
      runOnJS(commitWeek)(dir);
    });
  };
  // The reel goes back to rest the moment the new week has been rendered, and
  // not on a timer: for the 64 ms the timer allowed, the wheel in front was
  // the "next" one already repainted for the week after, and once the weeks
  // either side carried their dates that showed as a flash of the wrong
  // dates (seen on the simulator, 2026-11-19).
  const weekKey = weekStart.getTime();
  useLayoutEffect(() => {
    reel.value = 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weekKey]);

  // The centre is not a button (Eli, 2026-11-01): Add is in the bar at the bottom.
  // Eli, 2026-11-18: "the day that i click on should be smoothly zoomed into
  // and brought about to be the bottom one". The wheel turns the short way
  // until that face is at the bottom while the whole wheel grows about its
  // centre and rises, so the face ends up filling the screen the way the day
  // view draws it. Only then does the day view take over.
  const zoom = useSharedValue(0);
  const zooming = useRef(false);
  /** The zoom, held until the day view underneath is drawn. */
  const pendingZoom = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!pendingZoom.current) return;
    // One more frame, so the day's own first paint is out of the way.
    const id = requestAnimationFrame(() => requestAnimationFrame(() => pendingZoom.current?.()));
    return () => cancelAnimationFrame(id);
  }, [dayReady]);
  const [stageH, setStageH] = useState(0);
  // The stage's top edge in the window, to aim the zoom at the day's funnel.
  const stageRef = useRef<ViewInstance | null>(null);
  const [stageY, setStageY] = useState<number | null>(null);
  // Eli, 2026-11-19: "the very top of the weekly view has a very hard cutoff i
  // want it to be like the bottom with the date and the top setting menus
  // being islands". The stage used to start under the title and clip the week
  // above there in a straight line. It now reaches the top of the screen: it
  // is pulled up by the title's height and the status bar's, and padded by the
  // same, so the wheel has not moved. The date floats on it as a pill.
  const insets = useSafeAreaInsets();
  const [titleH, setTitleH] = useState(46);
  const lift = titleH + insets.top;
  const layout = useLayout();
  const wheelSize = useMemo(
    () => wheelFor(layout.width, layout.height, layout.regular, insets.top),
    [layout.width, layout.height, layout.regular, insets.top],
  );
  const { HEPT, GHOST_OFFSET, CENTRE_R, APOTHEM, DRAG } = wheelSize;
  // A number, not a Date: the worklet below carries it to the UI thread and back.
  const openDay = (at: number) => onSelectDate?.(new Date(at));
  const handleTap = (x: number, y: number) => {
    if (Math.hypot(x - HEPT / 2, y - HEPT / 2) <= CENTRE_R || zooming.current) return;
    const i = faceIndexForPoint(x, y, HEPT, rot);
    const picked = addDays(weekStart, i).getTime();
    zooming.current = true;
    rollFeedback('tick');
    const want = -i * STEP;
    const diff = ((((want - wheelTarget.value) % 360) + 540) % 360) - 180;
    const faces = Math.round(Math.abs(diff) / STEP);
    // Eli, 2026-11-22: "if i click a day that currently not in the bottom most
    // position i want the week to rotate depending on what side it lays on. if
    // its towards the right it will spin that side clockwise this animation
    // should be first and then the zoom in animation should happen". Then, on
    // build 79, where the grow waited for the turn to land and 200 ms more: "i
    // dont want the wheel to finish turning. so make the zoom in delay only
    // 0.1 seconds". The turn starts at the tap, the short way (a face on the
    // right comes down clockwise, one on the left anticlockwise), and the grow
    // starts ZOOM_AFTER_TURN_MS later, while the wheel is still turning.
    const tappedAt = Date.now();
    if (faces > 0) {
      // A local, not a read back: a shared value written from here is not yet
      // what a read from here returns, and the turn then went nowhere.
      const target = wheelTarget.value + diff;
      wheelTarget.value = target;
      wheel.value = withTiming(target, { duration: TURN_MS + TURN_MS_PER_FACE * faces, easing: Easing.inOut(Easing.cubic) });
    }
    onZoomStart?.(new Date(picked));
    // The day view mounts underneath on that call, and building it keeps the
    // phone busy for a moment. A zoom started in the same breath plays through
    // that stall and reads as a jump, not a zoom (Eli on build 73: "the zoom in
    // animation on the week to day is a bit odd ... we still need the zooming
    // animation"; two frames of waiting were enough on the simulator and not
    // on his phone). So the zoom is held here and let go when the day view
    // says it is laid out (dayReady), or after half a second if it never does.
    pendingZoom.current = () => {
      pendingZoom.current = null;
      const wait = faces > 0 ? Math.max(0, ZOOM_AFTER_TURN_MS - (Date.now() - tappedAt)) : 0;
      zoom.value = withDelay(
        wait,
        withTiming(1, { duration: ZOOM_MS, easing: Easing.inOut(Easing.cubic) }, (finished) => {
          if (finished) runOnJS(openDay)(picked);
        }),
      );
    };
    setTimeout(() => pendingZoom.current?.(), 500);
  };

  const tap = Gesture.Tap().onEnd((e) => runOnJS(handleTap)(e.x, e.y));
  const pan = Gesture.Pan()
    .minDistance(12)
    .onBegin(() => {
      cancelAnimation(wheel);
      dragStart.value = wheel.value;
      axis.value = 0;
    })
    .onUpdate((e) => {
      if (axis.value === 0) axis.value = Math.abs(e.translationX) >= Math.abs(e.translationY) ? 1 : 2;
      if (axis.value === 1) wheel.value = dragStart.value + e.translationX * (STEP / DRAG);
    })
    .onEnd((e) => {
      if (axis.value === 2) {
        if (Math.abs(e.translationY) > 24) runOnJS(changeWeek)(e.translationY < 0 ? 1 : -1);
        return;
      }
      const base = wheelTarget.value;
      const v = e.velocityX * (STEP / DRAG); // degrees per second, the finger's own speed
      const thrown = wheel.value + v * 0.1;
      const target = Math.max(base - STEP, Math.min(base + STEP, Math.round(thrown / STEP) * STEP));
      // A spring that starts at the finger's speed: no step at the release.
      wheel.value = withSpring(target, { velocity: v, damping: 28, stiffness: 220, mass: 1, overshootClamping: true });
      runOnJS(commitTurn)(target);
    });
  const gesture = Gesture.Race(tap, pan);

  // A day set from elsewhere (the day view, Today): turn the short way to the
  // matching face. After a swipe or a tap the target already matches and this
  // finds nothing to do.
  useEffect(() => {
    if (zooming.current) return;
    const want = -activeDay * STEP;
    const diff = ((((want - wheelTarget.value) % 360) + 540) % 360) - 180;
    if (Math.abs(diff) < 0.001) return;
    turnTo(wheelTarget.value + diff);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDay]);

  // The wheel's centre sits in the middle of the stage's free room. Zoomed,
  // it rides up to where the day view keeps the point its days turn about,
  // just under the title, so the bottom face lands where the day is drawn.
  //
  // Eli, 2026-11-19: "when we zoom in have the top of the day calendar match
  // the day were zooming into". The day's funnel is a wedge of the same angle
  // as a face, so there is one zoom that lays the face's inner edge exactly
  // on the funnel's top edge: the wheel's centre goes to the point the
  // funnel's sides meet at, and it grows until the hub edge is the funnel's
  // top. Before the day view has been seen once, the old fixed numbers stand.
  const aim = funnel && stageY !== null && stageH > 0 ? funnel : null;
  // Eli on build 74: "right now its only moving the piece up i need it to
  // zoom in". Landing the hub edge on the funnel's top with the wheel's centre
  // on the funnel's apex fixed the scale at about 1.7, which reads as a slide
  // upward. The face now grows until it IS the day: its inner edge on the
  // funnel's top edge and its outer edge on the funnel's bottom edge, about
  // five times its size. The centre goes wherever that puts it, well above
  // the screen. The face ends wider than the funnel, which is fine: it is the
  // rows that line up, top to bottom, as the week fades into the day.
  const zoomScale = aim ? (aim.botY - aim.topY) / ((1 - HUB) * APOTHEM) : ZOOM_SCALE;
  const apexY = aim ? aim.topY - HUB * APOTHEM * zoomScale : 0;
  const restY = (stageY ?? 0) + lift + (stageH - lift - STAGE_PAD_BOTTOM) / 2;
  const rise = aim ? apexY - restY : stageH > 0 ? -((stageH - lift - STAGE_PAD_BOTTOM) / 2 - ZOOM_CENTRE_TOP) : -260;
  const reelStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -reel.value * GHOST_OFFSET + zoom.value * rise }, { scale: 1 + zoom.value * (zoomScale - 1) }],
  }));
  /**
   * The whole week dissolves over the last part of the zoom (Eli, 2026-11-19:
   * "have the day dissolve towards the end so it feels smoother it should be
   * a clean fade out / fade in"). The day view is already drawn underneath
   * (onZoomStart), so this fading out IS the day fading in: one cross fade,
   * with no empty frame between. The first try dissolved the week and only
   * then mounted the day, and the simulator showed a third of a second of
   * bare background while the day was being built.
   */
  const dissolve = useAnimatedStyle(() => ({ opacity: interpolate(zoom.value, [0.68, 1], [1, 0], Extrapolation.CLAMP) }));
  /** The weeks either side, and the day tags, clear out of the way as it grows. */
  const zoomFade = useAnimatedStyle(() => ({ opacity: 1 - Math.min(1, zoom.value * 2.5) }));
  const mainOpacity = useAnimatedStyle(() => ({ opacity: interpolate(reel.value, [-1, 0, 1], [0.2, 1, 0.2]) }));
  const topOpacity = useAnimatedStyle(() => ({ opacity: interpolate(reel.value, [-1, 0, 1], [1, 0.2, 0]) }));
  const bottomOpacity = useAnimatedStyle(() => ({ opacity: interpolate(reel.value, [-1, 0, 1], [0, 0.2, 1]) }));
  // The tags of the week in front fade as it rolls away, and the tags of the
  // week rolling in arrive with it. At rest only the front week's are seen.
  const mainTags = useAnimatedStyle(() => ({ opacity: (1 - Math.min(1, Math.abs(reel.value))) * (1 - Math.min(1, zoom.value * 2.5)) }));
  const topTags = useAnimatedStyle(() => ({ opacity: interpolate(reel.value, [-1, 0], [1, 0], Extrapolation.CLAMP) }));
  const bottomTags = useAnimatedStyle(() => ({ opacity: interpolate(reel.value, [0, 1], [0, 1], Extrapolation.CLAMP) }));
  const wheelStyle = useAnimatedStyle(() => ({ transform: [{ rotateZ: `${wheel.value}deg` }] }));
  const labelStyle = useAnimatedStyle(() => ({ transform: [{ rotateZ: `${-wheel.value}deg` }] }));

  return (
    <Animated.View style={[styles.fill, dissolve]}>
    <Screen still wide={layout.regular}>
      <View style={styles.titleRow} pointerEvents="none" onLayout={(e) => setTitleH(e.nativeEvent.layout.height)}>
        <Text style={styles.titleIsland}>{range}</Text>
      </View>

      <View
        ref={stageRef}
        style={[styles.stage, { marginTop: -lift, paddingTop: lift }]}
        onLayout={(e) => {
          setStageH(e.nativeEvent.layout.height);
          stageRef.current?.measureInWindow((_x: number, y: number) => {
            if (Number.isFinite(y)) setStageY(y);
          });
        }}>
        <GestureDetector gesture={gesture}>
          <Animated.View style={[styles.heptWrap, { width: HEPT, height: HEPT }, reelStyle]}>
            {/* Faded previous week (top). */}
            <Animated.View style={[StyleSheet.absoluteFill, styles.ghostHold, zoomFade]} pointerEvents="none">
            <Animated.View style={[styles.ghost, { width: HEPT, height: HEPT, transform: [{ translateY: -GHOST_OFFSET }] }, topOpacity]} pointerEvents="none">
              <Animated.View style={wheelStyle}>
                <HeptagonRings size={HEPT} rings={8} variant="filled" rotation={ROT0} solidHub hubFill={HUB_INK} />
                <HeptagonElementBands size={HEPT} rotation={ROT0} bands={prevElementBands} />
                <DayTags labels={prevLabels} activeDay={activeDay} upright={labelStyle} fade={topTags} mode={mode} wheel={wheelSize} />
              </Animated.View>
            </Animated.View>

            {/* Faded next week (bottom). */}
            <Animated.View style={[styles.ghost, { width: HEPT, height: HEPT, transform: [{ translateY: GHOST_OFFSET }] }, bottomOpacity]} pointerEvents="none">
              <Animated.View style={wheelStyle}>
                <HeptagonRings size={HEPT} rings={8} variant="filled" rotation={ROT0} solidHub hubFill={HUB_INK} />
                <HeptagonElementBands size={HEPT} rotation={ROT0} bands={nextElementBands} />
                <DayTags labels={nextLabels} activeDay={activeDay} upright={labelStyle} fade={bottomTags} mode={mode} wheel={wheelSize} />
              </Animated.View>
            </Animated.View>
            </Animated.View>

            {/* Foreground (current) heptagon — centered, on top. Day labels sit outside; no center date. */}
            <Animated.View style={mainOpacity}>
              <Animated.View style={wheelStyle}>
                <HeptagonRings size={HEPT} rings={8} variant="filled" rotation={ROT0} solidHub hubFill={HUB_INK} />
                {/* Element schedules painted onto their day faces, the perfect week.
                    Same base rotation as the rings, so the sections track the days. */}
                <HeptagonElementBands size={HEPT} rotation={ROT0} bands={elementBands} dots={allDayDots} />
                <HeptagonDays size={HEPT} labels={[]} rotation={ROT0} hubFraction={HUB} />
                {/* Weekday labels ride on the wheel and are counter rotated to stay upright. */}
                <DayTags labels={dayLabels} activeDay={activeDay} upright={labelStyle} fade={mainTags} mode={mode} wheel={wheelSize} />
              </Animated.View>
              {/* The centre shows how many assistant suggestions are waiting in Add. */}
              <View style={styles.center} pointerEvents="none" accessible={waiting > 0} accessibilityLabel={waiting ? t('week.waiting').replace('{n}', String(waiting)) : undefined}>
                {waiting > 0 ? (
                  <View style={[styles.badge, { top: HEPT / 2 - PLUS / 2 - 6, left: HEPT / 2 + PLUS / 2 - 12 }]}>
                    <Text style={styles.badgeText}>{waiting > 9 ? '9+' : waiting}</Text>
                  </View>
                ) : null}
              </View>
            </Animated.View>
          </Animated.View>
        </GestureDetector>
      </View>
    </Screen>
    </Animated.View>
  );
}


const styles = StyleSheet.create({
  fill: { flex: 1 },
  // Above the stage, which is drawn after it and now reaches up behind it.
  titleRow: { alignItems: 'center', paddingTop: 6, paddingBottom: 6, zIndex: 2 },
  // The same island as the selector at the bottom: card, a full border, a pill.
  titleIsland: {
    fontFamily: Fonts.serif,
    color: Palette.text,
    fontSize: Type.screenTitle,
    backgroundColor: Palette.card,
    borderWidth: 1,
    borderColor: Palette.text,
    borderRadius: Radius.pill,
    overflow: 'hidden',
    paddingHorizontal: 16,
    paddingVertical: 3,
  },
  // flex:1 keeps the sundial centred + responsive. Nothing is docked below it
  // any more (Eli, 2026-11-14); the bottom keeps room for the heptagon menu
  // and the mode selector on top of it (2026-11-17).
  stage: { flex: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', paddingBottom: STAGE_PAD_BOTTOM },
  heptWrap: { alignItems: 'center', justifyContent: 'center' },
  ghostHold: { alignItems: 'center', justifyContent: 'center' },
  ghost: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
  },
  center: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerDate: { fontFamily: Fonts.serif, color: Palette.text, fontSize: 24 },
  dayLabel: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  // Eli, 2026-11-17: "the day tags are blending into the background". They
  // lie over the faded wheels of the weeks either side, whose rings ran
  // through the letters. Each tag now stands on a plate of the background
  // colour, and today is white on green instead of green on those rings.
  dayLabelText: { fontFamily: Fonts.serif, color: Palette.text, fontSize: 13, backgroundColor: Palette.bg, paddingHorizontal: 5, paddingVertical: 1, borderRadius: 7, overflow: 'hidden' },
  dayLabelActive: { fontFamily: Fonts.serifBold, color: Palette.onAccent, backgroundColor: Palette.green, fontSize: 14 },
  badge: {
    position: 'absolute',
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 5,
    backgroundColor: Palette.green,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 12 },
});
