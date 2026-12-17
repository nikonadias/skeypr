/**
 * Pure helpers behind OutreachContext (touch logging, status derivation,
 * follow-up date logic). Kept free of React/React-Native imports so they are
 * unit-testable with plain jest — see __tests__/outreachHelpers.test.ts.
 */

import type { TransKey } from '@/lib/translations';
import type {
  ContactStatus,
  OutreachContact,
  OutreachTouch,
  TouchKind,
  TouchOutcome,
} from '@/types/outreach';

export function outreachId(): string {
  return `${Date.now()}_${Math.round(Math.random() * 1e6)}`;
}

// ---------------------------------------------------------------------------
// Touch logging
// ---------------------------------------------------------------------------

/** Build a full OutreachTouch (id + timestamp defaults) from partial fields. */
export function makeTouch(touch: {
  kind: TouchKind;
  outcome: TouchOutcome;
  note?: string;
  at?: string;
}): OutreachTouch {
  return {
    id: outreachId(),
    kind: touch.kind,
    outcome: touch.outcome,
    note: touch.note?.trim() || undefined,
    at: touch.at ?? new Date().toISOString(),
  };
}

/** Insert a prebuilt touch keeping the log newest-first. */
export function insertTouch(contact: OutreachContact, entry: OutreachTouch): OutreachContact {
  const touches = [entry, ...contact.touches].sort(
    (a, b) => new Date(b.at).getTime() - new Date(a.at).getTime(),
  );
  return { ...contact, touches };
}

/** Prepend a new touch (log is newest-first) and return the updated contact. */
export function appendTouch(
  contact: OutreachContact,
  touch: { kind: TouchKind; outcome: TouchOutcome; note?: string; at?: string },
): OutreachContact {
  return insertTouch(contact, makeTouch(touch));
}

/**
 * Revise an existing touch in place (the auto-logged 'attempted' entry being
 * upgraded from the return-flow sheet). Keeps the original id and timestamp —
 * the call happened when it happened; only kind/outcome/note change.
 */
export function reviseTouch(
  contact: OutreachContact,
  touchId: string,
  updates: { kind?: TouchKind; outcome?: TouchOutcome; note?: string },
): OutreachContact {
  return {
    ...contact,
    touches: contact.touches.map((t) =>
      t.id === touchId
        ? {
            ...t,
            kind: updates.kind ?? t.kind,
            outcome: updates.outcome ?? t.outcome,
            note: updates.note !== undefined ? updates.note.trim() || undefined : t.note,
          }
        : t,
    ),
  };
}

/** Most recent touch, if any (touches are kept newest-first). */
export function lastTouch(contact: OutreachContact): OutreachTouch | undefined {
  return contact.touches[0];
}

/** Row-chip status: 'new' until the first touch, then the latest outcome. */
export function deriveStatus(contact: OutreachContact): ContactStatus {
  return contact.touches[0]?.outcome ?? 'new';
}

export const STATUS_LABEL: Record<ContactStatus, string> = {
  new: 'New',
  attempted: 'Called',
  sent: 'Texted',
  reached: 'Reached',
  voicemail: 'Voicemail',
  'no-answer': 'No answer',
  replied: 'Replied',
  booked: 'Booked',
};

/** Translation key per status — render sites call `t(STATUS_KEY[status])`. */
export const STATUS_KEY: Record<ContactStatus, TransKey> = {
  new: 'outreach.status.new',
  attempted: 'outreach.status.attempted',
  sent: 'outreach.status.sent',
  reached: 'outreach.status.reached',
  voicemail: 'outreach.status.voicemail',
  'no-answer': 'outreach.status.noAnswer',
  replied: 'outreach.status.replied',
  booked: 'outreach.status.booked',
};

// ---------------------------------------------------------------------------
// Follow-up date logic
// ---------------------------------------------------------------------------

export type FollowUpOption = 'later-today' | 'tomorrow' | 'in-3-days' | 'next-week';

export const FOLLOW_UP_OPTIONS: { key: FollowUpOption; label: string }[] = [
  { key: 'later-today', label: 'Later today' },
  { key: 'tomorrow', label: 'Tomorrow' },
  { key: 'in-3-days', label: 'In 3 days' },
  { key: 'next-week', label: 'Next week' },
];

/** Translation key per quick option — render sites call `t(FOLLOW_UP_KEY[key])`. */
export const FOLLOW_UP_KEY: Record<FollowUpOption, TransKey> = {
  'later-today': 'outreach.fu.laterToday',
  tomorrow: 'outreach.fu.tomorrow',
  'in-3-days': 'outreach.fu.in3days',
  'next-week': 'outreach.fu.nextWeek',
};

/**
 * Resolve a quick follow-up option to a concrete Date.
 * - 'later-today' = now + 3h (rounded to the next full hour).
 * - Day-based options land at 09:00 local on the target day.
 */
export function followUpDate(option: FollowUpOption, now: Date = new Date()): Date {
  const d = new Date(now.getTime());
  if (option === 'later-today') {
    d.setTime(d.getTime() + 3 * 60 * 60 * 1000);
    if (d.getMinutes() > 0 || d.getSeconds() > 0 || d.getMilliseconds() > 0) {
      d.setHours(d.getHours() + 1);
    }
    d.setMinutes(0, 0, 0);
    return d;
  }
  const days = option === 'tomorrow' ? 1 : option === 'in-3-days' ? 3 : 7;
  d.setDate(d.getDate() + days);
  d.setHours(9, 0, 0, 0);
  return d;
}

/** Local-date `YYYY-MM-DD` (matches Reminder.date usage across the app). */
export function toLocalDateString(d: Date): string {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** `HH:mm` (matches Reminder.startTime). */
export function toTimeString(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** The Reminder fields OutreachContext feeds into RemindersContext.addReminder. */
export function followUpReminderFields(contactName: string, at: Date): {
  title: string;
  description: string;
  date: string;
  startTime: string;
} {
  return {
    title: `Follow up: ${contactName}`,
    description: 'Outreach follow-up (Skeypr Lists)',
    date: toLocalDateString(at),
    startTime: toTimeString(at),
  };
}

// ---------------------------------------------------------------------------
// Display formatting
// ---------------------------------------------------------------------------

/**
 * Compact relative timestamp for rows: "now", "35m ago", "in 3h" (en) /
 * "ahora", "hace 35m", "en 3h" (es). Unit letters stay compact and shared.
 */
export function formatRelative(iso: string, now: Date = new Date(), lang: 'en' | 'es' = 'en'): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const diffMs = now.getTime() - then;
  if (diffMs < 0) {
    // Future (e.g. next follow-up): mirror the same units.
    const abs = -diffMs;
    return lang === 'es' ? `en ${spanLabel(abs)}` : `in ${spanLabel(abs)}`;
  }
  if (diffMs < 60 * 1000) return lang === 'es' ? 'ahora' : 'now';
  return lang === 'es' ? `hace ${spanLabel(diffMs)}` : `${spanLabel(diffMs)} ago`;
}

function spanLabel(ms: number): string {
  const m = Math.floor(ms / 60000);
  if (m < 60) return `${Math.max(m, 1)}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  const w = Math.floor(d / 7);
  if (w < 5) return `${w}w`;
  // Anything under a full year reads in months (capped at 11) — otherwise days
  // 360–364 gave "12mo" via d/30 yet "0y" via d/365.
  if (d < 365) return `${Math.min(11, Math.floor(d / 30))}mo`;
  return `${Math.floor(d / 365)}y`;
}
