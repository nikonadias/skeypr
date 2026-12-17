/**
 * Element auto-tuner — reconciles an Element's SCHEDULED time blocks with the
 * durations the user ACTUALLY tracked (Sessions), and suggests adjusted
 * timeRanges: "commute element is 25 min on paper but your tracked median is
 * 40 min → stretch the block to 40 min?"
 *
 * Pure module (no storage, no React) — fully unit-tested. The sessions screen
 * turns suggestions into cards with one-tap apply (via `applySuggestion` +
 * CalendarContext.setElements) and honors a per-element auto-apply toggle
 * persisted by elementTunerPrefs.ts.
 */

import { statableSessions } from './sessionStats';
import { sessionDurationMs, type Session } from '@/types/sessions';
import type { Element, ElementSchedule } from '@/lib/types';

export interface TimeRange {
  startTime: string; // "HH:MM"
  endTime: string; // "HH:MM"
}

export interface TuneSuggestion {
  elementId: string;
  elementName: string;
  scheduleId: string;
  /** Current length of each block in this schedule, minutes. */
  scheduledMinutes: number[];
  /** Median tracked session length, minutes (rounded to 5). */
  trackedMedianMinutes: number;
  sessionCount: number;
  /** The schedule's timeRanges with every block resized to the tracked median. */
  suggestedTimeRanges: TimeRange[];
  /** Ready-to-show copy: "Your commute averages 40 min — update schedule?" */
  message: string;
}

export interface TuneOptions {
  /** Don't suggest until this many tracked sessions agree (default 3). */
  minSessions?: number;
  /** Ignore drifts smaller than this many minutes (default 10). */
  minDeltaMinutes?: number;
  /** Only consider sessions from the last N days (default 45). */
  windowDays?: number;
  now?: Date;
}

const DEFAULTS = { minSessions: 3, minDeltaMinutes: 10, windowDays: 45 };

function parseClockMin(hhmm: string): number {
  const [h, m] = hhmm.split(':').map((n) => parseInt(n, 10));
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

function toClock(totalMin: number): string {
  const wrapped = ((Math.round(totalMin) % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Block length in minutes, handling overnight wrap (22:00→06:00 = 480). */
export function rangeMinutes(tr: TimeRange): number {
  const d = parseClockMin(tr.endTime) - parseClockMin(tr.startTime);
  // A zero-length block is 0 minutes, NOT a full 24h wrap — only a genuine
  // negative (overnight) span wraps forward a day.
  if (d === 0) return 0;
  return d > 0 ? d : d + 1440;
}

/** Keep each block's start, move its end so the block lasts `minutes`. */
export function resizeRange(tr: TimeRange, minutes: number): TimeRange {
  return { startTime: tr.startTime, endTime: toClock(parseClockMin(tr.startTime) + minutes) };
}

/**
 * Sessions that count as evidence for an element: explicitly linked
 * (linkedElementId) or tagged/labelled with the element's name.
 */
export function sessionsForElement(element: Element, sessions: Session[]): Session[] {
  // Corrupt/legacy persisted rows may lack name/label — coerce rather than crash.
  const name = (element.name ?? '').trim().toLowerCase();
  return sessions.filter((s) => {
    if (s.linkedElementId === element.id) return true;
    if (!name) return false;
    const tag = (s.courseOrTag ?? '').trim().toLowerCase();
    const label = (s.label ?? '').trim().toLowerCase();
    return tag === name || label === name;
  });
}

function medianMinutes(sessions: Session[]): number | null {
  const closed = statableSessions(sessions);
  if (closed.length === 0) return null;
  const mins = closed
    .map((s) => (sessionDurationMs(s) as number) / 60000)
    .sort((a, b) => a - b);
  const mid = Math.floor(mins.length / 2);
  const med = mins.length % 2 === 1 ? mins[mid] : (mins[mid - 1] + mins[mid]) / 2;
  // Round to 5-min grid, floor at 5, cap at 24h: an HH:MM range can't represent
  // more than a day, and an uncapped median would make resizeRange wrap so the
  // applied schedule never matches the suggestion (re-suggesting forever).
  return Math.min(1440, Math.max(5, Math.round(med / 5) * 5));
}

function suggestForSchedule(
  element: Element,
  schedule: ElementSchedule,
  median: number,
  count: number,
  minDelta: number,
): TuneSuggestion | null {
  const ranges = schedule.timeRanges ?? [];
  if (ranges.length === 0) return null;

  // Each tracked session corresponds to ONE block (a morning commute, one gym
  // visit), so compare the median against block lengths, not the daily total.
  const lengths = ranges.map(rangeMinutes);
  const drifted = lengths.some((len) => Math.abs(len - median) >= minDelta);
  if (!drifted) return null;

  return {
    elementId: element.id,
    elementName: element.name,
    scheduleId: schedule.id,
    scheduledMinutes: lengths,
    trackedMedianMinutes: median,
    sessionCount: count,
    suggestedTimeRanges: ranges.map((tr) => resizeRange(tr, median)),
    message: `Your ${element.name.toLowerCase()} sessions run ~${median} min (median of ${count}) vs ${lengths[0]} min scheduled — update schedule?`,
  };
}

/** Suggestions for one element across all of its schedules. */
export function suggestForElement(
  element: Element,
  sessions: Session[],
  options: TuneOptions = {},
): TuneSuggestion[] {
  const opts = { ...DEFAULTS, ...options };
  const now = opts.now ?? new Date();
  const since = now.getTime() - opts.windowDays * 24 * 60 * 60 * 1000;

  const matching = sessionsForElement(element, sessions).filter(
    (s) => new Date(s.startedAt).getTime() >= since,
  );
  const closed = statableSessions(matching);
  if (closed.length < opts.minSessions) return [];

  const median = medianMinutes(closed);
  if (median === null) return [];

  const out: TuneSuggestion[] = [];
  for (const sched of element.schedules ?? []) {
    const s = suggestForSchedule(element, sched, median, closed.length, opts.minDeltaMinutes);
    if (s) out.push(s);
  }
  return out;
}

/** Suggestions across all elements (the sessions screen calls this). */
export function suggestAdjustments(
  elements: Element[],
  sessions: Session[],
  options: TuneOptions = {},
): TuneSuggestion[] {
  return elements.flatMap((el) => suggestForElement(el, sessions, options));
}

/**
 * Apply a suggestion, returning a NEW element (callers hand the result to
 * CalendarContext.setElements). No-op clone if the schedule vanished.
 */
export function applySuggestion(element: Element, suggestion: TuneSuggestion): Element {
  if (element.id !== suggestion.elementId) return element;
  return {
    ...element,
    schedules: (element.schedules ?? []).map((sched) =>
      sched.id === suggestion.scheduleId
        ? { ...sched, timeRanges: suggestion.suggestedTimeRanges.map((tr) => ({ ...tr })) }
        : sched,
    ),
  };
}
