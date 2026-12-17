import AsyncStorage from '@react-native-async-storage/async-storage';

import { dayKey } from '@/lib/calendarUtils';
import { type TransKey } from '@/lib/translations';
import { distanceKm, getCurrentCoords } from '@/services/location';

/**
 * Keyless weather via the free Open-Meteo forecast API (no API key, ~16-day range).
 *
 * Privacy/permission posture mirrors src/services/location.ts: weather is a
 * separate explicit opt-in (Settings), and even then we only read the location
 * when foreground permission is ALREADY granted (never prompt from the calendar)
 * and resolve to null when there's no opt-in, no permission, no fix, or no
 * network. Coordinates are coarsened to ~1 km before leaving the device.
 * Responses are cached in AsyncStorage with a ~30-minute TTL so the calendar can
 * decorate date headers without hammering the API.
 */

export interface DailyForecast {
  /** Local yyyy-mm-dd for the forecast day. */
  date: string;
  /** WMO weather code. */
  code: number;
  tMax: number;
  tMin: number;
}

export interface HourlyForecast {
  /** Local ISO time from the API, e.g. "2026-07-05T14:00". */
  time: string;
  code: number;
  temp: number;
}

export interface WeatherForecast {
  lat: number;
  lon: number;
  /** ISO timestamp of when this payload was fetched. */
  fetchedAt: string;
  daily: DailyForecast[];
  hourly: HourlyForecast[];
}

const WEATHER_CACHE_KEY = 'skeypr_weather_cache_v1';
const WEATHER_OPT_IN_KEY = 'skeypr_weather_opt_in';
export const WEATHER_CACHE_TTL_MS = 30 * 60 * 1000; // ~30 min
/** Beyond this the cached forecast is for somewhere else — refetch. */
const WEATHER_CACHE_MAX_DRIFT_KM = 25;

/**
 * Calendar weather is OFF unless the user explicitly opted in (Settings) —
 * a location grant made for commute tracking or auto-fill must not silently
 * enable network egress to Open-Meteo.
 */
export async function getWeatherOptIn(): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(WEATHER_OPT_IN_KEY);
    return raw ? (JSON.parse(raw) as boolean) : false;
  } catch {
    return false;
  }
}

export async function setWeatherOptIn(enabled: boolean): Promise<void> {
  try {
    await AsyncStorage.setItem(WEATHER_OPT_IN_KEY, JSON.stringify(enabled));
    // Turning weather off also forgets the cached forecast (it embeds coords).
    if (!enabled) await AsyncStorage.removeItem(WEATHER_CACHE_KEY);
  } catch {
    // best-effort
  }
  for (const fn of listeners) fn();
}

const listeners = new Set<() => void>();

// --- Fahrenheit or Celsius (Eli, 2026-11-22) ---------------------------------------
// Open-Meteo answers in Celsius and the forecast is cached that way; the unit
// is applied where a temperature is drawn.

export type TempUnit = 'c' | 'f';
const TEMP_UNIT_KEY = 'skeypr_temp_unit';

/** Fahrenheit where the phone's region uses it, Celsius everywhere else. */
export function defaultTempUnit(locale: string = deviceLocale()): TempUnit {
  return /[-_](US|BS|BZ|KY|PW|LR|FM|MH)\b/i.test(locale) ? 'f' : 'c';
}

function deviceLocale(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || '';
  } catch {
    return '';
  }
}

let tempUnit: TempUnit = defaultTempUnit();
const unitListeners = new Set<() => void>();
AsyncStorage.getItem(TEMP_UNIT_KEY)
  .then((raw) => {
    if ((raw === 'c' || raw === 'f') && raw !== tempUnit) {
      tempUnit = raw;
      for (const fn of unitListeners) fn();
    }
  })
  .catch(() => {});

export function getTempUnit(): TempUnit {
  return tempUnit;
}

export function subscribeTempUnit(fn: () => void): () => void {
  unitListeners.add(fn);
  return () => {
    unitListeners.delete(fn);
  };
}

export async function setTempUnit(unit: TempUnit): Promise<void> {
  tempUnit = unit;
  for (const fn of unitListeners) fn();
  try {
    await AsyncStorage.setItem(TEMP_UNIT_KEY, unit);
  } catch {
    // best-effort
  }
}

/** A Celsius reading in the chosen unit, as a whole number. */
export function showTemp(celsius: number, unit: TempUnit = tempUnit): number {
  return Math.round(unit === 'f' ? (celsius * 9) / 5 + 32 : celsius);
}

/**
 * Called whenever the weather opt in changes, so a calendar view that is already
 * on screen loads (or drops) the forecast at once instead of on its next mount
 * (Eli, 2026-11-04: the toggle in Privacy never populated the open calendar).
 */
export function onWeatherOptInChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

// --- WMO weather-code → SF Symbol / emoji ---------------------------------------

export interface WeatherGlyph {
  /** SF Symbol name (expo-symbols). */
  symbol: string;
  /** Fallback for platforms without SF Symbols. */
  emoji: string;
  /** English description (kept for logs/back-compat; render `t(descKey)` in UI). */
  description: string;
  /** i18n key for the user-facing condition label. */
  descKey: TransKey;
}

/**
 * Map an Open-Meteo WMO `weather_code` to an SF Symbol + emoji fallback.
 * Codes: https://open-meteo.com/en/docs (WMO interpretation table).
 */
export function weatherGlyph(code: number): WeatherGlyph {
  if (code === 0) return { symbol: 'sun.max', emoji: '☀️', description: 'Clear', descKey: 'weather.desc.clear' };
  if (code === 1) return { symbol: 'sun.min', emoji: '🌤️', description: 'Mostly clear', descKey: 'weather.desc.mostlyClear' };
  if (code === 2) return { symbol: 'cloud.sun', emoji: '⛅', description: 'Partly cloudy', descKey: 'weather.desc.partlyCloudy' };
  if (code === 3) return { symbol: 'cloud', emoji: '☁️', description: 'Overcast', descKey: 'weather.desc.overcast' };
  if (code === 45 || code === 48) return { symbol: 'cloud.fog', emoji: '🌫️', description: 'Fog', descKey: 'weather.desc.fog' };
  if (code >= 51 && code <= 55) return { symbol: 'cloud.drizzle', emoji: '🌦️', description: 'Drizzle', descKey: 'weather.desc.drizzle' };
  if (code === 56 || code === 57) return { symbol: 'cloud.sleet', emoji: '🌧️', description: 'Freezing drizzle', descKey: 'weather.desc.freezingDrizzle' };
  if (code >= 61 && code <= 65) return { symbol: 'cloud.rain', emoji: '🌧️', description: 'Rain', descKey: 'weather.desc.rain' };
  if (code === 66 || code === 67) return { symbol: 'cloud.sleet', emoji: '🌧️', description: 'Freezing rain', descKey: 'weather.desc.freezingRain' };
  if (code >= 71 && code <= 75) return { symbol: 'cloud.snow', emoji: '🌨️', description: 'Snow', descKey: 'weather.desc.snow' };
  if (code === 77) return { symbol: 'snowflake', emoji: '❄️', description: 'Snow grains', descKey: 'weather.desc.snowGrains' };
  if (code >= 80 && code <= 82) return { symbol: 'cloud.heavyrain', emoji: '🌧️', description: 'Rain showers', descKey: 'weather.desc.rainShowers' };
  if (code === 85 || code === 86) return { symbol: 'cloud.snow', emoji: '🌨️', description: 'Snow showers', descKey: 'weather.desc.snowShowers' };
  if (code === 95) return { symbol: 'cloud.bolt', emoji: '⛈️', description: 'Thunderstorm', descKey: 'weather.desc.thunderstorm' };
  if (code === 96 || code === 99) return { symbol: 'cloud.bolt.rain', emoji: '⛈️', description: 'Thunderstorm + hail', descKey: 'weather.desc.thunderstormHail' };
  return { symbol: 'cloud', emoji: '☁️', description: 'Cloudy', descKey: 'weather.desc.cloudy' };
}

/**
 * Coarse condition buckets for the tiny per-hour emblems on the day pyramid.
 * At ~8px an SF Symbol's detail is lost, so the day timeline draws its own
 * vector glyphs and only needs to know the shape to draw — sun, sun-behind-
 * cloud, cloud, rain, snow, storm, fog. `weatherGlyph` stays the source of
 * truth wherever there is room for the real icon.
 */
export type WeatherCategory = 'clear' | 'partly' | 'cloudy' | 'fog' | 'rain' | 'snow' | 'storm';

/** Bucket a WMO `weather_code` into a drawable emblem category. */
export function weatherCategory(code: number): WeatherCategory {
  // 0 clear, 1 mainly clear — both read as "sunny" at emblem size.
  if (code === 0 || code === 1) return 'clear';
  if (code === 2) return 'partly';
  if (code === 3) return 'cloudy';
  if (code === 45 || code === 48) return 'fog';
  if (code >= 71 && code <= 77) return 'snow';
  if (code === 85 || code === 86) return 'snow';
  if (code >= 95) return 'storm';
  if (code >= 51 && code <= 67) return 'rain';
  if (code >= 80 && code <= 82) return 'rain';
  return 'cloudy';
}

// --- Cache freshness (pure, unit-tested) -----------------------------------------

/**
 * A cached forecast is usable when it's younger than the TTL and was fetched
 * near the current coordinates (so a traveler doesn't see stale remote weather).
 */
export function isCacheFresh(
  cache: WeatherForecast | null | undefined,
  coords: { lat: number; lon: number },
  nowMs: number = Date.now(),
): boolean {
  if (!cache) return false;
  const age = nowMs - new Date(cache.fetchedAt).getTime();
  if (!Number.isFinite(age) || age < 0 || age > WEATHER_CACHE_TTL_MS) return false;
  return distanceKm({ lat: cache.lat, lon: cache.lon }, coords) <= WEATHER_CACHE_MAX_DRIFT_KM;
}

// --- Open-Meteo payload parsing (pure, unit-tested) -------------------------------

type OpenMeteoPayload = {
  daily?: {
    time?: string[];
    weather_code?: number[];
    temperature_2m_max?: number[];
    temperature_2m_min?: number[];
  };
  hourly?: {
    time?: string[];
    temperature_2m?: number[];
    weather_code?: number[];
  };
};

/** Normalize an Open-Meteo response into our forecast shape. Null when malformed. */
export function parseOpenMeteo(
  lat: number,
  lon: number,
  payload: OpenMeteoPayload,
  fetchedAt: string,
): WeatherForecast | null {
  const d = payload?.daily;
  if (!d?.time || !d.weather_code || !d.temperature_2m_max || !d.temperature_2m_min) return null;
  const daily: DailyForecast[] = [];
  for (let i = 0; i < d.time.length; i++) {
    const code = d.weather_code[i];
    const tMax = d.temperature_2m_max[i];
    const tMin = d.temperature_2m_min[i];
    if (code == null || tMax == null || tMin == null) continue;
    daily.push({ date: d.time[i], code, tMax, tMin });
  }
  if (daily.length === 0) return null;

  const h = payload.hourly;
  const hourly: HourlyForecast[] = [];
  if (h?.time && h.temperature_2m && h.weather_code) {
    for (let i = 0; i < h.time.length; i++) {
      const temp = h.temperature_2m[i];
      const code = h.weather_code[i];
      if (temp == null || code == null) continue;
      hourly.push({ time: h.time[i], temp, code });
    }
  }
  return { lat, lon, fetchedAt, daily, hourly };
}

/** The forecast entry for a calendar date, or null when out of range (~16 days). */
export function dailyForDate(fc: WeatherForecast | null, date: Date): DailyForecast | null {
  if (!fc) return null;
  const key = dayKey(date);
  return fc.daily.find((d) => d.date === key) ?? null;
}

/** Hourly entries for a calendar date (used by the forecast popover). */
export function hourlyForDate(fc: WeatherForecast | null, date: Date): HourlyForecast[] {
  if (!fc) return [];
  const key = dayKey(date);
  return fc.hourly.filter((h) => h.time.startsWith(key));
}

/**
 * The single hourly forecast for a specific hour of a day — the per-hour
 * temperature the day view shows (defaults to the current hour). Falls back to
 * the nearest available hour on that day, or null when there's no hourly data.
 */
export function hourlyAt(fc: WeatherForecast | null, date: Date, hour: number): HourlyForecast | null {
  const hours = hourlyForDate(fc, date);
  if (hours.length === 0) return null;
  const h = Math.min(23, Math.max(0, Math.round(hour)));
  let best: HourlyForecast | null = null;
  let bestDist = Infinity;
  for (const entry of hours) {
    const eh = parseInt(entry.time.slice(11, 13), 10);
    const dist = Math.abs(eh - h);
    if (dist < bestDist) {
      bestDist = dist;
      best = entry;
    }
  }
  return best;
}

// --- Fetch + cache orchestration ---------------------------------------------------

async function loadCache(): Promise<WeatherForecast | null> {
  try {
    const raw = await AsyncStorage.getItem(WEATHER_CACHE_KEY);
    return raw ? (JSON.parse(raw) as WeatherForecast) : null;
  } catch {
    return null;
  }
}

/** The device timezone for the API request; UTC when the runtime cannot say. */
export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

async function fetchOpenMeteo(lat: number, lon: number): Promise<WeatherForecast | null> {
  // 2 decimals ≈ 1 km — plenty for a regional 16-day forecast (the cache already
  // tolerates 25 km of drift) without sending house-level coordinates off-device.
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}` +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min' +
    // The PHONE's timezone, not the coordinates' (timezone=auto): the calendar
    // keys days and hours by the device clock, and a forecast dated in another
    // zone leaves today without an entry (nothing drawn) whenever the two differ.
    '&hourly=temperature_2m,weather_code&forecast_days=16&timezone=' +
    encodeURIComponent(deviceTimeZone());
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    const json = (await res.json()) as OpenMeteoPayload;
    return parseOpenMeteo(lat, lon, json, new Date().toISOString());
  } catch {
    return null; // offline / timeout — the calendar just shows no chips
  } finally {
    clearTimeout(timer);
  }
}

let inflight: Promise<WeatherForecast | null> | null = null;

/**
 * The current ~16-day forecast for the user's location, or null when the user
 * hasn't opted in to weather, location permission isn't granted, or offline.
 * Cached (~30 min TTL); concurrent callers share one request so many chips
 * mounting at once cost a single fetch.
 */
export function getForecast(): Promise<WeatherForecast | null> {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      if (!(await getWeatherOptIn())) return null; // explicit Settings opt-in
      const coords = await getCurrentCoords(); // null unless permission already granted
      if (!coords) return null;
      const cached = await loadCache();
      if (isCacheFresh(cached, coords)) return cached;
      const fresh = await fetchOpenMeteo(coords.lat, coords.lon);
      if (fresh) {
        try {
          await AsyncStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify(fresh));
        } catch {
          // best-effort cache
        }
        return fresh;
      }
      return cached ?? null; // stale beats nothing when offline
    } catch {
      return null;
    } finally {
      // Let the next call re-evaluate freshness (the TTL gate makes it cheap).
      setTimeout(() => {
        inflight = null;
      }, 0);
    }
  })();
  return inflight;
}
