import AsyncStorage from '@react-native-async-storage/async-storage';
import { Appearance } from 'react-native';

/**
 * Light mode (Eli, 2026-11-04). Three choices: follow the phone, dark, light.
 * The palette is dynamic (src/theme/skeypr.ts), so switching the interface
 * style is the whole change; this just remembers the choice and applies it.
 */
export type AppearanceChoice = 'system' | 'dark' | 'light';
const KEY = 'skeypr_appearance';

export function applyAppearance(choice: AppearanceChoice): void {
  Appearance.setColorScheme(choice === 'system' ? 'unspecified' : choice);
}

export async function loadAppearance(): Promise<AppearanceChoice> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    return raw === 'dark' || raw === 'light' ? raw : 'system';
  } catch {
    return 'system';
  }
}

export async function setAppearance(choice: AppearanceChoice): Promise<void> {
  applyAppearance(choice);
  try {
    await AsyncStorage.setItem(KEY, choice);
  } catch {
    // the choice still applies for this run
  }
}
