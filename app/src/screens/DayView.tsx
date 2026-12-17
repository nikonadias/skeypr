import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { formatEventTime } from '@/components/RemindersBar';
import { useLayout } from '@/components/useLayout';
import { HourNoteSheet } from '@/components/day/HourNoteSheet';
import { PyramidTimeline, funnelCorners, type HourWeather, type PyramidEvent } from '@/components/geometry/PyramidTimeline';
import { Screen } from '@/components/Screen';
import { useTempUnit, useWeatherForecast } from '@/components/WeatherChip';
import { dayKey, eventsForDay, isAllDay, isSameDay, spilloverEventsForDay, spilloverHours } from '@/lib/calendarUtils';
import { markedHoursForDate } from '@/services/hourNotes';
import { halfRowsFor, sleepWindowFromElements, useSleepWindow } from '@/services/sleepWindow';
import { isAppleHealthEvent } from '@/services/sync/specs';
import { useEventsOnScreen } from '@/state/AppleHealthContext';
import { useUserText } from '@/state/UserTextContext';
import { useHourNotes } from '@/state/HourNotesContext';
import { eventPyramidPieces } from '@/lib/elementBands';
import { hourlyForDate, showTemp } from '@/services/weather';
import { dayShort, monthShort } from '@/lib/translations';
import type { CalendarEvent, Reminder } from '@/lib/types';
import { useCalendar } from '@/state/CalendarContext';
import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette } from '@/theme/skeypr';

/** The calendar draws reminders along with events. A constant, so the hook's memo holds. */
const CALENDAR_ITEMS = { reminders: true } as const;

type Props = {
  /** The focused day. Defaults to today. */
  date?: Date;
  /** Reserved for date navigation (kept for API parity with the other views). */
  onSelectDate?: (d: Date) => void;
  /** Tap an event (pyramid bar or reminders-bar row) to open it. */
  onEventPress?: (e: CalendarEvent) => void;
  /** Tap a reminder in the docked reminders bar. */
  onReminderPress?: (r: Reminder) => void;
  /** Tap an hour that hasn't happened yet → create an event starting there. */
  onAddEvent?: (date: Date, hour: number) => void;
  /** The page width the pager gives each day; the pyramid fills it. */
  width?: number;
  /** Where the funnel sits on its page: its centre line, top and bottom, and both widths. */
  onFunnel?: (f: DayFunnel) => void;
  /** A neighbour in the day fan, not the day in front. */
  side?: boolean;
  /**
   * One sheet of the day for the fan (see PyramidTimeline's `part`). The top
   * sheet, 'labels', carries the date header and the text boxes; the base
   * keeps the header's room but not its words, so a neighbour's funnel can
   * never lie over the date.
   */
  part?: 'base' | 'labels';
};

/**
 * The day's funnel carries no all day labels any more (Eli, 2026-11-18:
 * "whenever there is a holiday it pushes the day down"). Each label took a
 * line above the funnel, so a day with a holiday was drawn lower and shorter
 * than its neighbours and its face in the fan was a different size. They are
 * read out in the line above the selector instead (CalendarTicker), and the
 * List view opens them.
 */
const NO_ALL_DAY: readonly never[] = [];

export type DayFunnel = { cx: number; topY: number; botY: number; topW: number; botW: number };

export function DayView({ date, onEventPress, onAddEvent, width, onFunnel, side, part }: Props) {
  const labelsOnly = part === 'labels';
  const baseOnly = part === 'base';
  const { events: stored, elements } = useCalendar();
  const events = useEventsOnScreen(stored, CALENDAR_ITEMS);
  const { lang } = useLanguage();
  const { tx } = useUserText();
  // The pyramid fills the width it is given (it was a fixed 344 pt), held to
  // a readable size on an iPad or an unfolded Duo.
  const { width: windowW } = useLayout();
  // The drawing spans the whole page so the face can run to the screen's edges.
  const pyramidW = Math.min(width ?? windowW, 760);
  const day = useMemo(() => date ?? new Date(), [date]);
  const dayString = dayKey(day);
  const { notes } = useHourNotes();
  const markedHours = useMemo(() => markedHoursForDate(notes, dayString), [notes, dayString]);
  const [noteHour, setNoteHour] = useState<number | null>(null);
  // The hours asleep take half the room, only where both sides of a row sleep.
  // Read from the Sleep category in the person's week, so editing it moves this,
  // unless they accepted measured hours in Settings.
  const [acceptedSleep] = useSleepWindow();
  const halfRows = useMemo(() => halfRowsFor(acceptedSleep ?? sleepWindowFromElements(elements)), [acceptedSleep, elements]);
  // The pyramid used to be a hard 500pt. On a phone where the header + docked
  // events panel do not leave 500pt, flex shrank the DOCK instead — eating the
  // padding it reserves for the floating clock, which then sat on top of the
  // first event card. Sizing to the measured slot keeps the dock intact.
  const [pyramidH, setPyramidH] = useState(500);
  const dayEvents = useMemo(() => eventsForDay(events, day), [events, day]);
  // Holidays and anything else that lasts the whole day are not blocks of time:
  // each is a label with a colour dot at the top of the calendar (Eli, 2026-11-01).
  const allDayEvents = useMemo(() => dayEvents.filter(isAllDay), [dayEvents]);
  const timedEvents = useMemo(() => dayEvents.filter((e) => !isAllDay(e)), [dayEvents]);
  // Yesterday's events that run past midnight: their early hours belong to this morning.
  const spillEvents = useMemo(() => spilloverEventsForDay(events, day), [events, day]);
  const forecast = useWeatherForecast();
  const tempUnit = useTempUnit();

  // Tick (slow) so the now-marker tracks the current time.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  const isToday = isSameDay(day, now);
  const hourNow = now.getHours() + now.getMinutes() / 60;
  const nowRow = isToday ? (hourNow < 12 ? hourNow : 24 - hourNow) : undefined;
  const nowSide: 'am' | 'pm' | undefined = isToday ? (hourNow < 12 ? 'am' : 'pm') : undefined;

  // Every event on the pyramid: placed on its AM/PM side (not the centre line),
  // each in its own color, tappable → detail. Reuses the element-band splitter
  // so an event straddling noon (or wrapping past midnight) is drawn as one
  // piece per half, exactly like the bands beneath it; only the piece holding
  // the start carries the title, so one event yields one label.
  const pyramidEvents: PyramidEvent[] = useMemo(
    () => [
      ...spillEvents.flatMap((e) =>
        eventPyramidPieces(0, spilloverHours(e)).map((piece, si) => ({
          ...piece,
          label: si === 0 ? (isAppleHealthEvent(e) ? e.title : tx(e.title)) : undefined,
          sub: si === 0 ? formatEventTime(spilloverHours(e)) : undefined,
          color: e.color,
          onPress: isAppleHealthEvent(e) ? undefined : () => onEventPress?.(e),
        })),
      ),
      ...timedEvents.flatMap((e) =>
        eventPyramidPieces(e.startTime, e.duration).map((piece, si) => ({
          ...piece,
          // Apple Health never goes to the translator: its titles are already in the person's language.
          label: si === 0 ? (isAppleHealthEvent(e) ? e.title : tx(e.title)) : undefined,
          sub: si === 0 ? formatEventTime(e.startTime) : undefined,
          color: e.color,
          onPress: isAppleHealthEvent(e) ? undefined : () => onEventPress?.(e),
        })),
      ),
    ],
    [spillEvents, timedEvents, onEventPress, tx],
  );

  const allDayLines = useMemo(
    () => allDayEvents.map((e) => ({ label: tx(e.title), color: e.color, onPress: () => onEventPress?.(e) })),
    [allDayEvents, onEventPress, tx],
  );

  // Each day is a true face of the week's heptagon (Eli, 2026-11-14): its two
  // sides spread 360/7 degrees, so the days either side touch it edge to edge
  // when the fan turns one seventh of a circle per day. The funnel keeps its
  // full height and narrow top; at that angle its bottom is wider than the
  // phone, so it runs off both edges, a close up of one face of the wheel.
  // Bars and titles are laid out within the screen.
  const FACE_HALF = Math.PI / 7;
  const faceH = pyramidH;
  const faceTop = funnelCorners(pyramidW, faceH, NO_ALL_DAY.length).topY;
  const faceBotW = 70 + 2 * (faceH - 6 - faceTop) * Math.tan(FACE_HALF);

  // Tell the pager where the funnel is, so the days either side can be laid
  // against its slanted edges. Worked out from layout, never measured on
  // screen: a measurement taken mid animation (the zoom in, a turn of the fan)
  // comes back scaled or rotated.
  const insets = useSafeAreaInsets();
  const [wrapY, setWrapY] = useState<number | null>(null);
  const allDayCount = NO_ALL_DAY.length;
  useEffect(() => {
    if (!onFunnel || wrapY === null) return;
    const c = funnelCorners(pyramidW, faceH, allDayCount, 70, faceBotW);
    const top = insets.top + wrapY;
    onFunnel({ cx: (width ?? windowW) / 2, topY: top + c.topY, botY: top + c.botY, topW: c.topW, botW: c.botW });
  }, [onFunnel, pyramidW, faceH, faceBotW, allDayCount, wrapY, insets.top, width, windowW]);

  // Per-hour weather for this day (hour 0–23 → temperature + condition code),
  // fed to the pyramid so every hour row carries its own emblem and degrees.
  const hourWeather = useMemo(() => {
    const map: Record<number, HourWeather> = {};
    for (const h of hourlyForDate(forecast, day)) {
      const hr = parseInt(h.time.slice(11, 13), 10);
      if (Number.isFinite(hr)) map[hr] = { temp: showTemp(h.temp, tempUnit), code: h.code };
    }
    return map;
  }, [forecast, day, tempUnit]);

  // An hour is "past" once it has fully elapsed — a day before today, or an
  // earlier hour of today. The hour in progress counts as live: tapping 3 PM at
  // 3:20 is far more likely to mean "put something here" than "log what just
  // happened".
  const hourHasPassed = (hour: number) =>
    new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour + 1).getTime() <= now.getTime();

  // Tap an hour: a past one asks what happened, anything from this hour onward
  // goes straight to creating an event there. An hour that already carries a
  // note always opens the note, whichever side of now it falls on, so nothing
  // written earlier becomes unreachable. Long-press is the way back to the note
  // sheet on an hour that hasn't happened yet.
  const pressHour = (hour: number) => {
    if (hourHasPassed(hour) || markedHours.includes(hour) || !onAddEvent) setNoteHour(hour);
    else onAddEvent(day, hour);
  };
  // Eli, 2026-11-22: "instead of a single tap we are gonna require a double
  // tap". One tap on an hour does nothing; a second on the same hour inside
  // 400 ms does what a tap used to. Holding an hour still opens its note.
  const lastTap = useRef({ hour: -1, at: 0 });
  const tapHour = (hour: number) => {
    const at = Date.now();
    const again = lastTap.current.hour === hour && at - lastTap.current.at < 400;
    lastTap.current = again ? { hour: -1, at: 0 } : { hour, at };
    if (again) pressHour(hour);
  };

  return (
    <Screen still clear passTouches={labelsOnly}>
      {/* A day off to the side of the fan keeps its header's room but not its words. */}
      <View
        style={[styles.header, baseOnly ? styles.unseen : null]}
        pointerEvents={side || baseOnly ? 'none' : 'auto'}
        importantForAccessibility={side || baseOnly ? 'no-hide-descendants' : 'auto'}
        accessibilityElementsHidden={side || baseOnly}>
        <View style={styles.headerRow}>
          <Text style={styles.headerDate}>
            {/* Eli, 2026-11-22: "on the daily view i have no way of knowing what day of the week it is". */}
            {dayShort(lang, day.getDay())} {monthShort(lang, day.getMonth())} {day.getDate()} {day.getFullYear()}
          </Text>
        </View>
        {/* No clock here — the calendar's bottom control bar already shows the
            live time; a header clock duplicated it in the day view. */}
      </View>

      <View
        style={styles.pyramidWrap}
        pointerEvents={labelsOnly ? 'none' : 'auto'}
        onLayout={(e) => {
          setPyramidH(e.nativeEvent.layout.height);
          setWrapY(e.nativeEvent.layout.y);
        }}>
        {/* No planned-schedule bands — the day colors in only from the events
            actually logged on it (drawn as the colored channel bars), matching
            the week sundial. The planned "perfect week" stays in Settings. */}
        <PyramidTimeline
          width={pyramidW}
          height={faceH}
          bottomWidth={faceBotW}
          bleed={Math.max(0, Math.ceil((faceBotW - pyramidW) / 2) + 2)}
          events={pyramidEvents}
          hourWeather={hourWeather}
          nowRow={nowRow}
          nowSide={nowSide}
          markedHours={markedHours}
          halfRows={halfRows}
          allDay={NO_ALL_DAY}
          part={part}
          onHourPress={tapHour}
          onHourLongPress={setNoteHour}
        />
        {/* The pyramid draws its titles in SVG, which VoiceOver cannot read.
            With the events panel gone (Eli, 2026-11-14) this is how each event
            on the day stays reachable: one button per event, kept to a point
            on the screen so nothing shows. */}
        {labelsOnly ? null : (
        <View style={styles.spoken} importantForAccessibility={side ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={side}>
          {[...allDayEvents, ...spillEvents, ...timedEvents].map((e, i) => (
            <Pressable
              key={`${e.id}:${i}`}
              onPress={isAppleHealthEvent(e) ? undefined : () => onEventPress?.(e)}
              accessibilityRole="button"
              accessibilityLabel={`${isAppleHealthEvent(e) ? e.title : tx(e.title)}${isAllDay(e) ? '' : `, ${formatEventTime(e.startTime)}`}`}
              style={styles.spokenItem}
            />
          ))}
        </View>
        )}
      </View>

      <HourNoteSheet
        visible={!labelsOnly && noteHour !== null}
        date={dayString}
        hour={noteHour}
        onClose={() => setNoteHour(null)}
        onAddEvent={
          onAddEvent
            ? (hour) => {
                setNoteHour(null);
                onAddEvent(day, hour);
              }
            : undefined
        }
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { alignItems: 'center', marginTop: 8, gap: 2 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  headerDate: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 22 },
  // The bottom is the heptagon menu's, with the Month, Week, Day, List
  // selector sitting on top of it (Eli, 2026-11-17).
  pyramidWrap: { flex: 1, alignItems: 'center', marginTop: 4, marginBottom: 174 },
  unseen: { opacity: 0 },
  spoken: { position: 'absolute', left: 0, top: 0, width: 1, height: 1, overflow: 'hidden' },
  spokenItem: { position: 'absolute', width: 1, height: 1 },
});
