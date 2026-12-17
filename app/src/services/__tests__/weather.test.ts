import {
  dailyForDate,
  hourlyAt,
  hourlyForDate,
  isCacheFresh,
  parseOpenMeteo,
  weatherCategory,
  weatherGlyph,
  WEATHER_CACHE_TTL_MS,
  type WeatherForecast,
} from '../weather';

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: jest.fn(async () => ({ granted: false })),
  getLastKnownPositionAsync: jest.fn(async () => null),
  getCurrentPositionAsync: jest.fn(async () => null),
  Accuracy: { Balanced: 3 },
}));

describe('weatherGlyph (WMO code mapping)', () => {
  it('maps the clear/cloud family', () => {
    expect(weatherGlyph(0)).toEqual(expect.objectContaining({ symbol: 'sun.max', emoji: '☀️' }));
    expect(weatherGlyph(1).symbol).toBe('sun.min');
    expect(weatherGlyph(2).symbol).toBe('cloud.sun');
    expect(weatherGlyph(3).symbol).toBe('cloud');
  });
  it('maps fog, drizzle and rain', () => {
    expect(weatherGlyph(45).symbol).toBe('cloud.fog');
    expect(weatherGlyph(48).symbol).toBe('cloud.fog');
    expect(weatherGlyph(53).symbol).toBe('cloud.drizzle');
    expect(weatherGlyph(61).symbol).toBe('cloud.rain');
    expect(weatherGlyph(65).symbol).toBe('cloud.rain');
    expect(weatherGlyph(66).symbol).toBe('cloud.sleet');
    expect(weatherGlyph(80).symbol).toBe('cloud.heavyrain');
  });
  it('maps snow and thunder', () => {
    expect(weatherGlyph(71).symbol).toBe('cloud.snow');
    expect(weatherGlyph(77).symbol).toBe('snowflake');
    expect(weatherGlyph(86).symbol).toBe('cloud.snow');
    expect(weatherGlyph(95).symbol).toBe('cloud.bolt');
    expect(weatherGlyph(99).symbol).toBe('cloud.bolt.rain');
  });
  it('falls back to a cloud for unknown codes', () => {
    expect(weatherGlyph(42)).toEqual(expect.objectContaining({ symbol: 'cloud', emoji: '☁️' }));
  });
  it('always provides an emoji fallback', () => {
    for (const code of [0, 1, 2, 3, 45, 51, 61, 71, 80, 95, 123]) {
      expect(weatherGlyph(code).emoji.length).toBeGreaterThan(0);
    }
  });
});

const NOW = Date.parse('2026-07-05T12:00:00Z');
const HERE = { lat: 40.0, lon: -74.0 };

const cacheAt = (fetchedAtMs: number, lat = HERE.lat, lon = HERE.lon): WeatherForecast => ({
  lat,
  lon,
  fetchedAt: new Date(fetchedAtMs).toISOString(),
  daily: [{ date: '2026-07-05', code: 0, tMax: 30, tMin: 20 }],
  hourly: [],
});

describe('isCacheFresh (TTL + location drift)', () => {
  it('accepts a cache younger than the TTL at the same spot', () => {
    expect(isCacheFresh(cacheAt(NOW - 5 * 60_000), HERE, NOW)).toBe(true);
    expect(isCacheFresh(cacheAt(NOW - (WEATHER_CACHE_TTL_MS - 1)), HERE, NOW)).toBe(true);
  });
  it('rejects a cache older than the TTL', () => {
    expect(isCacheFresh(cacheAt(NOW - (WEATHER_CACHE_TTL_MS + 1)), HERE, NOW)).toBe(false);
    expect(isCacheFresh(cacheAt(NOW - 24 * 3600_000), HERE, NOW)).toBe(false);
  });
  it('rejects null / future / unparsable timestamps', () => {
    expect(isCacheFresh(null, HERE, NOW)).toBe(false);
    expect(isCacheFresh(undefined, HERE, NOW)).toBe(false);
    expect(isCacheFresh(cacheAt(NOW + 60_000), HERE, NOW)).toBe(false);
    expect(isCacheFresh({ ...cacheAt(NOW), fetchedAt: 'garbage' }, HERE, NOW)).toBe(false);
  });
  it('rejects a fresh cache fetched far away (traveler moved)', () => {
    const paris = cacheAt(NOW - 60_000, 48.85, 2.35);
    expect(isCacheFresh(paris, HERE, NOW)).toBe(false);
  });
  it('accepts small location drift (< ~25 km)', () => {
    const nearby = cacheAt(NOW - 60_000, HERE.lat + 0.05, HERE.lon + 0.05);
    expect(isCacheFresh(nearby, HERE, NOW)).toBe(true);
  });
});

describe('parseOpenMeteo', () => {
  const payload = {
    daily: {
      time: ['2026-07-05', '2026-07-06'],
      weather_code: [0, 61],
      temperature_2m_max: [31.4, 24.6],
      temperature_2m_min: [21.2, 18.9],
    },
    hourly: {
      time: ['2026-07-05T09:00', '2026-07-05T12:00', '2026-07-06T09:00'],
      temperature_2m: [24.5, 29.1, 20.0],
      weather_code: [0, 1, 61],
    },
  };

  it('normalizes daily + hourly entries', () => {
    const fc = parseOpenMeteo(40, -74, payload, '2026-07-05T12:00:00Z');
    expect(fc).not.toBeNull();
    expect(fc!.daily).toEqual([
      { date: '2026-07-05', code: 0, tMax: 31.4, tMin: 21.2 },
      { date: '2026-07-06', code: 61, tMax: 24.6, tMin: 18.9 },
    ]);
    expect(fc!.hourly).toHaveLength(3);
    expect(fc!.lat).toBe(40);
    expect(fc!.lon).toBe(-74);
  });

  it('returns null for malformed payloads', () => {
    expect(parseOpenMeteo(40, -74, {}, '2026-07-05T12:00:00Z')).toBeNull();
    expect(parseOpenMeteo(40, -74, { daily: { time: [] } }, '2026-07-05T12:00:00Z')).toBeNull();
  });

  it('skips rows with missing values instead of failing', () => {
    const holey = {
      daily: {
        time: ['2026-07-05', '2026-07-06'],
        weather_code: [0],
        temperature_2m_max: [31.4],
        temperature_2m_min: [21.2],
      },
    };
    const fc = parseOpenMeteo(40, -74, holey, '2026-07-05T12:00:00Z');
    expect(fc!.daily).toHaveLength(1);
    expect(fc!.hourly).toEqual([]);
  });

  it('lets dailyForDate / hourlyForDate look up by calendar day', () => {
    const fc = parseOpenMeteo(40, -74, payload, '2026-07-05T12:00:00Z')!;
    expect(dailyForDate(fc, new Date(2026, 6, 6))!.code).toBe(61);
    expect(dailyForDate(fc, new Date(2026, 6, 30))).toBeNull();
    expect(dailyForDate(null, new Date(2026, 6, 5))).toBeNull();
    expect(hourlyForDate(fc, new Date(2026, 6, 5))).toHaveLength(2);
    expect(hourlyForDate(fc, new Date(2026, 6, 30))).toEqual([]);
  });

  it('hourlyAt picks the current-hour temp (nearest available hour)', () => {
    const fc = parseOpenMeteo(40, -74, payload, '2026-07-05T12:00:00Z')!;
    // Exact hour match.
    expect(hourlyAt(fc, new Date(2026, 6, 5), 12)!.temp).toBe(29.1);
    // 10:00 has no entry → nearest is 09:00.
    expect(hourlyAt(fc, new Date(2026, 6, 5), 10)!.temp).toBe(24.5);
    // A day with no hourly data → null.
    expect(hourlyAt(fc, new Date(2026, 6, 30), 12)).toBeNull();
    expect(hourlyAt(null, new Date(2026, 6, 5), 12)).toBeNull();
  });
});

describe('weatherCategory', () => {
  it('separates sun from cloud — the whole point of the hourly emblem', () => {
    expect(weatherCategory(0)).toBe('clear');
    expect(weatherCategory(1)).toBe('clear');
    expect(weatherCategory(2)).toBe('partly');
    expect(weatherCategory(3)).toBe('cloudy');
  });

  it('buckets precipitation, fog and storms', () => {
    expect(weatherCategory(45)).toBe('fog');
    expect(weatherCategory(48)).toBe('fog');
    expect(weatherCategory(53)).toBe('rain');
    expect(weatherCategory(63)).toBe('rain');
    expect(weatherCategory(81)).toBe('rain');
    expect(weatherCategory(73)).toBe('snow');
    expect(weatherCategory(77)).toBe('snow');
    expect(weatherCategory(86)).toBe('snow');
    expect(weatherCategory(95)).toBe('storm');
    expect(weatherCategory(99)).toBe('storm');
  });

  it('falls back to cloudy for codes it does not know', () => {
    expect(weatherCategory(7)).toBe('cloudy');
    expect(weatherCategory(-1)).toBe('cloudy');
  });

  it('gives every code weatherGlyph handles a drawable category', () => {
    for (let code = 0; code <= 99; code++) {
      expect(weatherCategory(code)).toEqual(expect.any(String));
    }
  });
});
