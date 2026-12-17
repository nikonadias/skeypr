/**
 * Element schedule → calendar-band geometry (pure, testable).
 *
 * Ported from the TestFlight app's element-band logic (DailyCalendarView /
 * WeeklyCalendarView in skeypr-main): each Element's schedules paint translucent
 * bands over the time surfaces. This module resolves an element's time ranges for
 * a given weekday (including overnight wrap-around, e.g. 22:00–06:00) and maps
 * them onto the two RN calendar geometries:
 *
 *  - Day "pyramid": top = midnight, bottom = noon; AM hours run down the RIGHT
 *    half (row = hour), PM hours run UP the LEFT half (row = 24 − hour).
 *  - Week "sundial" heptagon: per day-face, AM = first half-face, PM = second;
 *    radially the centre = midnight and the outer edge = noon (frac 0 → 1).
 */

import { isAllDay } from '@/lib/calendarUtils';
import type { Element } from '@/lib/types';

const WEEKDAY_ABBR = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const;

/** "HH:mm" → fractional hour (7:30 → 7.5). Malformed parts count as 0. */
export function hhmmToHour(t: string): number {
  const [h, m] = t.split(':').map((n) => parseInt(n, 10));
  return (h || 0) + (m || 0) / 60;
}

export type HourRange = { start: number; end: number };

/**
 * All of an element's time ranges active on `weekday` ('Su'…'Sa'), in hours.
 * Uses `schedules[]`, falling back to the deprecated flat `activeDays`/`timeRanges`
 * shape when no schedules exist (same migration fallback as the TestFlight app).
 * Zero-length ranges (start === end) are dropped.
 */
export function rangesForDay(el: Element, weekday: string): HourRange[] {
  const raw: { startTime: string; endTime: string }[] = [];
  // A schedule persisted by an older/corrupt build may be missing activeDays or
  // timeRanges; without these guards one bad element crashes the whole day/week
  // calendar render (pyramidBandsForDay / sundialBandsForWeek call through here).
  const schedules = Array.isArray(el?.schedules) ? el.schedules : [];
  for (const sch of schedules) {
    if (Array.isArray(sch?.activeDays) && sch.activeDays.includes(weekday) && Array.isArray(sch?.timeRanges)) {
      raw.push(...sch.timeRanges);
    }
  }
  if (schedules.length === 0 && el?.activeDays?.includes(weekday) && Array.isArray(el.timeRanges)) {
    raw.push(...el.timeRanges);
  }
  return raw
    .filter((r) => r && typeof r.startTime === 'string' && typeof r.endTime === 'string')
    .map((r) => ({ start: hhmmToHour(r.startTime), end: hhmmToHour(r.endTime) }))
    .filter((r) => Number.isFinite(r.start) && Number.isFinite(r.end) && r.start !== r.end);
}

export type HalfDaySegment = {
  side: 'am' | 'pm';
  /** Clipped to [0,12] for 'am', [12,24] for 'pm'; always startHour < endHour. */
  startHour: number;
  endHour: number;
};

/**
 * Split one range into AM/PM segments, handling overnight wrap-around
 * (start > end ⇒ [start,24] ∪ [0,end], matching the TestFlight behavior).
 */
export function splitRange(range: HourRange): HalfDaySegment[] {
  const pieces: [number, number][] =
    range.start < range.end
      ? [[range.start, range.end]]
      : [
          [range.start, 24],
          [0, range.end],
        ];
  const out: HalfDaySegment[] = [];
  for (const [s, e] of pieces) {
    const amStart = Math.max(s, 0);
    const amEnd = Math.min(e, 12);
    if (amStart < amEnd) out.push({ side: 'am', startHour: amStart, endHour: amEnd });
    const pmStart = Math.max(s, 12);
    const pmEnd = Math.min(e, 24);
    if (pmStart < pmEnd) out.push({ side: 'pm', startHour: pmStart, endHour: pmEnd });
  }
  return out;
}

// --- Day pyramid ---------------------------------------------------------------

export type PyramidBand = {
  key: string;
  color: string;
  side: 'am' | 'pm';
  /** Pyramid rows: 0 = top / midnight, 12 = bottom / noon. startRow < endRow. */
  startRow: number;
  endRow: number;
};

/** Map an AM/PM segment onto pyramid rows (both sides run 0 at top → 12 at bottom). */
export function segmentToPyramidRows(seg: HalfDaySegment): { startRow: number; endRow: number } {
  if (seg.side === 'am') return { startRow: seg.startHour, endRow: seg.endHour };
  // PM: 24:00 → row 0 (top), 12:00 → row 12 (bottom).
  return { startRow: 24 - seg.endHour, endRow: 24 - seg.startHour };
}

/** One drawable piece of a calendar event on the day pyramid. */
export type EventPyramidPiece = { side: 'am' | 'pm'; startRow: number; endRow: number };

/**
 * Pyramid pieces for a calendar event, from its start hour and duration: one
 * piece per half-day it touches, so an event crossing noon is drawn on both
 * sides rather than clipped. Durations floor at 15 minutes so a zero-length
 * event stays visible. One running past midnight is CLIPPED at midnight: the
 * hours after it belong to the next day's morning, never to this day's (Eli,
 * 2026-11-04), and the next day draws them through spilloverEventsForDay.
 * Pieces come back start-first, so callers can label piece 0 only.
 */
export function eventPyramidPieces(startHour: number, durationHours: number): EventPyramidPiece[] {
  const end = Math.min(24, startHour + Math.max(0.25, durationHours));
  return splitRange({ start: startHour, end }).map((seg) => ({
    side: seg.side,
    ...segmentToPyramidRows(seg),
  }));
}

/** A pyramid piece placed into a lateral lane, so overlapping events sit side by side. */
export type LanedPiece<T> = T & { lane: number; laneCount: number };

/** Rows are fractional hours; compare them with a tolerance rather than exactly. */
const ROW_EPS = 1e-9;

/**
 * Pack pieces into lateral lanes so two events sharing an hour are drawn BESIDE
 * each other instead of on top of each other.
 *
 * Each half of the pyramid packs independently (AM right, PM left). Within a
 * half the lane count is per overlap CLUSTER rather than per day, so three
 * concurrent meetings at noon split noon three ways without also shrinking a
 * lone 6 AM event to a third of its width. Lanes are assigned greedily in start
 * order — first lane whose previous piece has already ended — which is the
 * standard interval-graph colouring and keeps a long event on one lane for its
 * whole run. Touching pieces (one ends exactly where the next begins) share a
 * lane; they do not overlap.
 */
export function packPyramidLanes<T extends { side?: 'am' | 'pm'; startRow: number; endRow: number }>(
  pieces: readonly T[],
): LanedPiece<T>[] {
  const lane = new Array<number>(pieces.length).fill(0);
  const laneCount = new Array<number>(pieces.length).fill(1);

  for (const side of ['am', 'pm'] as const) {
    const order = pieces
      .map((_, i) => i)
      .filter((i) => (pieces[i]!.side ?? 'am') === side)
      .sort(
        (a, b) => pieces[a]!.startRow - pieces[b]!.startRow || pieces[a]!.endRow - pieces[b]!.endRow,
      );

    let cluster: number[] = [];
    let laneEnds: number[] = [];
    let clusterEnd = -Infinity;
    const closeCluster = () => {
      for (const i of cluster) laneCount[i] = Math.max(1, laneEnds.length);
      cluster = [];
      laneEnds = [];
      clusterEnd = -Infinity;
    };

    for (const i of order) {
      const p = pieces[i]!;
      // Clear of everything packed so far → the previous cluster is complete and
      // its lane count is final.
      if (p.startRow >= clusterEnd - ROW_EPS) closeCluster();
      let slot = laneEnds.findIndex((end) => p.startRow >= end - ROW_EPS);
      if (slot < 0) {
        slot = laneEnds.length;
        laneEnds.push(p.endRow);
      } else {
        laneEnds[slot] = Math.max(laneEnds[slot]!, p.endRow);
      }
      lane[i] = slot;
      cluster.push(i);
      clusterEnd = Math.max(clusterEnd, p.endRow);
    }
    closeCluster();
  }

  return pieces.map((p, i) => ({ ...p, lane: lane[i]!, laneCount: laneCount[i]! }));
}

/** Every element band to paint on the day pyramid for `date`. */
export function pyramidBandsForDay(elements: Element[], date: Date): PyramidBand[] {
  const weekday = WEEKDAY_ABBR[date.getDay()];
  const bands: PyramidBand[] = [];
  for (const el of elements) {
    rangesForDay(el, weekday).forEach((range, ri) => {
      for (const seg of splitRange(range)) {
        bands.push({
          key: `${el.id}-${ri}-${seg.side}-${seg.startHour}`,
          color: el.color,
          side: seg.side,
          ...segmentToPyramidRows(seg),
        });
      }
    });
  }
  return bands;
}

// --- Week sundial ----------------------------------------------------------------

export type SundialBand = {
  key: string;
  color: string;
  /** 0 = Sunday face … 6 = Saturday face. */
  dayIndex: number;
  side: 'am' | 'pm';
  /** Radial extent: 0 = centre / midnight, 1 = outer edge / noon. startFrac < endFrac. */
  startFrac: number;
  endFrac: number;
};

/** Map an AM/PM segment onto the sundial's radial axis (centre = midnight, edge = noon). */
export function segmentToSundialFracs(seg: HalfDaySegment): { startFrac: number; endFrac: number } {
  if (seg.side === 'am') return { startFrac: seg.startHour / 12, endFrac: seg.endHour / 12 };
  // PM: midnight (24:00) at the centre, noon (12:00) at the edge.
  return { startFrac: (24 - seg.endHour) / 12, endFrac: (24 - seg.startHour) / 12 };
}

/**
 * Bands from what ACTUALLY happened: the week's logged events, painted onto the
 * sundial in their own colors. The wheel starts grey and colors itself in as the
 * user lives their week — the planned "perfect week" coloring lives only in the
 * Settings preview (PerfectWeekPreview) while the schedule is being built.
 */
export function sundialBandsFromEvents(
  events: { id: string; date: string; startTime: number; duration: number; color: string; allDay?: boolean; source?: string }[],
  weekStart: Date,
): SundialBand[] {
  if (!(weekStart instanceof Date) || Number.isNaN(weekStart.getTime())) return [];
  const start = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate());
  const bands: SundialBand[] = [];
  for (const ev of events) {
    // All-day events are dots in the wheel's centre (sundialDotsFromEvents), never a coloured wedge.
    if (ev && isAllDay(ev)) continue;
    const [y, m, d] = (ev?.date ?? '').slice(0, 10).split('-').map((n) => parseInt(n, 10));
    if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) continue;
    const evDay = new Date(y, m - 1, d);
    const dayIndex = Math.round((evDay.getTime() - start.getTime()) / 86_400_000);
    if (!Number.isFinite(dayIndex) || dayIndex < -1 || dayIndex > 6) continue;
    // Drop events with non-finite time/duration so a corrupt value can't paint a
    // phantom band running to midnight.
    if (!Number.isFinite(ev.startTime) || !Number.isFinite(ev.duration)) continue;
    const range: HourRange = { start: ev.startTime, end: Math.min(24, ev.startTime + ev.duration) };
    if (!(range.start >= 0) || range.start >= range.end) continue;
    const paint = (r: HourRange, di: number, tag: string) => {
      if (di < 0 || di > 6) return;
      for (const seg of splitRange(r)) {
        bands.push({
          key: `ev-${ev.id}-${tag}${seg.side}-${seg.startHour}`,
          color: ev.color,
          dayIndex: di,
          side: seg.side,
          ...segmentToSundialFracs(seg),
        });
      }
    };
    paint(range, dayIndex, '');
    // Past midnight the event continues on the NEXT face's morning, not this one's.
    const spill = Math.min(24, ev.startTime + ev.duration - 24);
    if (spill > 0) paint({ start: 0, end: spill }, dayIndex + 1, 'next-');
  }
  return bands;
}

/** An all-day event on the week wheel: a dot in the centre heptagon on its day, `slot` of `count`. */
export type SundialDot = { key: string; color: string; dayIndex: number; slot: number; count: number };

/** How many all-day dots one day holds in the centre heptagon. */
export const MAX_DAY_DOTS = 4;

/** The week's all-day events as dots, up to MAX_DAY_DOTS per day. */
export function sundialDotsFromEvents(
  events: { id: string; date: string; duration: number; color: string; allDay?: boolean; source?: string }[],
  weekStart: Date,
): SundialDot[] {
  if (!(weekStart instanceof Date) || Number.isNaN(weekStart.getTime())) return [];
  const start = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate());
  const perDay = new Map<number, { id: string; color: string }[]>();
  for (const ev of events) {
    if (!ev || !isAllDay(ev)) continue;
    const [y, m, d] = (ev.date ?? '').slice(0, 10).split('-').map((n) => parseInt(n, 10));
    if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) continue;
    const dayIndex = Math.round((new Date(y, m - 1, d).getTime() - start.getTime()) / 86_400_000);
    if (!Number.isFinite(dayIndex) || dayIndex < 0 || dayIndex > 6) continue;
    perDay.set(dayIndex, [...(perDay.get(dayIndex) ?? []), { id: ev.id, color: ev.color }]);
  }
  const dots: SundialDot[] = [];
  for (const [dayIndex, list] of perDay) {
    const shown = list.slice(0, MAX_DAY_DOTS);
    shown.forEach((e, slot) => dots.push({ key: `dot-${e.id}`, color: e.color, dayIndex, slot, count: shown.length }));
  }
  return dots;
}

/** Every element band to paint on the week sundial, for the 7 days from `weekStart` (a Sunday). */
export function sundialBandsForWeek(elements: Element[], weekStart: Date): SundialBand[] {
  const bands: SundialBand[] = [];
  for (let dayIndex = 0; dayIndex < 7; dayIndex++) {
    const d = new Date(weekStart);
    d.setDate(weekStart.getDate() + dayIndex);
    const weekday = WEEKDAY_ABBR[d.getDay()];
    for (const el of elements) {
      rangesForDay(el, weekday).forEach((range, ri) => {
        for (const seg of splitRange(range)) {
          bands.push({
            key: `${el.id}-${dayIndex}-${ri}-${seg.side}-${seg.startHour}`,
            color: el.color,
            dayIndex,
            side: seg.side,
            ...segmentToSundialFracs(seg),
          });
        }
      });
    }
  }
  return bands;
}
