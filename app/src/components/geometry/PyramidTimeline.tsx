import React from 'react';
import { useColorScheme } from 'react-native';
import Svg, { Circle, Defs, G, Line, LinearGradient, Polygon, Polyline, Rect, Stop, Text as SvgText } from 'react-native-svg';

import { contrastRatio } from '@/lib/contrast';
import { packPyramidLanes, type PyramidBand } from '@/lib/elementBands';
import { weatherCategory, type WeatherCategory } from '@/services/weather';
import { Fonts, LabelType, Lines, Palette, faces } from '@/theme/skeypr';

/** PM hours down the left edge, AM hours down the right edge (top = midnight, bottom = noon). */
/**
 * Which side the morning is on: -1 left, 1 right. Left since 2026-11-18 (Eli:
 * "shift the morning to the left side and then afternoon to the right side of
 * the day and week"); it was the right. Every side decision in this file goes
 * through this one number, and the week wheel's bands make the same choice in
 * HeptagonElementBands.
 */
const AM_SIGN: 1 | -1 = -1;
const sideSign = (side: 'am' | 'pm' | undefined) => (side === 'pm' ? -AM_SIGN : AM_SIGN);

const PM_HOURS = ['12 AM', '11 PM', '10 PM', '9 PM', '8 PM', '7 PM', '6 PM', '5 PM', '4 PM', '3 PM', '2 PM', '1 PM', '12 PM'];
const AM_HOURS = ['12 AM', '1 AM', '2 AM', '3 AM', '4 AM', '5 AM', '6 AM', '7 AM', '8 AM', '9 AM', '10 AM', '11 AM', '12 PM'];

/**
 * Medial strip reserved, either side of the middle line, for the hour label and
 * its weather emblem + temperature. Event lanes start outboard of it, which is
 * what stops a bar from sitting on top of the time axis. The weather stacks
 * (emblem over degrees) rather than running side by side precisely to keep this
 * narrow — an hour row is ~40px tall and only 35px wide at midnight, so the
 * spare room is vertical.
 */
const GUTTER = 44;
/**
 * The two spines sit this far either side of the centre. 36 px apart (Eli,
 * 2026-11-22: "move the middle portion out a bit and have the weather inside
 * so it would be like a double internal row"; it was 10 px since 2026-11-14).
 * Between them run two columns of weather, PM's and AM's, each on its own
 * side of the centre; the hour labels sit outside, as before.
 */
const SPINE = 18;
/** All-day labels above the calendar, and the height of each. */
const MAX_ALL_DAY_LABELS = 3;
const ALL_DAY_LABEL_H = 13;
/** A title starts this far past its bar's outer edge; it may lie over the funnel. */
const LABEL_GAP = 4;
/** Breathing room between an event lane and the funnel's outer edge. */
const EDGE_PAD = 3;
/** Gap between two neighbouring lanes. */
const LANE_GAP = 2;
/**
 * Every event bar is this share of the drawing's width, whatever its length
 * or how many run beside it: concurrent events step outward one lane each
 * (Eli, 2026-10-31: "a uniform 5pc width per concurrent activity"; halved
 * 2026-11-22: "reduce the thickness of the activities blocks it should be more
 * roundish at the ends and should be half the current width").
 */
const LANE_SHARE = 0.025;
/** A lane never narrows past this; on the near-midnight rows, where the funnel
    is barely wider than the gutter, the lanes move INBOARD to find the room
    rather than spilling outside the pyramid. */
const MIN_LANE = 6;
/** Event title size, and roughly one glyph's advance at it (for fitting). */
const LABEL_FONT = 11;
const LABEL_CHAR_W = 5.6;
/** The start time under a title. */
const SUB_FONT = 9;
const LINE_H = 12;
/** A text box's share of the drawing's width (120 of 375 in the Figma mockup), its padding, and the gap between boxes. */
const BOX_SHARE = 0.32;
const BOX_PAD = 6;
const BOX_GAP = 3;
/** The text boxes sit this far in from the screen's edges, so nothing touches the glass (Eli, 2026-11-14). */
const BOX_INSET = 14;
/** Ink for a label sitting on a light bar, and on a dark one. */
const LABEL_ON_LIGHT = '#06363a';
const LABEL_ON_DARK = Palette.text;

/**
 * Pick the label ink that actually reads on this bar. Event colors span the
 * whole palette — Signals white and cyan, Elements navy and racing green — and
 * one fixed ink cannot serve both: dark teal on #191970 is invisible.
 */
function labelInk(barColor: string): string {
  return contrastRatio(LABEL_ON_LIGHT, barColor) >= contrastRatio(LABEL_ON_DARK, barColor)
    ? LABEL_ON_LIGHT
    : LABEL_ON_DARK;
}

export type PyramidEvent = {
  /** Row indices (0 = top / midnight, 12 = bottom / noon). */
  startRow: number;
  endRow: number;
  /** Which half the event lives on: AM is the left, PM the right (see AM_SIGN). Defaults to 'am'. */
  side?: 'am' | 'pm';
  label?: string;
  sub?: string;
  /** Bar/callout color; falls back to the legacy cyan token when omitted. */
  color?: string;
  /** Tap handler for this event's bar + callout. */
  onPress?: () => void;
};

/** A holiday or anything else lasting the whole day: a label with a colour dot at the top. */
export type PyramidAllDay = { label: string; color?: string; onPress?: () => void };

/** One hour's forecast, as the day timeline needs it. */
export type HourWeather = { temp: number; code: number };

type Props = {
  width: number;
  height: number;
  topWidth?: number;
  bottomWidth?: number;
  /** Single event (legacy). Rendered when `events` is not supplied. */
  event?: PyramidEvent;
  /** All of the day's events. When provided, each is drawn in its own color. */
  events?: PyramidEvent[];
  /** Row (0–12) of the current time; omit to hide the now-marker. */
  nowRow?: number;
  /** Which half the now-marker extends toward. */
  nowSide?: 'am' | 'pm';
  /** Element schedule bands (precomputed via pyramidBandsForDay). */
  bands?: PyramidBand[];
  /** Hour (0–23) → that hour's temperature + WMO code, shown down the medial strip. */
  hourWeather?: Record<number, HourWeather>;
  /** Tap an hour wedge (0–23). Each half-row is its own target: AM right, PM left. */
  onHourPress?: (hour: number) => void;
  /** Long-press an hour wedge — the day view uses it for the hour-note sheet. */
  onHourLongPress?: (hour: number) => void;
  /** Hours that already carry a note/attachment — marked with a small dot. */
  markedHours?: readonly number[];
  /**
   * Row gaps (0 = midnight to 1, 11 = 11 to noon) drawn at half height: the
   * hours the person sleeps on BOTH sides of the row (services/sleepWindow).
   * The waking hours get the room they give up.
   */
  halfRows?: readonly number[];
  /** The day's all-day events. */
  allDay?: readonly PyramidAllDay[];
  /**
   * Room drawn past both edges of `width`. The day fan's face is wider at the
   * bottom than the page, and the drawing used to stop at the page: each
   * face lost its two bottom corners, and when the fan turned, the missing
   * corners showed as unfilled notches between the days (Eli, 2026-11-18:
   * "gaps and spaces where the day outline is not filled in"). Coordinates do
   * not move; the canvas is just this much wider each side.
   */
  bleed?: number;
  /**
   * The day fan draws a day in two sheets with the screen's edge blur and
   * gradient between them (Eli, 2026-11-17: those are overlays, not part of a
   * day). 'base' is everything but the text boxes, which keep an unseen tap
   * target there; 'labels' is the top sheet, the event bars and their text
   * boxes. Left out, it is one drawing.
   */
  part?: 'base' | 'labels';
};

/**
 * The funnel's corners, in the drawing's own coordinates, worked out exactly
 * the way the drawing below does. The day pager uses them to fan the days
 * either side around the point the funnel's sides meet, so neighbours touch
 * edge to edge like faces of the week wheel (Eli, 2026-11-14).
 */
export function funnelCorners(width: number, height: number, allDayCount: number, topWidth = 70, bottomWidth?: number) {
  return {
    topY: 16 + Math.min(allDayCount, MAX_ALL_DAY_LABELS) * ALL_DAY_LABEL_H,
    botY: height - 6,
    topW: topWidth,
    botW: bottomWidth ?? width - 24,
  };
}

export function PyramidTimeline({
  width,
  height,
  topWidth = 70,
  bottomWidth,
  event,
  events,
  nowRow,
  nowSide,
  hourWeather,
  onHourPress,
  onHourLongPress,
  markedHours,
  bands,
  halfRows,
  allDay,
  part,
  bleed = 0,
}: Props) {
  /** The canvas: `bleed` wider each side, hung so x = 0 is still the page's left edge. */
  const canvas = {
    width: width + 2 * bleed,
    height,
    viewBox: `${-bleed} 0 ${width + 2 * bleed} ${height}`,
    style: bleed ? { marginHorizontal: -bleed } : undefined,
  };
  const cx = width / 2;
  // 16px top inset gives the topmost "12 AM" labels (baseline at topY − 2, ~9px of
  // ascent above it) room inside the SVG viewport — at the old 6px they clipped.
  const allDayLabels = (allDay ?? []).slice(0, MAX_ALL_DAY_LABELS);
  const allDayExtra = (allDay ?? []).length - allDayLabels.length;
  // The labels get their own strip above the funnel; the calendar starts below it.
  const topY = 16 + allDayLabels.length * ALL_DAY_LABEL_H;
  const botY = height - 6;
  const botW = bottomWidth ?? width - 24;
  const rows = PM_HOURS.length; // 13 markers → 12 gaps
  // Each hour row has a weight: 1, or 0.5 when the person sleeps through it on
  // both sides. Row positions are the running sum of those weights, so a
  // fractional row (an event at 9:30) lands inside its hour's share.
  const half = new Set(halfRows ?? []);
  const gapWeight = Array.from({ length: rows - 1 }, (_, g) => (half.has(g) ? 0.5 : 1));
  const cumulative = [0];
  for (const w of gapWeight) cumulative.push(cumulative[cumulative.length - 1]! + w);
  const totalWeight = cumulative[rows - 1]!;
  const rowY = (i: number) => {
    const g = Math.min(rows - 2, Math.max(0, Math.floor(i)));
    const f = Math.min(1, Math.max(0, i - g));
    return topY + ((botY - topY) * (cumulative[g]! + gapWeight[g]! * f)) / totalWeight;
  };
  // The funnel's edges are straight lines between its corners, so its width
  // at a row follows that row's y, not its index.
  const rowW = (i: number) => topWidth + ((botW - topWidth) * (rowY(i) - topY)) / (botY - topY);
  const laneW = Math.max(MIN_LANE, width * LANE_SHARE);
  /** Outer limit of the event lanes at row `i`: the funnel edge, held off it a
      little so a bar never sits on the outline. */
  const laneOuter = (i: number) => rowW(i) / 2 - EDGE_PAD;
  /** Inner limit: the medial gutter, except on the narrow rows around midnight
      where the funnel is thinner than the gutter and the lanes have to move in
      toward the middle line to keep any width at all. */
  const laneInner = (i: number) => Math.max(8, Math.min(GUTTER, laneOuter(i) - MIN_LANE));

  const funnel = [
    `${cx - topWidth / 2},${topY}`,
    `${cx + topWidth / 2},${topY}`,
    `${cx + botW / 2},${botY}`,
    `${cx - botW / 2},${botY}`,
  ].join(' ');

  // Prefer the `events` array; fall back to the single `event` for backward compat.
  const channels: PyramidEvent[] = events && events.length > 0 ? events : event ? [event] : [];
  // Overlapping events get their own lateral lane instead of stacking on one line.
  const laned = packPyramidLanes(channels);
  const labelPlans = planLabels(laned, { cx, width, height, topY, rowY, laneInner, laneOuter, laneW });

  // Light mode (Eli, 2026-11-04): a pale funnel with dark lines instead of
  // the night funnel with white ones.
  const mode = useColorScheme() === 'light' ? 'light' : 'dark';
  const funnelFill = faces.funnel[mode];
  const hourLine = faces.hourLine[mode];
  const spine = faces.spine[mode];
  /* Every title in a text box in its side's column, a straight line back to its bar. */
  const labelBoxes = laned.map((ev, i) => {
    const plan = labelPlans[i];
    return plan?.mode === 'outside' ? (
      <OutsideLabel key={`out${i}`} plan={plan} color={ev.color ?? Palette.cyan} onPress={ev.onPress} />
    ) : null;
  });
  /**
   * The all-day labels above the funnel. They are far wider than the funnel's
   * 70 wide top, so in the fan a neighbour's ran across the front day's
   * midnight row (seen 2026-11-17 with a holiday on the day before). The top
   * sheet draws them; the base keeps them unseen, for the tap.
   */
  const allDayRows = (unseen: boolean) => allDayLabels.map((a, i) => {
        const text = `${a.label.length > 44 ? `${a.label.slice(0, 43)}…` : a.label}${allDayExtra > 0 && i === allDayLabels.length - 1 ? ` +${allDayExtra}` : ''}`;
        const y = 11 + i * ALL_DAY_LABEL_H;
        return (
          <G key={`alldayLabel${i}`} onPress={a.onPress} opacity={unseen ? 0.001 : 1}>
            <Circle cx={cx - (text.length * LABEL_CHAR_W) / 2 - 7} cy={y - 4} r={3.5} fill={a.color ?? Palette.green} />
            <SvgText x={cx} y={y} fill={Palette.text} fontSize={LABEL_FONT} fontFamily={Fonts.serifBold} textAnchor="middle">
              {text}
            </SvgText>
          </G>
        );
      });
  /** The two hour labels of row `i`, one half's just left of the spines and the other's just right. */
  const hourLabels = (i: number) => {
    const y = rowY(i);
    // The midnight row sits above the funnel's narrow top: held closer to the
    // spines there so neither label runs past the funnel's corner.
    const gap = i === 0 ? 1 : 4;
    return (
      <React.Fragment key={`t${i}`}>
        <SvgText x={cx - SPINE - gap} y={y - 2} fill={Palette.text} fontSize={LabelType.hourSize[mode]} fontFamily={LabelType.hourFont[mode]} textAnchor="end">
          {AM_SIGN < 0 ? AM_HOURS[i] : PM_HOURS[i]}
        </SvgText>
        <SvgText x={cx + SPINE + gap} y={y - 2} fill={Palette.text} fontSize={LabelType.hourSize[mode]} fontFamily={LabelType.hourFont[mode]}>
          {AM_SIGN < 0 ? PM_HOURS[i] : AM_HOURS[i]}
        </SvgText>
      </React.Fragment>
    );
  };
  /* A dot beside the middle line for each hour that carries a note. */
  const noteDots = (markedHours ?? []).map((hour) => {
        const am = hour < 12;
        const i = am ? hour : 23 - hour;
        if (i < 0 || i >= rows - 1) return null;
        const cy = (rowY(i) + rowY(i + 1)) / 2;
        const sign = sideSign(am ? 'am' : 'pm');
        return (
          <Circle
            key={`note-${hour}`}
            cx={cx + sign * (SPINE + 2)}
            cy={cy}
            r={2}
            fill={Palette.text}
            opacity={0.85}
          />
        );
      });
  /* The current time: a line out to the funnel's edge and a dot on the spine. */
  const nowMarker = nowRow != null ? (
        <>
          <Line
            x1={cx + sideSign(nowSide) * SPINE}
            y1={rowY(nowRow)}
            x2={cx + (sideSign(nowSide) * rowW(nowRow)) / 2}
            y2={rowY(nowRow)}
            stroke={Palette.green}
            strokeWidth={2}
          />
          <Circle cx={cx + sideSign(nowSide) * SPINE} cy={rowY(nowRow)} r={4} fill={Palette.green} />
        </>
      ) : null;
  const eventBars = laned.map((ev, i) => (
        <EventChannel
          key={`ev${i}`}
          cx={cx}
          rowY={rowY}
          laneInner={laneInner}
          laneOuter={laneOuter}
          laneW={laneW}
          event={ev}
        />
      ));
  if (part === 'labels') {
    // The bars ride on the top sheet with their titles, so the day in front
    // is sharp over the screen's edge blur. The base draws them too: as the
    // top sheet fades with a turn, the blurred ones are what is left.
    return (
      <Svg {...canvas} pointerEvents="none">
        {eventBars}
        {/* Everything that marks an event or the moment rides up here with the
            bars (Eli, 2026-11-17: "make the event indicators be above the blur
            also"): the note dots and the now line. */}
        {noteDots}
        {nowMarker}
        {/* The hours again, over the bars: a bar never swallows the hour it
            belongs to, and up here the bars lie over the base's own labels.
            The midnight row is drawn only here (Eli, 2026-11-17: "the 12 am
            lettering is collapsing with other ones"): the funnel is 70 wide up
            there and the pair is wider, so on the base every day's ran into
            its neighbours' where the faces meet. */}
        {PM_HOURS.map((_, i) => hourLabels(i))}
        {allDayRows(false)}
        {labelBoxes}
      </Svg>
    );
  }
  return (
    <Svg {...canvas}>
      {/* Flat funnel fill — no gradients or vignettes, so element/event colors
          read exactly as picked across the whole day. */}
      <Polygon points={funnel} fill={funnelFill} fillOpacity={0.95} stroke={Palette.ringDim} strokeWidth={1} />

      {/* Element schedule bands — translucent quads following the funnel's taper.
          AM ranges paint the right half, PM ranges the left (TestFlight parity). */}
      {(bands ?? []).map((b) => {
        const y1 = rowY(b.startRow);
        const y2 = rowY(b.endRow);
        const w1 = rowW(b.startRow) / 2;
        const w2 = rowW(b.endRow) / 2;
        const sign = sideSign(b.side);
        const pts = `${cx},${y1} ${cx + sign * w1},${y1} ${cx + sign * w2},${y2} ${cx},${y2}`;
        return <Polygon key={b.key} points={pts} fill={b.color} opacity={0.3} />;
      })}

      {/* Per-hour tap targets. One wedge per half-row, matching the funnel's
          taper exactly so the target is the hour the eye sees. Drawn BEFORE the
          events so an event bar sitting on top still wins the tap — opening the
          event is the more specific intent. A near-zero fill opacity keeps them
          invisible while remaining hit-testable (fill="none" is not). */}
      {onHourPress || onHourLongPress
        ? PM_HOURS.slice(0, -1).flatMap((_, i) =>
            (['am', 'pm'] as const).map((side) => {
              const sign = sideSign(side);
              const y1 = rowY(i);
              const y2 = rowY(i + 1);
              const w1 = rowW(i) / 2;
              const w2 = rowW(i + 1) / 2;
              const hour = side === 'am' ? i : 23 - i;
              return (
                <Polygon
                  key={`tap-${side}-${i}`}
                  points={`${cx},${y1} ${cx + sign * w1},${y1} ${cx + sign * w2},${y2} ${cx},${y2}`}
                  fill="#000"
                  fillOpacity={0.01}
                  onPress={onHourPress ? () => onHourPress(hour) : undefined}
                  onLongPress={onHourLongPress ? () => onHourLongPress(hour) : undefined}
                />
              );
            }),
          )
        : null}

      {/* A dot beside the middle line for each hour that carries a note. Kept
          inside the 6px dead zone before the time labels so it never collides
          with the hour's weather emblem. */}
      {noteDots}

      {/* Quarter-hour subdivisions — three dark ticks inside each hour, the
          half-hour wider so the eye can find it without counting. Drawn
          before the hour dividers so a full-width hour line always wins. */}
      {PM_HOURS.slice(0, -1).map((_, i) =>
        // A half height row (slept through) keeps only its half hour tick: at
        // that height the quarter ticks left no clear band for the weather.
        (half.has(i) ? [0.5] : [0.25, 0.5, 0.75]).map((f) => {
          const y = rowY(i) + (rowY(i + 1) - rowY(i)) * f;
          // Interpolate the funnel width at the tick, not at the hour line,
          // so the ticks follow the taper instead of stepping off it.
          const rowWidth = rowW(i) + (rowW(i + 1) - rowW(i)) * f;
          const w = rowWidth * (f === 0.5 ? 0.8 : 0.35);
          // The ticks stop at the spines: the strip between them is the
          // weather's, and a tick through it sat on the degrees.
          const reach = w / 2;
          if (reach <= SPINE + 1) return null;
          return (
            <React.Fragment key={`q${i}_${f}`}>
              <Line x1={cx - reach} y1={y} x2={cx - SPINE} y2={y} stroke={Palette.quarterLine} strokeWidth={Lines.quarter[mode]} />
              <Line x1={cx + SPINE} y1={y} x2={cx + reach} y2={y} stroke={Palette.quarterLine} strokeWidth={Lines.quarter[mode]} />
            </React.Fragment>
          );
        }),
      )}

      {/* Hourly dividers */}
      {PM_HOURS.map((_, i) => {
        const y = rowY(i);
        const w = rowW(i);
        return (
          <Line key={`d${i}`} x1={cx - w / 2} y1={y} x2={cx + w / 2} y2={y} stroke={hourLine} strokeWidth={Lines.hour[mode]} />
        );
      })}

      {/* Two spines 5 px apart down the middle (Eli, 2026-10-31: "instead of having
          one line in the middle we are going to have two"). The hours and their
          weather sit just outside each one, PM to the left, AM to the right, and
          the bars start past that strip. */}
      <Line x1={cx - SPINE} y1={topY} x2={cx - SPINE} y2={botY} stroke={spine} strokeWidth={Lines.spine[mode]} />
      <Line x1={cx + SPINE} y1={topY} x2={cx + SPINE} y2={botY} stroke={spine} strokeWidth={Lines.spine[mode]} />
      {/* Eli, 2026-11-22: "add a middle line that will separate them both": a thin one between the two weather columns. */}
      <Line x1={cx} y1={topY} x2={cx} y2={botY} stroke={spine} strokeWidth={Lines.quarter[mode]} />

      {/* Event channels — one tapered bar per event, laid out laterally in its
          own lane so concurrent events sit beside each other. Drawn over the
          grid but UNDER the time axis, weather column and now-marker: a bar
          should never swallow the hour it belongs to. */}
      {eventBars}
      {/* All-day events: a label at the very top of the calendar with a dot in the
          event's color beside it, the same dot the week wheel shows. Tap opens it. */}
      {allDayRows(part === 'base')}

      {/* Time axis rendered medially: PM just left of the middle line, AM just right. */}
      {/* In the fan the top row is the top sheet's: see `hourLabels`. */}
      {PM_HOURS.map((_, i) => (part === 'base' && i === 0 ? null : hourLabels(i)))}

      {/* Each hour's weather: a small emblem (sunny / cloudy / rain / …) over its
          temperature, in the gap BETWEEN two hour lines — the hour they belong
          to — sharing the medial time axis's column so each side reads as one
          strip: the hour, then its sky. Gap i spans hour i on the AM side and
          hour 23 − i on the PM side, which is why the PM lookup counts down. */}
      {hourWeather
        ? PM_HOURS.slice(0, -1).map((_, i) => {
            const top = rowY(i);
            const gap = rowY(i + 1) - top;
            const am = hourWeather[i];
            const pm = hourWeather[23 - i];
            return (
              <React.Fragment key={`w${i}`}>
                {am ? <HourSky cx={cx} top={top} gap={gap} short={half.has(i)} side="am" hour={am} /> : null}
                {pm ? <HourSky cx={cx} top={top} gap={gap} short={half.has(i)} side="pm" hour={pm} /> : null}
              </React.Fragment>
            );
          })
        : null}

      {part === 'base' ? (
        // The fan lays the edge gradient and the text boxes over this sheet.
        // Each box keeps its tap target here, unseen (a near zero fill still
        // takes the touch, fill="none" does not).
        laned.map((ev, i) => {
          const plan = labelPlans[i];
          return plan?.mode === 'outside' ? (
            <Rect key={`hit${i}`} x={plan.x} y={plan.y} width={plan.w} height={plan.h} fill="#000" fillOpacity={0.001} onPress={ev.onPress} />
          ) : null;
        })
      ) : (
        <>
          {/* The focus (Eli, 2026-11-14): the day darkens toward both screen edges so
              the eye lands on the middle. Laid over the funnel and its bars but under
              the text boxes, which stay fully legible. */}
          <Defs>
            <LinearGradient id="dayFocus" x1={0} y1={0} x2={width} y2={0} gradientUnits="userSpaceOnUse">
              <Stop offset="0" stopColor={faces.bg[mode]} stopOpacity={0.75} />
              <Stop offset="0.25" stopColor={faces.bg[mode]} stopOpacity={0.3} />
              <Stop offset="0.4" stopColor={faces.bg[mode]} stopOpacity={0} />
              <Stop offset="0.6" stopColor={faces.bg[mode]} stopOpacity={0} />
              <Stop offset="0.75" stopColor={faces.bg[mode]} stopOpacity={0.3} />
              <Stop offset="1" stopColor={faces.bg[mode]} stopOpacity={0.75} />
            </LinearGradient>
          </Defs>
          <Rect x={0} y={0} width={width} height={height} fill="url(#dayFocus)" pointerEvents="none" />
          {labelBoxes}
        </>
      )}

      {/* Current-time marker */}
      {nowMarker}

    </Svg>
  );
}

type LanedEvent = PyramidEvent & { lane: number; laneCount: number };

/**
 * An event's lane edges at row `i`, measured outward from the spine. Every
 * lane is `laneW` wide; the n-th concurrent event sits n lanes further out,
 * never past the funnel's edge.
 */
function laneEdges(event: LanedEvent, laneInner: (i: number) => number, laneOuter: (i: number) => number, laneW: number) {
  const inner = (i: number) => Math.min(laneInner(i) + event.lane * (laneW + LANE_GAP), Math.max(laneInner(i), laneOuter(i) - 2));
  const outer = (i: number) => Math.max(inner(i) + 1, Math.min(laneOuter(i), inner(i) + laneW));
  return { inner, outer };
}

const fitsChars = (px: number) => Math.floor(px / LABEL_CHAR_W);

/** Two lines at a word break, each within `max` characters, or null. */
export function wrapTwo(label: string, max: number): [string, string] | null {
  if (max < 3) return null;
  const words = label.split(/\s+/);
  for (let k = words.length - 1; k >= 1; k--) {
    const a = words.slice(0, k).join(' ');
    const b = words.slice(k).join(' ');
    if (a.length <= max && b.length <= max) return [a, b];
  }
  return null;
}

/** An event's text box in its side's column, and the straight line back to its bar. */
export type LabelPlan =
  | {
      mode: 'outside';
      lines: string[];
      sub: string | null;
      /** The box: left edge, top edge, width, height. */
      x: number;
      y: number;
      w: number;
      h: number;
      /** The line runs from the bar to the box's inner edge. */
      from: { x: number; y: number };
      to: { x: number; y: number };
    }
  | null;

/**
 * Every title gets a real text box, like the Day View mockup in Figma. All the
 * boxes on a side share one column at the screen's edge, so nothing staggers;
 * they may lie over the funnel, and a straight line joins each box to its bar.
 * A box sits level with its event and is nudged only as far as it takes not to
 * touch its neighbour. A title wraps to two lines before it is ever shortened.
 */
export function planLabels(
  events: readonly LanedEvent[],
  geo: {
    cx: number;
    width: number;
    height: number;
    topY: number;
    rowY: (i: number) => number;
    laneInner: (i: number) => number;
    laneOuter: (i: number) => number;
    laneW: number;
  },
): LabelPlan[] {
  const boxW = Math.round(geo.width * BOX_SHARE);
  const room = fitsChars(boxW - BOX_PAD * 2);
  type Box = Extract<LabelPlan, { mode: 'outside' }>;
  const plans: (Box | null)[] = events.map((event) => {
    if (!event.label) return null;
    const { outer } = laneEdges(event, geo.laneInner, geo.laneOuter, geo.laneW);
    const midRow = (event.startRow + event.endRow) / 2;
    const sign = sideSign(event.side);
    /** This event's box goes in the right hand column. */
    const onRight = sign > 0;
    const lines =
      event.label.length <= room
        ? [event.label]
        : (wrapTwo(event.label, room) ?? [`${event.label.slice(0, Math.max(1, room - 1))}…`]);
    const sub = event.sub ?? null;
    const h = (lines.length + (sub ? 1 : 0)) * LINE_H + BOX_PAD;
    const mid = (geo.rowY(event.startRow) + geo.rowY(event.endRow)) / 2;
    const x = onRight ? geo.width - boxW - BOX_INSET : BOX_INSET;
    return {
      mode: 'outside',
      lines,
      sub,
      x,
      y: mid - h / 2,
      w: boxW,
      h,
      from: { x: geo.cx + sign * outer(midRow), y: mid },
      to: { x: onRight ? x : x + boxW, y: mid },
    };
  });
  // Space each side's column, top to bottom, then back up from the bottom edge.
  for (const side of ['am', 'pm']) {
    const col = plans
      .filter((p, i): p is Box => !!p && (events[i]!.side === 'pm' ? 'pm' : 'am') === side)
      .sort((p, q) => p.y - q.y);
    let next = geo.topY;
    for (const p of col) {
      p.y = Math.max(p.y, next);
      next = p.y + p.h + BOX_GAP;
    }
    let limit = geo.height - 1;
    for (const p of [...col].reverse()) {
      p.y = Math.min(p.y, limit - p.h);
      limit = p.y - BOX_GAP;
      p.to.y = p.y + p.h / 2;
    }
  }
  return plans;
}

/**
 * One event, drawn as a thin quad down its own lane for exactly the rows it
 * occupies, so it is lateral to its time. The words live beside the funnel
 * (OutsideLabel), joined by a leader; the bar itself is a uniform strip.
 */
function EventChannel({
  cx,
  rowY,
  laneInner,
  laneOuter,
  laneW,
  event,
}: {
  cx: number;
  rowY: (i: number) => number;
  laneInner: (i: number) => number;
  laneOuter: (i: number) => number;
  laneW: number;
  event: LanedEvent;
}) {
  const y1 = rowY(event.startRow);
  const y2 = rowY(event.endRow);
  const color = event.color ?? Palette.cyan;
  const press = event.onPress;
  // AM sits right of the middle line, PM left — the same sign convention the
  // element bands and the now-marker use.
  const sign = sideSign(event.side);

  // Lane edges, evaluated at each of the event's own rows so the bar tapers
  // with the funnel instead of cutting across it.
  const { inner, outer } = laneEdges(event, laneInner, laneOuter, laneW);

  // A stroke down the lane's middle with round caps, pulled in by the cap so
  // the bar still starts and ends on its own hours. Under it, unseen, a wider
  // stroke: the bar is about 10 px across now and a finger is not.
  const xa = cx + (sign * (inner(event.startRow) + outer(event.startRow))) / 2;
  const xb = cx + (sign * (inner(event.endRow) + outer(event.endRow))) / 2;
  const w = Math.max(2, outer(event.startRow) - inner(event.startRow));
  const cap = Math.min(w / 2, (y2 - y1) / 2);

  return (
    <G onPress={press}>
      <Line x1={xa} y1={y1} x2={xb} y2={y2} stroke="#000" strokeOpacity={0.001} strokeWidth={Math.max(w, 24)} />
      <Line x1={xa} y1={y1 + cap} x2={xb} y2={y2 - cap} stroke={color} strokeWidth={w} strokeLinecap="round" opacity={0.92} />
    </G>
  );
}

/** The event's text box in its side's column, with a straight line back to its bar. */
function OutsideLabel({ plan, color, onPress }: { plan: Extract<LabelPlan, { mode: 'outside' }>; color: string; onPress?: () => void }) {
  const textX = plan.x + BOX_PAD;
  const firstY = plan.y + BOX_PAD / 2 + LINE_H - 3;
  return (
    <G onPress={onPress}>
      <Line x1={plan.from.x} y1={plan.from.y} x2={plan.to.x} y2={plan.to.y} stroke={color} strokeWidth={1} />
      <Rect x={plan.x} y={plan.y} width={plan.w} height={plan.h} rx={6} fill={Palette.labelCard} stroke={color} strokeWidth={1} />
      {plan.lines.map((line, k) => (
        <SvgText key={k} x={textX} y={firstY + k * LINE_H} fill={Palette.text} fontSize={LABEL_FONT} fontFamily={Fonts.serifBold}>
          {line}
        </SvgText>
      ))}
      {plan.sub ? (
        <SvgText x={textX} y={firstY + plan.lines.length * LINE_H} fill={Palette.textDim} fontSize={SUB_FONT} fontFamily={Fonts.serif}>
          {plan.sub}
        </SvgText>
      ) : null}
    </G>
  );
}

const SKY_COLOR: Record<WeatherCategory, string> = {
  clear: '#F2C14E',
  partly: '#F2C14E',
  cloudy: '#C9CFD6',
  fog: '#C9CFD6',
  rain: '#8FB8E0',
  snow: '#E6F0FA',
  storm: '#F2C14E',
};

/**
 * An hour's sky: a ~9px emblem with its temperature beneath, tucked against the
 * middle line. Hand-drawn from SVG primitives rather than an SF Symbol because
 * at this size a symbol collapses into a smudge — a round amber disc vs. a grey
 * blob is the whole point of the emblem.
 */
function HourSky({ cx, top, gap, short, side, hour }: { cx: number; top: number; gap: number; short: boolean; side: 'am' | 'pm'; hour: HourWeather }) {
  const sign = sideSign(side);
  const cat = weatherCategory(hour.code);
  // Eli, 2026-11-17: "make sure that the temperatures fall within the lines
  // and not on them". An hour's gap is cut in four by its quarter ticks, and
  // the next hour's label takes the last quarter. The emblem sits in the
  // first quarter and the degrees in the second, each clear of the tick above
  // and below it. A half height row has one tick, at its middle, and a
  // column only 18 px wide: it keeps the degrees and drops the emblem.
  // Eli, 2026-11-22: "the weather note should be centered between the
  // hours". The emblem and its degrees sit as one block in the middle of the
  // hour's cell; the quarter ticks no longer cross the strip.
  const mid = top + gap / 2;
  const emblemY = mid - 5;
  const tempY = short ? mid + 3 : mid + 9;
  const colX = cx + (sign * SPINE) / 2;
  return (
    <>
      {short ? null : <WeatherEmblem cx={colX} cy={emblemY} category={cat} color={SKY_COLOR[cat]} />}
      <SvgText
        x={colX}
        y={tempY}
        fill={Palette.text}
        fontSize={8}
        fontFamily={Fonts.serif}
        textAnchor="middle"
        opacity={0.7}
      >
        {`${Math.round(hour.temp)}°`}
      </SvgText>
    </>
  );
}

/** The emblem itself, centred on (cx, cy) in a ~9×9 box. */
function WeatherEmblem({
  cx,
  cy,
  category,
  color,
}: {
  cx: number;
  cy: number;
  category: WeatherCategory;
  color: string;
}) {
  const cloud = (ox: number, oy: number, scale: number, fill: string) => (
    <>
      <Circle cx={cx + ox - 1.6 * scale} cy={cy + oy + 0.3 * scale} r={1.7 * scale} fill={fill} />
      <Circle cx={cx + ox + 0.9 * scale} cy={cy + oy - 0.6 * scale} r={2.2 * scale} fill={fill} />
      <Rect
        x={cx + ox - 2.6 * scale}
        y={cy + oy + 0.4 * scale}
        width={5.4 * scale}
        height={1.8 * scale}
        rx={0.9 * scale}
        fill={fill}
      />
    </>
  );

  switch (category) {
    case 'clear':
      return (
        <>
          <Circle cx={cx} cy={cy} r={2.4} fill={color} />
          {[0, 45, 90, 135].map((deg) => {
            const r = (deg * Math.PI) / 180;
            const dx = Math.cos(r) * 3.8;
            const dy = Math.sin(r) * 3.8;
            return (
              <Line
                key={deg}
                x1={cx - dx}
                y1={cy - dy}
                x2={cx + dx}
                y2={cy + dy}
                stroke={color}
                strokeWidth={0.7}
                opacity={0.8}
              />
            );
          })}
        </>
      );
    case 'partly':
      return (
        <>
          <Circle cx={cx - 1.4} cy={cy - 1.8} r={2} fill={color} />
          {cloud(0.6, 0.9, 0.85, '#C9CFD6')}
        </>
      );
    case 'cloudy':
      return cloud(0, 0, 1, color);
    case 'fog':
      return (
        <>
          {[-2, 0, 2].map((dy, i) => (
            <Line
              key={dy}
              x1={cx - (i === 1 ? 3.4 : 2.8)}
              y1={cy + dy}
              x2={cx + (i === 1 ? 3.4 : 2.8)}
              y2={cy + dy}
              stroke={color}
              strokeWidth={0.9}
              opacity={0.85}
            />
          ))}
        </>
      );
    case 'rain':
      return (
        <>
          {cloud(0, -1.4, 0.85, '#C9CFD6')}
          {[-1.6, 0.6].map((dx) => (
            <Line
              key={dx}
              x1={cx + dx}
              y1={cy + 2}
              x2={cx + dx - 0.6}
              y2={cy + 4}
              stroke={color}
              strokeWidth={0.9}
            />
          ))}
        </>
      );
    case 'snow':
      return (
        <>
          {cloud(0, -1.4, 0.85, '#C9CFD6')}
          {[-1.6, 0.8].map((dx) => (
            <Circle key={dx} cx={cx + dx} cy={cy + 3} r={0.8} fill={color} />
          ))}
        </>
      );
    case 'storm':
      return (
        <>
          {cloud(0, -1.4, 0.85, '#C9CFD6')}
          <Polygon
            points={`${cx + 0.4},${cy + 1.4} ${cx - 1.6},${cy + 4.4} ${cx - 0.2},${cy + 4.4} ${cx - 1},${cy + 6.4} ${cx + 1.8},${cy + 3} ${cx + 0.2},${cy + 3}`}
            fill={color}
          />
        </>
      );
  }
}
