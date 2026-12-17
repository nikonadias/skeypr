import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';

import { reminderOccursOn } from '@/lib/reminderOccurrences';
import type { CalendarEvent, Reminder, ReminderTone } from '@/lib/types';

/**
 * Local event reminders. Every call is wrapped so a failure here
 * (permission denied, unsupported environment) can never break event creation.
 */

let handlerSet = false;
function ensureHandler() {
  if (handlerSet) return;
  handlerSet = true;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

/**
 * Parse a bare 'yyyy-mm-dd' string as LOCAL midnight. `new Date('yyyy-mm-dd')`
 * parses as UTC midnight, which lands on the previous day in negative-offset
 * timezones (Miami) and would shift every notification a day early.
 */
function parseLocalDate(iso: string): Date {
  const [y, m, d] = (iso ?? '').slice(0, 10).split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return new Date(NaN);
  const dt = new Date(2000, 0, 1);
  dt.setFullYear(y, m - 1, d);
  dt.setHours(0, 0, 0, 0);
  // Reject rolled-over impossible dates (Feb 30 → Mar 2): a real stored date
  // round-trips its components exactly.
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return new Date(NaN);
  return dt;
}

/** Clock "HH:mm" → {hour,minute}, or null if either is out of range / non-numeric. */
function parseClock(hhmm: string | undefined, fallback: { hour: number; minute: number }): { hour: number; minute: number } | null {
  if (hhmm == null) return fallback;
  const [h, m] = hhmm.split(':').map((n) => parseInt(n, 10));
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
  return { hour: h, minute: m };
}

/**
 * Reminder tone → notification `sound`. Named tones are CAF files bundled in
 * the iOS app target (ios/Skeypr/*.caf, registered in project.pbxproj);
 * 'default'/absent = system sound (true), 'silent' = banner only (false).
 */
function toneToSound(tone?: ReminderTone): string | boolean {
  switch (tone) {
    case 'chime':
    case 'bell':
    case 'pulse':
    case 'alarm':
      return `${tone}.caf`;
    case 'silent':
      return false;
    default:
      return true;
  }
}

/**
 * Cancel a previously scheduled local notification. Guarded no-throw wrapper:
 * a missing/already-fired/never-scheduled id is a no-op, never an error.
 */
export async function cancelNotification(id?: string | null): Promise<void> {
  if (!id) return;
  try {
    await Notifications.cancelScheduledNotificationAsync(id);
  } catch {
    // already fired, never scheduled, or unsupported environment — nothing to clean up
  }
}

export async function ensureNotificationPermission(): Promise<boolean> {
  try {
    const current = await Notifications.getPermissionsAsync();
    if (current.granted) return true;
    if (!current.canAskAgain) return false;
    const req = await Notifications.requestPermissionsAsync();
    return req.granted;
  } catch {
    return false;
  }
}

/** Fire a reminder `leadMinutes` before the event start. Returns the id, or null if not scheduled. */
export async function scheduleEventReminder(
  event: CalendarEvent,
  leadMinutes = 10,
): Promise<string | null> {
  try {
    ensureHandler();
    const granted = await ensureNotificationPermission();
    if (!granted) return null;

    const start = parseLocalDate(event.date);
    // Reject invalid date / non-finite start-time / non-finite lead so we never
    // schedule an "Invalid Date" trigger or a "Starts at NaN:NaN" body.
    if (Number.isNaN(start.getTime()) || !Number.isFinite(event.startTime) || !Number.isFinite(leadMinutes)) return null;
    let hour = Math.floor(event.startTime);
    let minute = Math.round((event.startTime - hour) * 60);
    if (minute === 60) { hour += 1; minute = 0; }
    if (hour < 0 || hour > 23) return null; // out-of-range start time
    start.setHours(hour, minute, 0, 0);
    const fireAt = new Date(start.getTime() - leadMinutes * 60_000);

    // Don't schedule reminders in the past (also rejects any residual NaN).
    if (!(fireAt.getTime() > Date.now())) return null;

    return await Notifications.scheduleNotificationAsync({
      content: {
        title: event.title,
        body: `Starts at ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
        data: { eventId: event.id },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: fireAt,
      },
    });
  } catch {
    return null;
  }
}

/** Move an event's alarm to its new day or time. Returns the new id, or null when none was set. */
export async function moveEventAlarm(event: CalendarEvent): Promise<string | null> {
  await cancelNotification(event.notificationId);
  return scheduleEventReminder(event);
}

/**
 * iOS keeps only the 64 soonest pending local notifications per app and drops
 * the rest silently. "Every 5 minutes for the rest of the day", asked at
 * 2:20pm, is 116 fires — so a naive fan-out would lose half of them AND evict
 * every other reminder the user has. We schedule a window and re-arm later.
 */
export const IOS_PENDING_LIMIT = 64;
/** Left for everything else the user has scheduled. */
export const INTERVAL_SERIES_BUDGET = 48;
/** Most dated reminder fires pending at once across every reminder, a few short of the limit. */
export const TOTAL_PENDING_BUDGET = 60;
/** Dated fires kept ahead for one cadence no repeating trigger can express. */
export const REMINDER_WINDOW_FIRES = 12;
/** A new reminder still gets its next few fires on a full queue: iOS keeps the soonest. */
const MIN_NEW_FIRES = 4;
/** How far ahead the day walk looks: three years reaches a yearly or a 24 month cadence. */
const WINDOW_HORIZON_DAYS = 1100;

/**
 * Occurrence times for an interval repeat, from `from` (exclusive) until the
 * series ends — capped at `budget`. Pure, so the arithmetic is testable
 * without a notification system.
 *
 * Returns [] rather than throwing for a nonsense interval: a corrupt reminder
 * should quietly schedule nothing, not crash the save that created it.
 */
export function intervalOccurrences(
  start: Date,
  intervalMinutes: number,
  until: Date | null,
  from: Date,
  budget = INTERVAL_SERIES_BUDGET,
): Date[] {
  if (!Number.isFinite(intervalMinutes) || intervalMinutes <= 0) return [];
  if (Number.isNaN(start.getTime())) return [];
  if (until && Number.isNaN(until.getTime())) return [];

  const stepMs = Math.round(intervalMinutes * 60_000);
  const out: Date[] = [];
  // Jump straight to the first occurrence after `from` instead of walking from
  // `start` — a series begun days ago must not loop a million times to catch up.
  const behind = from.getTime() - start.getTime();
  const skipped = behind > 0 ? Math.ceil(behind / stepMs) : 0;
  let t = start.getTime() + skipped * stepMs;
  if (t <= from.getTime()) t += stepMs;

  while (out.length < budget) {
    if (until && t > until.getTime()) break;
    out.push(new Date(t));
    t += stepMs;
  }
  return out;
}

/**
 * How many fires a series would produce in total — what we warn the user about.
 * With `from`, only the fires still ahead of that moment are counted, walking
 * exactly the way intervalOccurrences does, so the number shown before saving
 * is the number that gets scheduled.
 */
export function intervalOccurrenceCount(
  start: Date,
  intervalMinutes: number,
  until: Date | null,
  from?: Date,
): number {
  if (!until || !Number.isFinite(intervalMinutes) || intervalMinutes <= 0) return Infinity;
  if (Number.isNaN(start.getTime()) || Number.isNaN(until.getTime())) return 0;
  const stepMs = Math.round(intervalMinutes * 60_000);
  if (from) {
    const behind = from.getTime() - start.getTime();
    const skipped = behind > 0 ? Math.ceil(behind / stepMs) : 0;
    let t = start.getTime() + skipped * stepMs;
    if (t <= from.getTime()) t += stepMs;
    if (t > until.getTime()) return 0;
    return Math.floor((until.getTime() - t) / stepMs) + 1;
  }
  const span = until.getTime() - start.getTime();
  if (span < 0) return 0;
  return Math.floor(span / stepMs) + 1;
}

/** Minutes per unit for a custom cadence. */
const UNIT_MINUTES: Record<string, number> = {
  minutes: 1,
  hours: 60,
  days: 60 * 24,
  weeks: 60 * 24 * 7,
};

/**
 * A custom recurrence expressed in minutes, or null when it is not an interval
 * cadence we can fan out (months vary in length — that stays a calendar trigger).
 */
export function recurrenceIntervalMinutes(reminder: Reminder): number | null {
  const rec = reminder.recurrence;
  if (rec?.type !== 'custom') return null;
  const unit = rec.customUnit ?? 'days';
  const per = UNIT_MINUTES[unit];
  if (!per) return null;
  const n = Number(rec.customInterval);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n * per;
}

/** Local end of day for a reminder's endDate, or null when it has none that parses. */
function endOfEndDate(reminder: Reminder): Date | null {
  if (!reminder.endDate) return null;
  const end = parseLocalDate(reminder.endDate);
  if (Number.isNaN(end.getTime())) return null;
  end.setHours(23, 59, 59, 999);
  return end;
}

/** The earlier of `recurrence.until` and `endDate`. A corrupt `until` yields undefined: schedule nothing. */
function reminderUntil(reminder: Reminder): Date | null | undefined {
  const raw = reminder.recurrence?.until;
  const until = raw ? new Date(raw) : null;
  if (until && Number.isNaN(until.getTime())) return undefined;
  const end = endOfEndDate(reminder);
  if (until && end) return until < end ? until : end;
  return until ?? end;
}

/**
 * The next `cap` fires of a reminder, later than `now`. Custom days and weeks
 * step on the local calendar, so a fire keeps its clock time across a daylight
 * saving change; minutes and hours stay fixed intervals.
 */
export function reminderFires(reminder: Reminder, now: Date, cap: number): Date[] {
  const start = parseLocalDate(reminder.date);
  if (Number.isNaN(start.getTime())) return [];
  const clock = parseClock(reminder.startTime, { hour: 9, minute: 0 });
  if (!clock) return [];
  const until = reminderUntil(reminder);
  if (until === undefined) return [];
  const at = (dayOffset: number) =>
    new Date(start.getFullYear(), start.getMonth(), start.getDate() + dayOffset, clock.hour, clock.minute, 0, 0);

  const intervalMinutes = recurrenceIntervalMinutes(reminder);
  const rec = reminder.recurrence;
  if (intervalMinutes !== null) {
    if (intervalMinutes < 60 && !until) return [];
    const stepDays = intervalMinutes / UNIT_MINUTES.days;
    const calendarUnit = (rec?.customUnit ?? 'days') === 'days' || rec?.customUnit === 'weeks';
    if (!calendarUnit || !Number.isInteger(stepDays)) {
      start.setHours(clock.hour, clock.minute, 0, 0);
      return intervalOccurrences(start, intervalMinutes, until, now, cap);
    }
    const elapsed = Math.floor((now.getTime() - start.getTime()) / (UNIT_MINUTES.days * 60_000));
    const fires: Date[] = [];
    for (let k = Math.max(0, Math.floor(elapsed / stepDays) - 1); fires.length < cap; k++) {
      const t = at(k * stepDays);
      if (until && t > until) break;
      if (t > now) fires.push(t);
    }
    return fires;
  }

  // A weekday set is not in reminderOccursOn, which steps from the base day.
  const weekdays = rec?.type === 'weekly' && (rec.weekdays?.length ?? 0) > 1 ? rec.weekdays : null;
  const occurs = (day: Date) =>
    weekdays ? reminderOccursOn({ ...reminder, recurrence: { type: 'daily' } }, day) && weekdays.includes(day.getDay()) : reminderOccursOn(reminder, day);

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const offset = Math.max(0, Math.round((today.getTime() - start.getTime()) / (UNIT_MINUTES.days * 60_000)) - 1);
  const fires: Date[] = [];
  for (let i = 0; i < WINDOW_HORIZON_DAYS && fires.length < cap; i++) {
    const t = at(offset + i);
    if (until && t > until) break;
    if (t > now && occurs(t)) fires.push(t);
  }
  return fires;
}

/**
 * How a reminder gets its alarm:
 * off, none, because it is done.
 * once, one dated fire.
 * repeat, a repeating calendar trigger, which needs no app launch to keep going.
 * window, dated fires topped up on foreground, for what a calendar trigger
 * cannot say: bi-weekly and longer, an end date, or a start still ahead, since a
 * trigger holds only clock fields and would fire from the next match.
 */
function alarmMode(reminder: Reminder, now: Date): 'off' | 'once' | 'repeat' | 'window' {
  if (reminder.completed) return 'off';
  if (recurrenceIntervalMinutes(reminder) !== null) return 'window';
  const rec = reminder.recurrence;
  switch (rec?.type) {
    case 'bi-weekly':
    case 'quarterly':
    case 'semi-annually':
      return 'window';
    case 'custom':
      return rec.customUnit === 'months' && Number(rec.customInterval) > 0 ? 'window' : 'once';
    case 'daily':
    case 'weekly':
    case 'monthly':
    case 'yearly': {
      if (reminderUntil(reminder)) return 'window';
      const start = parseLocalDate(reminder.date);
      const clock = parseClock(reminder.startTime, { hour: 9, minute: 0 });
      if (clock) start.setHours(clock.hour, clock.minute, 0, 0);
      return start.getTime() > now.getTime() ? 'window' : 'repeat';
    }
    default:
      return 'once';
  }
}

const fireCap = (reminder: Reminder) =>
  recurrenceIntervalMinutes(reminder) !== null ? INTERVAL_SERIES_BUDGET : REMINDER_WINDOW_FIRES;

/** Slots left for one reminder once everything else pending is counted. */
async function pendingRoomFor(reminderId: string): Promise<number> {
  const pending = await Notifications.getAllScheduledNotificationsAsync();
  const others = pending.filter((n) => (n?.content?.data as { reminderId?: unknown } | undefined)?.reminderId !== reminderId);
  return Math.max(MIN_NEW_FIRES, TOTAL_PENDING_BUDGET - others.length);
}

/**
 * Schedule an interval series as discrete dated notifications, newest window
 * first. Returns every id created so the caller can cancel the whole series.
 *
 * A sub-hourly cadence with no `until` is REFUSED: "every 5 minutes forever"
 * would consume the device's entire notification budget within the hour and
 * evict everything else the user relies on. That is a decision the user has to
 * make explicitly, and the Add sheet asks.
 */
export async function scheduleIntervalSeries(
  asStored: Reminder,
  now: Date = new Date(),
  budget?: number,
): Promise<string[]> {
  const reminder = alarmView(asStored);
  try {
    ensureHandler();
    const granted = await ensureNotificationPermission();
    if (!granted) return [];

    const cap = budget ?? Math.min(fireCap(reminder), await pendingRoomFor(reminder.id));
    const fires = reminderFires(reminder, now, cap);
    const content = {
      title: reminder.title,
      body: reminder.description || 'Reminder',
      data: { reminderId: reminder.id, series: true },
      sound: toneToSound(reminder.tone),
    };

    const ids: string[] = [];
    for (const at of fires) {
      const id = await Notifications.scheduleNotificationAsync({
        content,
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: at },
      });
      ids.push(id);
    }
    return ids;
  } catch {
    return [];
  }
}

/** Minutes ahead of its time a reminder alerts: its Notify setting. 0 when it has none. */
export function reminderLeadMinutes(reminder: Reminder): number {
  const n = reminder.notifications?.[0];
  if (!n) return 0;
  const per = n.unit === 'days' ? 1440 : n.unit === 'hours' ? 60 : 1;
  const lead = Number(n.value) * per;
  return Number.isFinite(lead) && lead > 0 ? lead : 0;
}

const viewed = new WeakSet<Reminder>();
/**
 * The reminder as its alarm sees it: the same reminder, starting its lead
 * earlier (Eli, 2026-11-18: "presets for the reminders so that our users can
 * get consistent notifications").
 *
 * Until now a reminder's Notify setting was saved and never read: "1 hr
 * before", "At time" and "None" all alerted at the reminder's own time. Every
 * scheduler below goes through this, so the setting holds for a single
 * reminder, a repeating one, a weekday set and a dated series alike. A lead
 * that crosses midnight moves the date, and the weekdays with it. Reminders
 * that repeat within a day keep their own times: a lead means nothing there.
 * A copy is marked so it is never shifted twice.
 */
export function alarmView(reminder: Reminder): Reminder {
  if (viewed.has(reminder)) return reminder;
  const lead = reminderLeadMinutes(reminder);
  const within = recurrenceIntervalMinutes(reminder);
  if (!lead || (within !== null && within < 1440)) return reminder;
  const start = parseLocalDate(reminder.date);
  const clock = parseClock(reminder.startTime, { hour: 9, minute: 0 });
  if (Number.isNaN(start.getTime()) || !clock) return reminder;
  const at = new Date(start.getFullYear(), start.getMonth(), start.getDate(), clock.hour, clock.minute - lead, 0, 0);
  const days = Math.round((new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() - start.getTime()) / 86_400_000);
  const pad = (v: number) => String(v).padStart(2, '0');
  const rec = reminder.recurrence;
  const copy: Reminder = {
    ...reminder,
    date: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`,
    startTime: `${pad(at.getHours())}:${pad(at.getMinutes())}`,
    // The alert says when the thing itself is, since it now arrives early.
    description: reminder.description || `${clock.hour % 12 || 12}:${pad(clock.minute)} ${clock.hour < 12 ? 'AM' : 'PM'}`,
    recurrence: rec?.weekdays?.length && days ? { ...rec, weekdays: rec.weekdays.map((d) => (((d + days) % 7) + 7) % 7) } : rec,
  };
  viewed.add(copy);
  return copy;
}

/**
 * Fire a reminder at its scheduled date/time. Reminders store time as "HH:mm"
 * (default 09:00). Returns the notification id, or null if not scheduled.
 */
export async function scheduleReminderNotification(asStored: Reminder, now: Date = new Date()): Promise<string | null> {
  const reminder = alarmView(asStored);
  try {
    ensureHandler();
    const granted = await ensureNotificationPermission();
    if (!granted) return null;

    const mode = alarmMode(reminder, now);
    if (mode === 'off') return null;

    const fireAt = parseLocalDate(reminder.date);
    if (Number.isNaN(fireAt.getTime())) return null; // corrupt date → don't schedule garbage
    const clock = parseClock(reminder.startTime, { hour: 9, minute: 0 });
    if (!clock) return null; // "99:99" / "-5:30" / garbage → skip rather than mis-fire
    const { hour, minute } = clock;
    fireAt.setHours(hour, minute, 0, 0);

    const content = {
      title: reminder.title,
      body: reminder.description || 'Reminder',
      data: { reminderId: reminder.id },
      sound: toneToSound(reminder.tone),
    };

    // What a repeating trigger cannot say fans out into dated notifications,
    // topped up by rearmIntervalSeries. Returns the first id so callers that
    // store a single notificationId keep working; the sweep here is what stops
    // an edit stacking a second window on the first, which those callers cannot
    // do with the one id they hold.
    if (mode === 'window') {
      await cancelRemindersFor(reminder.id);
      const ids = await scheduleIntervalSeries(reminder, now);
      return ids[0] ?? null;
    }

    const rec = reminder.recurrence?.type;

    // "Every weekday at 7" is one reminder with five repeating triggers, one
    // per named day. Same contract as the series: first id returned, the rest
    // found by cancelRemindersFor() through data.reminderId.
    if (rec === 'weekly' && (reminder.recurrence?.weekdays?.length ?? 0) > 1) {
      const ids = await scheduleWeekdaySet(reminder);
      return ids[0] ?? null;
    }

    // Repeating reminders use a calendar trigger so they fire every cycle, not
    // once. Only daily/weekly/monthly/yearly with nothing bounding them get here.
    const calendarTrigger =
      rec === 'daily'
        ? { hour, minute }
        : rec === 'weekly'
          ? { weekday: fireAt.getDay() + 1, hour, minute } // expo/iOS weekday is 1 (Sun) – 7 (Sat)
          : rec === 'monthly'
            ? { day: fireAt.getDate(), hour, minute }
            : rec === 'yearly'
              ? { month: fireAt.getMonth() + 1, day: fireAt.getDate(), hour, minute }
              : null;
    if (calendarTrigger) {
      return await Notifications.scheduleNotificationAsync({
        content,
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.CALENDAR,
          repeats: true,
          ...calendarTrigger,
        },
      });
    }

    // Don't schedule one-shot reminders in the past.
    if (fireAt.getTime() <= Date.now()) return null;

    return await Notifications.scheduleNotificationAsync({
      content,
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: fireAt,
      },
    });
  } catch {
    return null;
  }
}

/**
 * One repeating calendar trigger per weekday in `recurrence.weekdays`. Every
 * fire is tagged with the reminder id so a delete or an edit sweeps all of them.
 * Returns the ids created, in weekday order.
 */
export async function scheduleWeekdaySet(asStored: Reminder): Promise<string[]> {
  const reminder = alarmView(asStored);
  try {
    ensureHandler();
    const granted = await ensureNotificationPermission();
    if (!granted) return [];

    const days = [...new Set(reminder.recurrence?.weekdays ?? [])]
      .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      .sort((a, b) => a - b);
    if (days.length === 0) return [];
    const clock = parseClock(reminder.startTime, { hour: 9, minute: 0 });
    if (!clock) return [];

    const content = {
      title: reminder.title,
      body: reminder.description || 'Reminder',
      data: { reminderId: reminder.id, weekdaySet: true },
      sound: toneToSound(reminder.tone),
    };
    const ids: string[] = [];
    for (const day of days) {
      const id = await Notifications.scheduleNotificationAsync({
        content,
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.CALENDAR,
          repeats: true,
          weekday: day + 1, // expo/iOS weekday is 1 (Sun) – 7 (Sat)
          hour: clock.hour,
          minute: clock.minute,
        },
      });
      ids.push(id);
    }
    return ids;
  } catch {
    return [];
  }
}

/**
 * Cancel every notification belonging to a reminder, however many there are.
 *
 * A fanned-out series has up to INTERVAL_SERIES_BUDGET ids and the reminder
 * record only ever stored one, so cancelling by stored id would leave the rest
 * firing after the user deleted it. Scanning the scheduled set by
 * `data.reminderId` also sweeps up orphans left by an earlier crash.
 */
export async function cancelRemindersFor(reminderId: string): Promise<number> {
  try {
    const pending = await Notifications.getAllScheduledNotificationsAsync();
    let cancelled = 0;
    for (const n of pending) {
      const data = (n?.content?.data ?? {}) as { reminderId?: unknown };
      if (data.reminderId !== reminderId) continue;
      await Notifications.cancelScheduledNotificationAsync(n.identifier);
      cancelled++;
    }
    return cancelled;
  } catch {
    return 0;
  }
}

/**
 * Bring pending alarms in line with the reminders, on hydration and on every
 * foreground. Tops up dated windows, sharing the 64 slots soonest first across
 * all of them. Clears alarms for what is done or past its end, and turns a
 * window whose start has arrived into its repeating trigger.
 *
 * Already-scheduled fires are left alone while a window is well stocked.
 * Returns the number of NEW notifications scheduled.
 */
export async function rearmIntervalSeries(
  reminders: Reminder[],
  now: Date = new Date(),
): Promise<number> {
  let added = 0;
  try {
    const pending = await Notifications.getAllScheduledNotificationsAsync();
    const dated = new Map<string, number>();
    const other = new Map<string, number>();
    let unowned = 0;
    for (const n of pending) {
      const data = (n?.content?.data ?? {}) as { reminderId?: unknown; series?: unknown };
      if (typeof data.reminderId !== 'string') {
        unowned++;
        continue;
      }
      const into = data.series === true ? dated : other;
      into.set(data.reminderId, (into.get(data.reminderId) ?? 0) + 1);
    }

    const modes = new Map(reminders.map((r) => [r.id, alarmMode(r, now)]));
    const plans: { id: string; at: number }[] = [];
    let fixed = unowned;
    for (const reminder of reminders) {
      if (modes.get(reminder.id) === 'window') {
        for (const at of reminderFires(reminder, now, fireCap(reminder))) plans.push({ id: reminder.id, at: at.getTime() });
      } else {
        fixed += (other.get(reminder.id) ?? 0) + (dated.get(reminder.id) ?? 0);
      }
    }
    plans.sort((a, b) => a.at - b.at);
    const share = new Map<string, number>();
    for (const plan of plans.slice(0, Math.max(0, TOTAL_PENDING_BUDGET - fixed))) {
      share.set(plan.id, (share.get(plan.id) ?? 0) + 1);
    }
    const liveDated = [...dated.values()].reduce((sum, n) => sum + n, 0);
    const overBudget = fixed + liveDated > TOTAL_PENDING_BUDGET;

    for (const reminder of reminders) {
      const mode = modes.get(reminder.id);
      const live = dated.get(reminder.id) ?? 0;
      const trigger = other.get(reminder.id) ?? 0;
      if (mode === 'off') {
        if (live + trigger > 0) await cancelRemindersFor(reminder.id);
      } else if (mode === 'repeat') {
        if (live > 0) {
          await cancelRemindersFor(reminder.id);
          if (await scheduleReminderNotification(reminder, now)) added++;
        }
      } else if (mode === 'window') {
        const want = share.get(reminder.id) ?? 0;
        const stale = trigger > 0 || (live > want && (overBudget || want === 0));
        const low = want > 0 && live <= want / 4;
        if (!stale && !low) continue;
        await cancelRemindersFor(reminder.id);
        if (want > 0) added += (await scheduleIntervalSeries(reminder, now, want)).length;
      }
    }
  } catch {
    // A re-arm that fails is not worth breaking a foreground transition over.
  }
  return added;
}

// --- remote push (the relay telling this phone about its assistants) ---------

/**
 * This phone's Expo push token, or null when there is none to have: a
 * simulator, a phone without permission, or a build with no EAS project id.
 * Never throws. The relay learns the token only with a device proof.
 */
export async function expoPushToken(): Promise<string | null> {
  try {
    if (Device.isDevice === false) return null;
    if (!(await ensureNotificationPermission())) return null;
    const config = Constants as { expoConfig?: { extra?: { eas?: { projectId?: string } } } | null; easConfig?: { projectId?: string } | null };
    const projectId = config.expoConfig?.extra?.eas?.projectId ?? config.easConfig?.projectId;
    if (!projectId) return null;
    const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
    return typeof data === 'string' && data.startsWith('ExponentPushToken[') ? data : null;
  } catch {
    return null;
  }
}

/** What a push from the relay is about. Pushes only say "look"; the app refreshes and shows the truth. */
export type PushKind = 'connect_request' | 'proposals' | 'refused' | 'device_request' | 'devices_reset' | 'weekly';

export function pushKindOf(response: Notifications.NotificationResponse | null | undefined): { kind: PushKind; id?: string; family?: string } | null {
  const data = response?.notification?.request?.content?.data as Record<string, unknown> | undefined;
  const kind = data?.type;
  if (kind !== 'connect_request' && kind !== 'proposals' && kind !== 'refused' && kind !== 'device_request' && kind !== 'devices_reset' && kind !== 'weekly') return null;
  return {
    kind,
    ...(typeof data?.id === 'string' ? { id: data.id } : {}),
    ...(typeof data?.family === 'string' ? { family: data.family } : {}),
  };
}
