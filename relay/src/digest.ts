/**
 * Digest engine (stub).
 *
 * The iOS app periodically pushes a compact app-state snapshot to the relay
 * (KV key `snapshot:{account}`). The scheduled() cron handler composes a
 * morning or evening digest from each snapshot and delivers it via the Expo
 * push API. Delivery sits behind a DRY_RUN flag so the scaffold never sends
 * real pushes.
 */
import type { KVStore } from './kv';

export type DigestKind = 'morning' | 'evening';

export interface SnapshotEvent {
  title: string;
  /** unix ms */
  startsAt: number;
}

export interface SnapshotReminder {
  title: string;
  /** unix ms, optional */
  dueAt?: number;
}

export interface SnapshotFollowUp {
  name: string;
  /** unix ms, optional */
  dueAt?: number;
}

export interface AppSnapshot {
  account: string;
  expoPushToken?: string;
  /** unix ms when the app captured this snapshot */
  capturedAt: number;
  events: SnapshotEvent[];
  reminders: SnapshotReminder[];
  followUps: SnapshotFollowUp[];
}

export interface DigestPayload {
  kind: DigestKind;
  title: string;
  body: string;
  data: {
    type: 'skeypr-digest';
    kind: DigestKind;
    eventCount: number;
    reminderCount: number;
    followUpCount: number;
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

function utcDayStart(nowMs: number): number {
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function withinToday(ts: number | undefined, nowMs: number): boolean {
  if (ts === undefined) return false;
  const start = utcDayStart(nowMs);
  return ts >= start && ts < start + DAY_MS;
}

function withinTomorrow(ts: number | undefined, nowMs: number): boolean {
  if (ts === undefined) return false;
  const start = utcDayStart(nowMs) + DAY_MS;
  return ts >= start && ts < start + DAY_MS;
}

function listPreview(titles: string[], max = 3): string {
  const shown = titles.slice(0, max).join(', ');
  const extra = titles.length - max;
  return extra > 0 ? `${shown} +${extra} more` : shown;
}

/** Which digest a cron tick at a given UTC hour should produce. */
export function digestKindForHour(hourUtc: number): DigestKind {
  return hourUtc < 12 ? 'morning' : 'evening';
}

/**
 * Pure digest composition. Morning: today's agenda. Evening: what's still
 * open today + a peek at tomorrow.
 */
export function composeDigest(
  snapshot: AppSnapshot,
  kind: DigestKind,
  nowMs: number,
): DigestPayload {
  if (kind === 'morning') {
    const events = snapshot.events.filter((e) => withinToday(e.startsAt, nowMs));
    const reminders = snapshot.reminders.filter((r) => withinToday(r.dueAt, nowMs));
    const followUps = snapshot.followUps.filter((f) => withinToday(f.dueAt, nowMs));

    const parts: string[] = [];
    if (events.length > 0) {
      parts.push(`${events.length} event${events.length === 1 ? '' : 's'}: ${listPreview(events.map((e) => e.title))}`);
    }
    if (reminders.length > 0) {
      parts.push(`${reminders.length} reminder${reminders.length === 1 ? '' : 's'} due`);
    }
    if (followUps.length > 0) {
      parts.push(`${followUps.length} follow-up${followUps.length === 1 ? '' : 's'}: ${listPreview(followUps.map((f) => f.name))}`);
    }
    return {
      kind,
      title: 'Good morning — today at a glance',
      body: parts.length > 0 ? parts.join(' · ') : 'Clear day. Nothing scheduled.',
      data: {
        type: 'skeypr-digest',
        kind,
        eventCount: events.length,
        reminderCount: reminders.length,
        followUpCount: followUps.length,
      },
    };
  }

  // evening
  const remainingEvents = snapshot.events.filter(
    (e) => withinToday(e.startsAt, nowMs) && e.startsAt > nowMs,
  );
  const openReminders = snapshot.reminders.filter((r) => withinToday(r.dueAt, nowMs));
  const tomorrowEvents = snapshot.events.filter((e) => withinTomorrow(e.startsAt, nowMs));

  const parts: string[] = [];
  if (remainingEvents.length > 0) {
    parts.push(`${remainingEvents.length} event${remainingEvents.length === 1 ? '' : 's'} left today`);
  }
  if (openReminders.length > 0) {
    parts.push(`${openReminders.length} reminder${openReminders.length === 1 ? '' : 's'} still due`);
  }
  if (tomorrowEvents.length > 0) {
    parts.push(`Tomorrow: ${listPreview(tomorrowEvents.map((e) => e.title))}`);
  }
  return {
    kind,
    title: 'Evening wrap-up',
    body: parts.length > 0 ? parts.join(' · ') : 'All clear. Tomorrow is open.',
    data: {
      type: 'skeypr-digest',
      kind,
      eventCount: remainingEvents.length + tomorrowEvents.length,
      reminderCount: openReminders.length,
      followUpCount: 0,
    },
  };
}

// --- Expo push delivery -------------------------------------------------------

export const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

export interface ExpoPushMessage {
  to: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  sound: 'default' | null;
}

export function toExpoPushMessage(digest: DigestPayload, expoPushToken: string): ExpoPushMessage {
  return {
    to: expoPushToken,
    title: digest.title,
    body: digest.body,
    data: digest.data,
    sound: 'default',
  };
}

export interface SendResult {
  sent: number;
  dryRun: boolean;
}

/**
 * Deliver digests via the Expo push API. When dryRun is set the fetch is
 * skipped entirely (messages are only logged), which is v0 default behavior.
 */
export async function sendExpoPush(
  messages: ExpoPushMessage[],
  opts: { dryRun: boolean; fetchImpl?: typeof fetch },
): Promise<SendResult> {
  if (messages.length === 0) return { sent: 0, dryRun: opts.dryRun };
  if (opts.dryRun) {
    // Log only the count — the payloads carry Expo push tokens and contact
    // names/event titles, none of which may land in Worker logs.
    console.log(`[digest] DRY_RUN — would send ${messages.length} push(es)`);
    return { sent: 0, dryRun: true };
  }
  const doFetch = opts.fetchImpl ?? fetch;
  const res = await doFetch(EXPO_PUSH_URL, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'accept-encoding': 'gzip, deflate',
      'content-type': 'application/json',
    },
    body: JSON.stringify(messages),
  });
  if (!res.ok) {
    throw new Error(`Expo push failed: ${res.status} ${await res.text()}`);
  }
  return { sent: messages.length, dryRun: false };
}

// --- scheduled() entry ----------------------------------------------------------

export const SNAPSHOT_PREFIX = 'snapshot:';

/**
 * Compose + deliver digests for every stored snapshot. Called by the Worker's
 * scheduled() handler on the cron triggers.
 */
export async function runDigests(
  kv: KVStore,
  kind: DigestKind,
  nowMs: number,
  opts: { dryRun: boolean; fetchImpl?: typeof fetch },
): Promise<SendResult> {
  const { keys } = await kv.list({ prefix: SNAPSHOT_PREFIX });
  const messages: ExpoPushMessage[] = [];
  for (const { name } of keys) {
    const raw = await kv.get(name);
    if (!raw) continue;
    let snapshot: AppSnapshot;
    try {
      snapshot = JSON.parse(raw) as AppSnapshot;
    } catch {
      continue;
    }
    if (!snapshot.expoPushToken) continue;
    const digest = composeDigest(snapshot, kind, nowMs);
    messages.push(toExpoPushMessage(digest, snapshot.expoPushToken));
  }
  return sendExpoPush(messages, opts);
}
