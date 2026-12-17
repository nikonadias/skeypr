/**
 * Pure statistics over tracked Sessions — the "how long do things actually
 * take" engine behind the sessions screen and the element auto-tuner.
 *
 * All functions are pure (no storage, no platform APIs) so they are fully
 * unit-testable (see __tests__/sessionStats.test.ts).
 */

import { sessionDurationMs, type Session, type SessionKind } from '@/types/sessions';

export type Trend = 'up' | 'down' | 'flat';

export interface DurationStats {
  count: number;
  averageMs: number;
  medianMs: number;
  /** Are recent sessions running longer ('up'), shorter ('down'), or about the same? */
  trend: Trend;
}

export interface SessionEstimate {
  /** Best guess duration for the next session of this type (median). */
  ms: number;
  count: number;
  /** What the estimate was matched on. */
  basis: 'tag' | 'kind';
}

/** Sessions shorter than this are treated as accidental taps and excluded from stats. */
export const MIN_STATABLE_MS = 60 * 1000;

/**
 * And sessions longer than this are treated as forgotten timers (an open
 * session auto-closed by the NEXT startSession can span days) and excluded,
 * so one phantom multi-day session can't wreck estimates, trends or the
 * element auto-tuner.
 */
export const MAX_STATABLE_MS = 24 * 60 * 60 * 1000;

/** Closed, plausibly-real sessions in chronological order (oldest first). */
export function statableSessions(sessions: Session[]): Session[] {
  return sessions
    .filter((s) => {
      const d = sessionDurationMs(s);
      return d !== null && d >= MIN_STATABLE_MS && d <= MAX_STATABLE_MS;
    })
    .sort((a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime());
}

function median(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}

/**
 * Trend of chronologically-ordered durations: compare the mean of the older
 * half to the newer half; a >15% shift either way counts as a trend. Needs at
 * least 4 data points to say anything but 'flat'.
 */
export function durationTrend(durationsChronological: number[]): Trend {
  const n = durationsChronological.length;
  if (n < 4) return 'flat';
  const half = Math.floor(n / 2);
  const older = mean(durationsChronological.slice(0, half));
  const newer = mean(durationsChronological.slice(n - half));
  if (older <= 0) return 'flat';
  const ratio = newer / older;
  if (ratio > 1.15) return 'up';
  if (ratio < 0.85) return 'down';
  return 'flat';
}

/** Stats over an arbitrary set of sessions (open/too-short ones are excluded). */
export function computeStats(sessions: Session[]): DurationStats | null {
  const closed = statableSessions(sessions);
  if (closed.length === 0) return null;
  const durations = closed.map((s) => sessionDurationMs(s) as number);
  const sorted = [...durations].sort((a, b) => a - b);
  return {
    count: durations.length,
    averageMs: mean(durations),
    medianMs: median(sorted),
    trend: durationTrend(durations),
  };
}

const normTag = (t: string | undefined): string => (t ?? '').trim().toLowerCase();

/** Per-kind stats map (only kinds that have statable sessions appear). */
export function statsByKind(sessions: Session[]): Partial<Record<SessionKind, DurationStats>> {
  // Null-proto so a corrupt persisted kind like "__proto__" is a normal key
  // rather than a prototype write that silently drops the group.
  const out: Partial<Record<SessionKind, DurationStats>> = Object.create(null);
  const kinds = new Set(sessions.map((s) => s.kind));
  for (const kind of kinds) {
    const stats = computeStats(sessions.filter((s) => s.kind === kind));
    if (stats) out[kind] = stats;
  }
  return out;
}

/** Per-tag stats map keyed by the normalized (trimmed, lowercased) tag. */
export function statsByTag(sessions: Session[]): Record<string, DurationStats> {
  const out: Record<string, DurationStats> = Object.create(null);
  const tags = new Set(sessions.map((s) => normTag(s.courseOrTag)).filter(Boolean));
  for (const tag of tags) {
    const stats = computeStats(sessions.filter((s) => normTag(s.courseOrTag) === tag));
    if (stats) out[tag] = stats;
  }
  return out;
}

/**
 * "How long will a new assignment of type X take?" — prefer sessions matching
 * the tag (most specific), fall back to the kind. Median is used because
 * one marathon all-nighter shouldn't wreck the estimate.
 */
export function estimateFor(
  sessions: Session[],
  query: { kind?: SessionKind; tag?: string },
): SessionEstimate | null {
  const tag = normTag(query.tag);
  if (tag) {
    const byTag = computeStats(sessions.filter((s) => normTag(s.courseOrTag) === tag));
    if (byTag) return { ms: byTag.medianMs, count: byTag.count, basis: 'tag' };
  }
  if (query.kind) {
    const byKind = computeStats(sessions.filter((s) => s.kind === query.kind));
    if (byKind) return { ms: byKind.medianMs, count: byKind.count, basis: 'kind' };
  }
  return null;
}

/** "2h 24m", "45m", "under a minute". Rounds to the nearest minute. */
export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms)) return 'under a minute'; // NaN/Infinity → never render "NaNm"
  const totalMin = Math.round(ms / 60000);
  if (totalMin < 1) return 'under a minute';
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** Approximate phrasing for estimates: "~2.5h" / "~40 min". */
export function formatApproxMs(ms: number): string {
  const totalMin = Math.round(ms / 60000);
  if (totalMin < 60) return `~${Math.max(totalMin, 1)} min`;
  const halfHours = Math.round(totalMin / 30) / 2;
  return `~${halfHours}h`;
}

/** One-line human summary for a group: "usually ~2.5h · 5 sessions · trending down". */
export function summarizeStats(stats: DurationStats): string {
  const parts = [
    `usually ${formatApproxMs(stats.medianMs)}`,
    `${stats.count} session${stats.count === 1 ? '' : 's'}`,
  ];
  if (stats.trend !== 'flat') parts.push(stats.trend === 'up' ? 'trending longer' : 'trending shorter');
  return parts.join(' · ');
}
