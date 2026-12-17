/**
 * Per-element "auto-apply" preference for the element tuner.
 *
 * SUGGEST is the default: the tuner's suggestions render as cards with a
 * one-tap Apply. Flipping auto-apply ON for an element lets the sessions
 * screen apply that element's suggestions silently on load. Tiny AsyncStorage
 * wrapper kept separate so elementTuner.ts stays pure.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'skeypr_element_autotune';

export async function getAutoTuneElementIds(): Promise<Set<string>> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const ids = raw ? (JSON.parse(raw) as string[]) : [];
    return new Set(Array.isArray(ids) ? ids : []);
  } catch {
    return new Set();
  }
}

export async function setAutoTuneElement(elementId: string, enabled: boolean): Promise<Set<string>> {
  const ids = await getAutoTuneElementIds();
  if (enabled) ids.add(elementId);
  else ids.delete(elementId);
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify([...ids]));
  } catch {
    // best-effort
  }
  return ids;
}
