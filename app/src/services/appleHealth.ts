import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { dayKey } from '@/lib/calendarUtils';
import { translate, type TransKey } from '@/lib/translations';
import type { CalendarEvent } from '@/lib/types';
import { APPLE_HEALTH_PREFIX } from '@/services/sync/specs';

/**
 * Sleep and workouts from the Apple Health app, read only, shown on the
 * calendar (Eli, 2026-11-02: follow Apple's rules exactly, the data stays on
 * the phone, AI agents never see it).
 *
 * Apple Health stays the store. Every read comes live from HealthKit and lives
 * in React state: never the event store, never AsyncStorage (it rides iCloud
 * backups, see guideline 5.1.3(ii)), never Firestore, the relay, an AI context,
 * a notification or a widget. Titles come from a closed list of translated
 * words, so nothing a source app wrote can reach the screen or the translator.
 * On the calendar, only times and the kind of workout are read. Heart rate, HRV,
 * steps and active energy are read only inside the open Vault, if turned on.
 *
 * HealthKit never says whether reading was denied: a denial looks like an empty
 * store. So empty is a normal result and nothing here depends on this working.
 * docs/wearables.md holds Apple's rules against this design.
 */
const PAST_DAYS = 30;
const DAY_MS = 86_400_000;
/** Samples further apart than this are two sleeps. */
const SESSION_GAP_MS = 90 * 60_000;
/** Shorter than this is a nap. */
const NAP_MS = 3 * 3_600_000;
const SLEEP_COLOR = '#7A8FD6';
const WORKOUT_COLOR = '#E0A458';
const ON_KEY = 'skeypr_health_on';
const SLEEP_TYPE = 'HKCategoryTypeIdentifierSleepAnalysis';
const WORKOUT_TYPE = 'HKWorkoutTypeIdentifier';
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

/** HKCategoryValueSleepAnalysis: in bed 0, asleep 1, awake 2, core 3, deep 4, REM 5. */
const IN_BED = 0;
const ASLEEP = new Set([1, 3, 4, 5]);

/** HKWorkoutActivityType to a word. Anything else is plainly a Workout. */
const WORKOUTS: Record<number, TransKey> = {
  6: 'whoop.basketball',
  8: 'whoop.boxing',
  13: 'whoop.cycling',
  20: 'whoop.weightlifting',
  24: 'whoop.hiking',
  37: 'whoop.running',
  41: 'whoop.soccer',
  46: 'whoop.swimming',
  48: 'whoop.tennis',
  50: 'whoop.weightlifting',
  52: 'whoop.walking',
  57: 'whoop.yoga',
  66: 'whoop.pilates',
};

export type Translator = (key: TransKey) => string;

/** One sleep or workout, in memory only. No source, no scores, no free text. */
export interface HealthSession {
  id: string;
  kind: 'sleep' | 'nap' | 'workout';
  title: TransKey;
  start: number;
  end: number;
}

export interface SleepSample {
  uuid: string;
  value: number;
  startDate: Date;
  endDate: Date;
  sourceRevision?: { source?: { bundleIdentifier?: string } };
}

export interface WorkoutSample {
  uuid: string;
  workoutActivityType: number;
  startDate: Date;
  endDate: Date;
}

type Kit = typeof import('@kingstinct/react-native-healthkit');
// Loaded on first use: the module exists on iOS only, and nothing may touch it until the person turns this on.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const kit = (): Kit => require('@kingstinct/react-native-healthkit') as Kit;

/** False on Android, and on an iPad or a device with no Health store. Called before any other HealthKit call. */
export function healthAvailable(): boolean {
  if (Platform.OS !== 'ios') return false;
  try {
    return kit().isHealthDataAvailable();
  } catch {
    return false;
  }
}

/** Shown by iOS. Read only: nothing is ever written to Apple Health. */
export async function requestRead(): Promise<void> {
  await kit().requestAuthorization({ toRead: [SLEEP_TYPE, WORKOUT_TYPE] });
}

/** Whether the person turned this on. A switch, not health data; still this device only. */
const readFlag = async (key: string) => (await SecureStore.getItemAsync(key, OPTS).catch(() => null)) === '1';
async function saveFlag(key: string, on: boolean): Promise<void> {
  if (on) await SecureStore.setItemAsync(key, '1', OPTS);
  else await SecureStore.deleteItemAsync(key, OPTS).catch(() => undefined);
}

export const isHealthOn = () => readFlag(ON_KEY);
export const saveHealthOn = (on: boolean) => saveFlag(ON_KEY, on);

const span = (s: { start: number; end: number }) => s.end - s.start;
const overlap = (a: { start: number; end: number }, b: { start: number; end: number }) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

/** Two sources often record one night or one run. The longest record stays. */
export function oneOfEach(sessions: HealthSession[]): HealthSession[] {
  const kept: HealthSession[] = [];
  for (const s of [...sessions].sort((a, b) => span(b) - span(a))) {
    const same = (k: HealthSession) => (k.kind === 'workout') === (s.kind === 'workout') && overlap(k, s) >= span(s) / 2;
    if (!kept.some(same)) kept.push(s);
  }
  return kept.sort((a, b) => a.start - b.start);
}

/**
 * A night arrives as many samples, one per stage, from each source. Sources are
 * merged apart so a gap in one is not filled by another. Asleep samples win; a
 * source that only says in bed still counts.
 */
export function sleepSessions(samples: readonly SleepSample[]): HealthSession[] {
  const bySource = new Map<string, SleepSample[]>();
  for (const s of samples) {
    const key = s.sourceRevision?.source?.bundleIdentifier ?? '';
    bySource.set(key, [...(bySource.get(key) ?? []), s]);
  }
  const out: HealthSession[] = [];
  for (const list of bySource.values()) {
    const asleep = list.filter((s) => ASLEEP.has(s.value));
    const used = asleep.length ? asleep : list.filter((s) => s.value === IN_BED);
    let open: { id: string; start: number; end: number } | null = null;
    const close = () => {
      if (!open) return;
      const nap = span(open) < NAP_MS;
      out.push({ ...open, kind: nap ? 'nap' : 'sleep', title: nap ? 'whoop.nap' : 'whoop.sleep' });
    };
    for (const s of [...used].sort((a, b) => a.startDate.getTime() - b.startDate.getTime())) {
      const start = s.startDate.getTime();
      const end = s.endDate.getTime();
      if (!(end > start)) continue;
      if (open && start - open.end <= SESSION_GAP_MS) {
        open.end = Math.max(open.end, end);
      } else {
        close();
        open = { id: s.uuid, start, end };
      }
    }
    close();
  }
  return oneOfEach(out);
}

export function workoutSessions(samples: readonly WorkoutSample[]): HealthSession[] {
  const out: HealthSession[] = [];
  for (const w of samples) {
    const start = w.startDate.getTime();
    const end = w.endDate.getTime();
    if (end > start) out.push({ id: w.uuid, kind: 'workout', title: WORKOUTS[w.workoutActivityType] ?? 'whoop.workout', start, end });
  }
  return oneOfEach(out);
}

/** The last 30 days, live. Empty when access was denied or nothing was recorded. */
export async function readHealth(now: Date): Promise<HealthSession[]> {
  const hk = kit();
  const filter = { date: { startDate: new Date(now.getTime() - PAST_DAYS * DAY_MS), endDate: now } };
  const sleep = await hk.queryCategorySamples(SLEEP_TYPE, { filter, limit: 0, ascending: true });
  const workouts = await hk.queryWorkoutSamples({ filter, limit: 0, ascending: true });
  return [...sleepSessions(sleep as unknown as SleepSample[]), ...workoutSessions(workouts as unknown as WorkoutSample[])].sort((a, b) => a.start - b.start);
}

const atHour = (date: string, hour: number) => {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  return new Date(y!, m! - 1, d!).getTime() + hour * 3_600_000;
};

/**
 * WHOOP connected directly and writing to Apple Health reports one night twice.
 * The direct record is what shows, and this runs on every change, so the Apple
 * Health copy returns by itself if WHOOP is disconnected.
 */
export function withoutDirect(sessions: readonly HealthSession[], events: readonly Pick<CalendarEvent, 'date' | 'startTime' | 'duration' | 'externalId'>[]): HealthSession[] {
  const direct = events.flatMap((e) => {
    const id = e.externalId ?? '';
    if (!id.startsWith('whoop:')) return [];
    const start = atHour(e.date, e.startTime);
    return [{ workout: id.startsWith('whoop:workout|'), start, end: start + e.duration * 3_600_000 }];
  });
  if (direct.length === 0) return [...sessions];
  return sessions.filter((s) => {
    const covered = direct.filter((d) => d.workout === (s.kind === 'workout')).reduce((sum, d) => sum + overlap(s, d), 0);
    return covered < span(s) / 2;
  });
}

const quarter = (hours: number) => Math.max(0.25, Math.round(hours * 4) / 4);
const hourOf = (d: Date) => d.getHours() + d.getMinutes() / 60;

/** For display only: the calendar's shape, built in memory. A block past midnight is two. */
export function healthEvents(sessions: readonly HealthSession[], t: Translator = (key) => translate('en', key)): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  for (const s of sessions) {
    const hours = span(s) / 3_600_000;
    if (!(hours > 0 && hours <= 24)) continue;
    const from = new Date(s.start);
    const to = new Date(s.end);
    const externalId = `${APPLE_HEALTH_PREFIX}${s.kind}|${s.id}`;
    const base = { title: t(s.title), color: s.kind === 'workout' ? WORKOUT_COLOR : SLEEP_COLOR, source: 'import' as const };
    if (dayKey(from) === dayKey(to)) {
      out.push({ ...base, id: externalId, externalId, date: dayKey(from), startTime: hourOf(from), duration: quarter(hours) });
      continue;
    }
    out.push({ ...base, id: externalId, externalId, date: dayKey(from), startTime: hourOf(from), duration: quarter(24 - hourOf(from)) });
    if (hourOf(to) > 0) out.push({ ...base, id: `${externalId}|next`, externalId: `${externalId}|next`, date: dayKey(to), startTime: 0, duration: quarter(hourOf(to)) });
  }
  return out;
}
