import AsyncStorage from '@react-native-async-storage/async-storage';

import type { SignalNotification } from '@/lib/types';

/**
 * How far ahead a reminder alerts, and the one the person uses (Eli,
 * 2026-11-18: "presets for the reminders so that our users can get
 * consistent notifications"). Whatever they pick last on the Add sheet is
 * what the next reminder starts with, and what a reminder made any other way
 * (by voice, by the Add agent) gets.
 *
 * There is no "none": a reminder that never alerts is not a reminder.
 */
export const REMINDER_PRESETS: { key: string; label: string; value: SignalNotification }[] = [
  { key: 'at', label: 'At time', value: { value: 0, unit: 'minutes' } },
  { key: '5m', label: '5 min before', value: { value: 5, unit: 'minutes' } },
  { key: '10m', label: '10 min before', value: { value: 10, unit: 'minutes' } },
  { key: '30m', label: '30 min before', value: { value: 30, unit: 'minutes' } },
  { key: '1h', label: '1 hr before', value: { value: 1, unit: 'hours' } },
  { key: '1d', label: '1 day before', value: { value: 1, unit: 'days' } },
];

const KEY = 'skeypr_reminder_notify_default';
let current = 'at';

export function presetKeyOf(n?: SignalNotification): string {
  if (!n) return 'at';
  return REMINDER_PRESETS.find((o) => o.value.value === n.value && o.value.unit === n.unit)?.key ?? 'at';
}

export function presetValue(key: string): SignalNotification {
  return (REMINDER_PRESETS.find((o) => o.key === key) ?? REMINDER_PRESETS[0]!).value;
}

/** The person's usual preset. Read from memory: call loadReminderNotifyDefault once at start. */
export function reminderNotifyDefault(): string {
  return current;
}

export async function loadReminderNotifyDefault(): Promise<string> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (raw && REMINDER_PRESETS.some((o) => o.key === raw)) current = raw;
  } catch {
    // keeps 'at'
  }
  return current;
}

export function setReminderNotifyDefault(key: string): void {
  if (!REMINDER_PRESETS.some((o) => o.key === key)) return;
  current = key;
  void AsyncStorage.setItem(KEY, key).catch(() => {});
}
