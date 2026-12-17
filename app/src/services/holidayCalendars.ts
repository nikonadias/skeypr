import { NativeModules, Platform } from 'react-native';

/**
 * Ready made calendars: the public holiday feeds Google publishes for each
 * country, and the faith calendars, as .ics subscriptions the feeds store
 * already knows how to keep fresh. The region the phone is set to picks the
 * one a new person gets on first launch (Eli, 2026-10-31: "depending on the
 * region that they download from give them their regional calendar"); the
 * Jewish calendar and the rest are presets anyone can add from Connect.
 *
 * Every id below answered 200 on 2026-11-01. Guatemala's did not and is left
 * out until it does.
 */
export interface HolidayPreset {
  key: string;
  label: string;
  googleId: string;
  /** ISO 3166 regions this is the home calendar for. Empty for a faith calendar. */
  regions: string[];
}

export const HOLIDAY_PRESETS: HolidayPreset[] = [
  { key: 'us', label: 'US holidays', googleId: 'en.usa', regions: ['US', 'PR', 'VI', 'GU'] },
  { key: 'mx', label: 'Días festivos de México', googleId: 'es.mexican', regions: ['MX'] },
  { key: 'hn', label: 'Feriados de Honduras', googleId: 'es.hn', regions: ['HN'] },
  { key: 'sv', label: 'Feriados de El Salvador', googleId: 'es.sv', regions: ['SV'] },
  { key: 'do', label: 'Feriados de República Dominicana', googleId: 'es.do', regions: ['DO'] },
  { key: 'co', label: 'Festivos de Colombia', googleId: 'es.co', regions: ['CO'] },
  { key: 'ar', label: 'Feriados de Argentina', googleId: 'es.ar', regions: ['AR'] },
  { key: 'es', label: 'Festivos de España', googleId: 'es.spain', regions: ['ES'] },
  { key: 'br', label: 'Feriados do Brasil', googleId: 'pt.brazilian', regions: ['BR'] },
  { key: 'uk', label: 'UK holidays', googleId: 'en.uk', regions: ['GB'] },
  { key: 'ca', label: 'Canadian holidays', googleId: 'en.canadian', regions: ['CA'] },
];

export const FAITH_PRESETS: HolidayPreset[] = [
  { key: 'jewish', label: 'Jewish calendar', googleId: 'en.jewish', regions: [] },
  { key: 'christian', label: 'Christian calendar', googleId: 'en.christian', regions: [] },
  { key: 'islamic', label: 'Islamic calendar', googleId: 'en.islamic', regions: [] },
];

export function holidayFeedUrl(googleId: string): string {
  return `https://calendar.google.com/calendar/ical/${encodeURIComponent(`${googleId}#holiday@group.v.calendar.google.com`)}/public/basic.ics`;
}

/** The two letter region the phone is set to, read without a native module. */
export function deviceRegion(): string | null {
  const candidates: unknown[] = [];
  if (Platform.OS === 'ios') {
    const settings = (NativeModules as { SettingsManager?: { settings?: { AppleLocale?: unknown; AppleLanguages?: unknown[] } } }).SettingsManager?.settings;
    candidates.push(settings?.AppleLocale, settings?.AppleLanguages?.[0]);
  }
  try {
    candidates.push(Intl.DateTimeFormat().resolvedOptions().locale);
  } catch {
    // no Intl locale on this runtime
  }
  for (const c of candidates) {
    if (typeof c !== 'string') continue;
    const m = /[-_]([A-Za-z]{2})(?:[-_]|$)/.exec(c);
    if (m) return m[1]!.toUpperCase();
  }
  return null;
}

export function regionalPreset(region: string | null = deviceRegion()): HolidayPreset | null {
  if (!region) return null;
  return HOLIDAY_PRESETS.find((p) => p.regions.includes(region)) ?? null;
}

/** Regional first, then the faiths, then every other country. */
export function presetsInOrder(region: string | null = deviceRegion()): HolidayPreset[] {
  const home = regionalPreset(region);
  return [...(home ? [home] : []), ...FAITH_PRESETS, ...HOLIDAY_PRESETS.filter((p) => p !== home)];
}
