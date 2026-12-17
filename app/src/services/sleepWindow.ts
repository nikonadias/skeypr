import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { useEffect, useState } from 'react';

/**
 * The hours the day view gives half the room, so the waking hours get more of
 * the screen (Eli, 2026-10-31). They come from the Sleep category in the
 * person's week. The window held here is an override that exists only when the
 * person accepts a suggestion in Settings; nothing writes it on its own, and
 * clearing it hands the day view back to their Sleep category.
 *
 * `from` is the hour they go to sleep, `to` the hour they are up, both 0 to
 * 23, and the window wraps midnight the way a night does: 23 to 7 covers
 * 23, 0, 1, 2, 3, 4, 5, 6.
 */
export type SleepWindow = { from: number; to: number } | null;

/** Not the old key: a value left by an earlier build must not start steering the day view. */
const KEY = 'skeypr_sleep_window_accepted';
/** Hours measured from health data: this device's Keychain, never a file a backup carries. */
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

export const SLEEP_PRESETS: { from: number; to: number }[] = [
  { from: 22, to: 6 },
  { from: 23, to: 7 },
  { from: 0, to: 8 },
];

let cached: SleepWindow | undefined;
const listeners = new Set<(w: SleepWindow) => void>();

function parse(raw: string | null): SleepWindow {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { from?: unknown; to?: unknown } | null;
    const from = Number(v?.from);
    const to = Number(v?.to);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from > 23 || to < 0 || to > 23 || from === to) return null;
    return { from, to };
  } catch {
    return null;
  }
}

export async function loadSleepWindow(): Promise<SleepWindow> {
  if (cached !== undefined) return cached;
  try {
    cached = parse(await SecureStore.getItemAsync(KEY, OPTS));
    // An earlier build kept this in AsyncStorage. Moved once, and the old copy goes.
    const old = await AsyncStorage.getItem(KEY);
    if (old !== null) {
      if (!cached) {
        cached = parse(old);
        if (cached) await SecureStore.setItemAsync(KEY, JSON.stringify(cached), OPTS);
      }
      await AsyncStorage.removeItem(KEY);
    }
  } catch {
    cached = cached ?? null;
  }
  return cached;
}

export async function setSleepWindow(w: SleepWindow): Promise<void> {
  cached = w;
  for (const fn of listeners) fn(w);
  try {
    if (w) await SecureStore.setItemAsync(KEY, JSON.stringify(w), OPTS);
    else await SecureStore.deleteItemAsync(KEY, OPTS);
  } catch {
    // the in-memory value still drives this session
  }
}

/** Every hour inside the window, wrapping midnight. */
export function sleepHours(w: SleepWindow): Set<number> {
  const out = new Set<number>();
  if (!w) return out;
  for (let h = w.from; h !== w.to; h = (h + 1) % 24) out.add(h);
  return out;
}

/**
 * The day pyramid pairs AM hour g with PM hour 23 - g on one row. A row is
 * drawn at half height only when BOTH of its hours are asleep: shrinking one
 * side alone would bend the shape (Eli: "only shrink the hours that will
 * shrink on both sides"). 23 to 7 shrinks row 0 (11 PM with 12 AM); 22 to 8
 * shrinks rows 0 and 1.
 */
export function halfRowsFor(w: SleepWindow): number[] {
  const asleep = sleepHours(w);
  const rows: number[] = [];
  for (let g = 0; g < 12; g++) if (asleep.has(g) && asleep.has(23 - g)) rows.push(g);
  return rows;
}

/**
 * The sleep window the person already described: the Sleep category in
 * their week (delivered with every account, 10 PM to 6 AM by default) and
 * its first time range. Edit the category and the day view follows (Eli,
 * 2026-11-01: "the sleep hours should come from the users information of
 * their calendar"). No Sleep category, no shrinking.
 */
export function sleepWindowFromElements(elements: readonly { name: string; schedules?: { timeRanges: { startTime: string; endTime: string }[] }[]; timeRanges?: { startTime: string; endTime: string }[] }[]): SleepWindow {
  const sleep = elements.find((e) => /^(sleep|sue[nñ]o|dormir|dormida|descanso)\b/i.test(e.name.trim()));
  if (!sleep) return null;
  const range = sleep.schedules?.[0]?.timeRanges?.[0] ?? sleep.timeRanges?.[0];
  if (!range) return null;
  const from = Number(range.startTime.split(':')[0]);
  const to = Number(range.endTime.split(':')[0]);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from > 23 || to < 0 || to > 23 || from === to) return null;
  return { from, to };
}

const median = (values: number[]): number => {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

/** Five nights is the least that says a habit rather than a week of travel. */
const MIN_NIGHTS = 5;

/**
 * The usual window from measured nights, to the nearest hour. Bedtimes are
 * counted from noon so 11 PM and 1 AM sit two hours apart, not twenty two.
 */
export function typicalSleepWindow(nights: readonly { bed: number; hours: number }[]): SleepWindow {
  if (nights.length < MIN_NIGHTS) return null;
  const bed = median(nights.map((n) => (n.bed < 12 ? n.bed + 24 : n.bed)));
  const hours = median(nights.map((n) => n.hours));
  const from = Math.round(bed) % 24;
  const to = Math.round(bed + hours) % 24;
  return from === to ? null : { from, to };
}

export function sameWindow(a: SleepWindow, b: SleepWindow): boolean {
  return (!a && !b) || (!!a && !!b && a.from === b.from && a.to === b.to);
}

/** "11 PM" for 23, "12 AM" for 0. */
export function hourLabel(h: number): string {
  const twelve = h % 12 === 0 ? 12 : h % 12;
  return `${twelve} ${h < 12 ? 'AM' : 'PM'}`;
}

export function useSleepWindow(): [SleepWindow, (w: SleepWindow) => Promise<void>] {
  const [value, setValue] = useState<SleepWindow>(cached ?? null);
  useEffect(() => {
    let alive = true;
    void loadSleepWindow().then((w) => {
      if (alive) setValue(w);
    });
    const on = (w: SleepWindow) => setValue(w);
    listeners.add(on);
    return () => {
      alive = false;
      listeners.delete(on);
    };
  }, []);
  return [value, setSleepWindow];
}
