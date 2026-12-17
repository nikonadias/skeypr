import { useEffect, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { getForecast, getTempUnit, onWeatherOptInChange, subscribeTempUnit, type TempUnit, type WeatherForecast } from '@/services/weather';

/**
 * The weather hooks. Data comes from the keyless Open-Meteo service (null when
 * the user has not opted in to weather in Settings, has not granted location,
 * or is offline; callers draw nothing then). The chip that sat beside the day's
 * date, and its forecast popover, are gone (Eli, 2026-11-22: "remove the
 * temperature from the top and center the date"): the day draws each hour's
 * weather in its middle strip.
 */

/** Fahrenheit or Celsius, live: a change in Settings redraws what is on screen. */
export function useTempUnit(): TempUnit {
  return useSyncExternalStore(subscribeTempUnit, getTempUnit, getTempUnit);
}

/** Load the shared forecast once per mount; null = no opt-in / permission / offline. */
export function useWeatherForecast(): WeatherForecast | null {
  const [fc, setFc] = useState<WeatherForecast | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      getForecast().then((f) => {
        if (alive) setFc(f);
      });
    };
    load();
    // The Privacy toggle and a return to the foreground both reload, so weather
    // shows up on the calendar that is already open, not on the next launch.
    const offOptIn = onWeatherOptInChange(load);
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') load();
    });
    return () => {
      alive = false;
      offOptIn();
      sub.remove();
    };
  }, []);
  return fc;
}
