/**
 * Skeypr domain model — ported from the Capacitor app's main.tsx.
 * Pure types, no platform dependencies.
 */

export interface ElementSchedule {
  id: string;
  activeDays: string[]; // ['Mo', 'Tu', ...]
  timeRanges: { startTime: string; endTime: string }[];
}

export interface Element {
  id: string;
  color: string;
  name: string;
  desc: string;
  schedules?: ElementSchedule[];
  // Deprecated, kept for migration compatibility with older saved data.
  timeRanges?: { startTime: string; endTime: string }[];
  activeDays?: string[];
}

export interface SignalNotification {
  value: number;
  unit: 'minutes' | 'hours' | 'days';
}

export interface Signal {
  id: string;
  color: string;
  name: string;
  desc: string;
  notifications?: SignalNotification[];
}

export interface CalendarEvent {
  id: string;
  title: string;
  description?: string;
  date: string; // ISO string for the day
  startTime: number; // hour (0-23.75)
  duration: number; // in hours
  color: string;
  signalId?: string;
  elementId?: string;
  notifications?: SignalNotification[];
  attachmentUrl?: string;
  attachmentType?: string;
  /**
   * How this event got onto the calendar:
   *  - 'manual' (default/undefined) = the user created it
   *  - 'ai'     = created from the Add tab's on-device classifier
   *  - 'auto'   = inferred by the activity auto-fill engine (provisional until confirmed)
   *  - 'import' = pulled from an external calendar feed (Canvas, Google, Apple…)
   */
  source?: 'manual' | 'ai' | 'auto' | 'import';
  /** Stable id from an imported feed (ICS UID), used to de-dupe on re-import. */
  externalId?: string;
  /** Lasts the whole day (a holiday, a birthday): a dot on the day view, not a block of time. */
  allDay?: boolean;
  /** Checked off in the List view's to-do mode. */
  completed?: boolean;
  /**
   * Id of this event's scheduled local notification (if one was set), so edits
   * and deletes can cancel it instead of leaving duplicates/orphans behind.
   * Optional: older persisted events load fine without it.
   */
  notificationId?: string;
  /**
   * What a person acts on in a long pasted invite, read out of `description`
   * once (src/ai/eventNotes.ts). `description` itself is never changed.
   */
  actionable?: EventActionable;
}

/** One timed line of an event's agenda, both parts copied from its notes. */
export interface AgendaItem {
  time: string;
  label: string;
}

/**
 * The actionable part of an event's notes. Every field was found in the notes
 * themselves; `textKey` ties it to the exact text it was read from, so an
 * edited or re synced description is read again rather than shown stale.
 */
export interface EventActionable {
  /** One line, ready to be a maps query. */
  address?: string;
  /** The event page or the join link. */
  link?: string;
  agenda?: AgendaItem[];
  parsedAt: number;
  source: 'ai' | 'rules';
  textKey: string;
  /** The AI was asked and did not answer; asked again a day later. */
  aiTried?: boolean;
}

/**
 * Notification tone. 'default' = system sound; the four named tones are CAF
 * files bundled in ios/Skeypr (chime/bell/pulse/alarm.caf); 'silent' = banner
 * only. 'alarm' is the loud, urgent one — pick it for wake-me-up reminders.
 */
export type ReminderTone = 'default' | 'chime' | 'bell' | 'pulse' | 'alarm' | 'silent';

export interface ReminderRecurrence {
  type:
    | 'once'
    | 'yearly'
    | 'semi-annually'
    | 'quarterly'
    | 'monthly'
    | 'bi-weekly'
    | 'weekly'
    | 'daily'
    | 'custom';
  customInterval?: number;
  /**
   * 'minutes' exists because people ask for it: "an alarm every 5 minutes for
   * the rest of the day" was the single most common request from the testers
   * who were handed a phone, and until now it was not representable at all —
   * so it parsed to one reminder at 09:00 that had already passed and never
   * fired. Nothing surfaced the failure.
   */
  customUnit?: 'minutes' | 'hours' | 'days' | 'weeks' | 'months';
  /**
   * When the repeat stops, as an ISO datetime. Absent means it repeats
   * indefinitely — fine for "every Monday", ruinous for "every 5 minutes",
   * which is why the interval fan-out in services/notifications.ts refuses to
   * schedule a sub-hourly cadence without one.
   */
  until?: string;
  /**
   * Days a weekly repeat lands on, 0=Sunday…6=Saturday. "cs class monday
   * wednesday friday" is one reminder with three weekdays, not three
   * reminders — and previously it silently became one, on Monday.
   */
  weekdays?: number[];
}

export interface Reminder {
  id: string;
  title: string;
  description?: string;
  date: string; // ISO date string (start date)
  endDate?: string;
  startTime?: string; // HH:mm
  endTime?: string; // HH:mm
  categoryId?: string;
  completed: boolean;
  notifications?: SignalNotification[];
  recurrence?: ReminderRecurrence;
  /** Notification sound; absent = 'default'. */
  tone?: ReminderTone;
  /**
   * Id of this reminder's scheduled local notification (if one was set), so
   * edits and deletes can cancel it instead of leaving duplicates/orphans.
   * Optional: older persisted reminders load fine without it.
   */
  notificationId?: string;
}

export interface ReminderCategory {
  id: string;
  name: string;
  color: string;
  icon?: string;
}

export interface Habit {
  id: string;
  name: string;
  color: string;
  /** Daily goal: number of completions. Habits are tap-to-log — v1 reads no sensors. */
  target: number;
  /** Per-day progress keyed by yyyy-mm-dd. */
  log: Record<string, number>;
  createdAt: string;
}
