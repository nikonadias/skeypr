import type { RecurrenceType } from './captureText';

/**
 * The wire schema for cloud capture, and the normalizer that turns a model's
 * reply into the app's own types.
 *
 * This file is the contract boundary. Everything past normalizeCloudItems() is
 * app-shaped and trusted; everything before it is untrusted output from a model
 * that may be a fallback route on a weaker provider than we asked for.
 */

/** Bumped when the shape changes, so a stale prompt is visible in logs. */
export const SCHEMA_VERSION = 2;

/**
 * The instruction set the relay forwards to the model. Kept beside the schema
 * so the two cannot drift apart, and in this pure module so the audit script
 * can send the exact production prompt from node.
 */
export function buildSystemPrompt(now: Date, timezone: string): string {
  return [
    `You convert a user's raw entry into items for the Skeypr app: calendar items and contacts.`,
    `Current datetime: ${now.toISOString()}. Local timezone: ${timezone}.`,
    `Today is ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][now.getDay()]}.`,
    ``,
    `Rules:`,
    `- kind "event": takes a block of time. "reminder": a ping or alarm at a moment.`,
    `  "task": a to-do with no fixed time. "contact": one person to save.`,
    `  "note": journal only.`,
    `- Use "note" ONLY when nothing is actionable. Never file something the user`,
    `  clearly wants done as a note — that was the app's worst habit.`,
    `- An instruction at the start or the end of the entry says what to do with`,
    `  the REST of the entry. It is never an item itself and never part of a title.`,
    `- A list of people (one per line, or comma separated) plus "add these to my`,
    `  contacts", "save them", "put them in my X list" -> ONE "contact" item PER`,
    `  person. "title" is the person's full name, exactly as written. Fill`,
    `  company, role, email and phone only when the entry gives them. When the`,
    `  instruction names a list, put its name in "list" on every contact.`,
    `- A list of people plus "remind me to call each of them tomorrow" -> ONE`,
    `  reminder PER person, each titled with the action and that person's name.`,
    `- A bare list of people with no instruction -> one "contact" per person.`,
    `- NEVER answer a list plus an instruction with a single note or one item`,
    `  whose title is the whole list.`,
    `- [email1], [phone2] and the like stand for details kept on the device.`,
    `  Copy such a token unchanged into the contact's email or phone.`,
    `- Several weekdays named ("monday wednesday friday") -> one item with`,
    `  recurrence.weekdays, NOT one item for the first day.`,
    `- Interval repeats ("every 5 minutes") -> recurrence {every:5, unit:"minutes"}.`,
    `- "for the next hour" -> recurrence.until = now plus one hour.`,
    `- "for the rest of the day" -> recurrence.until = today at 23:59 local.`,
    `- "until 5pm" -> recurrence.until = today at 17:00 local.`,
    `- An interval repeat MUST carry an "until". If the user gave no bound, use`,
    `  end of today.`,
    `- "alarm" / "wake me" -> tone "alarm". Otherwise "default".`,
    `- Strip time and recurrence words out of "title". The title is the thing`,
    `  itself: "cs class", not "cs class monday wednesday friday 10am". When`,
    `  nothing is left, use "Alarm" for alarms and "Reminder" otherwise.`,
    `- Dates are yyyy-mm-dd, times are 24h HH:mm, both LOCAL.`,
    `- Resolve relative dates yourself. Never emit "tomorrow".`,
    `Return ONLY JSON matching the schema. Schema version ${SCHEMA_VERSION}.`,
  ].join('\n');
}

/** JSON Schema sent to the relay. Enforced upstream via response_format strict. */
export const CAPTURE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['event', 'reminder', 'task', 'contact', 'note'] },
          title: { type: 'string', description: 'the item, or for a contact the full name' },
          date: { type: 'string', description: 'yyyy-mm-dd, local' },
          time: { type: 'string', description: 'HH:mm 24h, local' },
          durationHours: { type: 'number' },
          recurrence: {
            type: 'object',
            properties: {
              every: { type: 'number' },
              unit: {
                type: 'string',
                enum: ['minutes', 'hours', 'days', 'weeks', 'months', 'years'],
              },
              weekdays: {
                type: 'array',
                items: {
                  type: 'string',
                  enum: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
                },
              },
              until: { type: 'string', description: 'ISO datetime, local' },
            },
            required: ['every', 'unit'],
            additionalProperties: false,
          },
          tone: { type: 'string', enum: ['alarm', 'default'] },
          company: { type: 'string', description: 'contact only' },
          role: { type: 'string', description: 'contact only: job title' },
          email: { type: 'string', description: 'contact only' },
          phone: { type: 'string', description: 'contact only' },
          list: { type: 'string', description: 'contact only: the contact list the user named' },
        },
        required: ['kind', 'title'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
} as const;

export interface RawCloudItem {
  kind?: unknown;
  title?: unknown;
  date?: unknown;
  time?: unknown;
  durationHours?: unknown;
  recurrence?: {
    every?: unknown;
    unit?: unknown;
    weekdays?: unknown;
    until?: unknown;
  };
  tone?: unknown;
  company?: unknown;
  role?: unknown;
  email?: unknown;
  phone?: unknown;
  list?: unknown;
}

/** What the app consumes. Mirrors ./classify's Detected, plus task. */
export type CloudDetected =
  | {
      type: 'event';
      title: string;
      date: string;
      startTime: number;
      duration: number;
      weekdays?: number[];
    }
  | {
      type: 'reminder';
      title: string;
      date: string;
      time: string;
      recurrence?: RecurrenceType;
      customInterval?: number;
      customUnit?: 'minutes' | 'hours' | 'days' | 'weeks' | 'months';
      until?: string;
      weekdays?: number[];
      tone?: 'alarm';
    }
  | { type: 'task'; title: string; date?: string }
  | { type: 'ramble'; content: string }
  | { type: 'contact'; name: string; company?: string; title?: string; phone?: string; email?: string; list?: string };

const DAY_INDEX: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK = /^([01]?\d|2[0-3]):([0-5]\d)$/;

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function isoDate(v: unknown): string | undefined {
  const s = str(v)?.slice(0, 10);
  return s && ISO_DATE.test(s) ? s : undefined;
}

function clock(v: unknown): string | undefined {
  const s = str(v);
  if (!s) return undefined;
  const m = CLOCK.exec(s);
  return m ? `${m[1]!.padStart(2, '0')}:${m[2]}` : undefined;
}

function hourFromClock(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) + (m ?? 0) / 60;
}

function toISODate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Map an {every, unit} pair onto the app's recurrence vocabulary. */
export function toRecurrence(every: number, unit: string): {
  recurrence: RecurrenceType;
  customInterval?: number;
  customUnit?: 'minutes' | 'hours' | 'days' | 'weeks' | 'months';
} {
  const n = Math.max(1, Math.round(every));
  // Named cadences the scheduler can express as a repeating calendar trigger
  // are preferred — they survive without a re-arm.
  if (n === 1 && unit === 'days') return { recurrence: 'daily' };
  if (n === 1 && unit === 'weeks') return { recurrence: 'weekly' };
  if (n === 2 && unit === 'weeks') return { recurrence: 'bi-weekly' };
  if (n === 1 && unit === 'months') return { recurrence: 'monthly' };
  if (n === 3 && unit === 'months') return { recurrence: 'quarterly' };
  if (n === 1 && unit === 'years') return { recurrence: 'yearly' };
  if (unit === 'years') return { recurrence: 'yearly' };
  const customUnit =
    unit === 'minutes' || unit === 'hours' || unit === 'days' || unit === 'weeks' || unit === 'months'
      ? unit
      : undefined;
  if (!customUnit) return { recurrence: 'once' };
  return { recurrence: 'custom', customInterval: n, customUnit };
}

/**
 * Turn untrusted model output into app types.
 *
 * Every field is validated rather than cast. A model that returns "tomorrow"
 * for a date, or 25:00 for a time, must degrade to a sensible default — not
 * put an Invalid Date into the calendar, which is exactly the class of bug the
 * old parser shipped.
 */
export function normalizeCloudItems(raw: RawCloudItem[], now: Date = new Date()): CloudDetected[] {
  const today = toISODate(now);
  const out: CloudDetected[] = [];

  for (const item of raw ?? []) {
    const title = str(item?.title);
    const kind = str(item?.kind);
    if (!kind) continue;

    if (kind === 'note') {
      if (title) out.push({ type: 'ramble', content: title });
      continue;
    }
    if (!title) continue;

    if (kind === 'contact') {
      // A placeholder the model was told to copy through but that the device
      // could not match back to a real value is dropped, never saved as text.
      const real = (v: unknown) => {
        const s = str(v);
        return s && !/^\[(?:email|phone)\d*\]$/.test(s) ? s : undefined;
      };
      const company = str(item.company);
      const role = str(item.role);
      const email = real(item.email);
      const phone = real(item.phone);
      const list = str(item.list);
      out.push({
        type: 'contact',
        name: title.slice(0, 120),
        ...(company ? { company } : {}),
        ...(role ? { title: role } : {}),
        ...(phone ? { phone } : {}),
        ...(email ? { email } : {}),
        ...(list ? { list } : {}),
      });
      continue;
    }

    if (kind === 'task') {
      out.push({ type: 'task', title, ...(isoDate(item.date) ? { date: isoDate(item.date)! } : {}) });
      continue;
    }

    const date = isoDate(item.date) ?? today;
    const weekdayList = Array.isArray(item.recurrence?.weekdays)
      ? (item.recurrence!.weekdays as unknown[])
          .map((d) => DAY_INDEX[String(d).slice(0, 3).toLowerCase()])
          .filter((n): n is number => typeof n === 'number')
      : undefined;
    const weekdays = weekdayList && weekdayList.length ? [...new Set(weekdayList)].sort() : undefined;

    if (kind === 'event') {
      const hhmm = clock(item.time);
      const rawDuration = Number(item.durationHours);
      out.push({
        type: 'event',
        title,
        date,
        startTime: hhmm ? hourFromClock(hhmm) : 9,
        duration: Number.isFinite(rawDuration) && rawDuration > 0 ? Math.min(24, rawDuration) : 1,
        ...(weekdays ? { weekdays } : {}),
      });
      continue;
    }

    if (kind === 'reminder') {
      const every = Number(item.recurrence?.every);
      const unit = str(item.recurrence?.unit);
      const rec =
        Number.isFinite(every) && every > 0 && unit ? toRecurrence(every, unit) : { recurrence: 'once' as RecurrenceType };

      const untilRaw = str(item.recurrence?.until);
      const untilDate = untilRaw ? new Date(untilRaw) : null;
      const until = untilDate && !Number.isNaN(untilDate.getTime()) ? untilDate.toISOString() : undefined;

      out.push({
        type: 'reminder',
        title,
        date,
        time: clock(item.time) ?? '09:00',
        recurrence: rec.recurrence,
        ...(rec.customInterval ? { customInterval: rec.customInterval } : {}),
        ...(rec.customUnit ? { customUnit: rec.customUnit } : {}),
        ...(until ? { until } : {}),
        ...(weekdays ? { weekdays } : {}),
        ...(str(item.tone) === 'alarm' ? { tone: 'alarm' as const } : {}),
      });
    }
  }

  return out;
}
