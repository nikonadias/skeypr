/**
 * Session tracking domain model (student mode).
 *
 * A Session is a tracked span of real time spent on something — an assignment,
 * a study block, a commute, a workout, a work shift — as opposed to a
 * CalendarEvent (which is *planned* time). Sessions are what let Skeypr learn
 * how long things actually take and tune Element schedules to reality.
 *
 * Pure types, no platform dependencies (mirrors src/lib/types.ts).
 */

export type SessionKind = 'assignment' | 'study' | 'commute' | 'workout' | 'shift' | 'other';

export type SessionSource = 'manual' | 'voice' | 'auto';

export interface Session {
  id: string;
  kind: SessionKind;
  /** Free-text label, e.g. "Psych essay draft" or "Home → Campus". */
  label: string;
  /** Course or tag bucket used for grouping/stats, e.g. "PSY 101" or "essays". */
  courseOrTag?: string;
  startedAt: string; // ISO timestamp
  /** Absent while the session is still running. */
  endedAt?: string; // ISO timestamp
  /** How the session was captured: user tap, voice command, or auto-detection. */
  source: SessionSource;
  /** Element this session is evidence for (feeds the element auto-tuner). */
  linkedElementId?: string;
  /** What the person wrote while the session ran (Eli, 2026-11-01: cold calling notes). */
  notes?: SessionNote[];
  /** Set once the notes were handed to the Skeypr agent to file. */
  notesFiledAt?: string;
}

export interface SessionNote {
  at: string; // ISO timestamp
  text: string;
}

export const SESSION_KINDS: SessionKind[] = [
  'assignment',
  'study',
  'commute',
  'workout',
  'shift',
  'other',
];

/** A session is "open" (running) while it has no end timestamp. */
export function isOpenSession(s: Session): boolean {
  return !s.endedAt;
}

/** Duration in ms of a closed session; open/invalid sessions return null. */
export function sessionDurationMs(s: Session): number | null {
  if (!s.endedAt) return null;
  const start = new Date(s.startedAt).getTime();
  const end = new Date(s.endedAt).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return end - start;
}
