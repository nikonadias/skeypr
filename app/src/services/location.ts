import * as Location from 'expo-location';

/**
 * Coarse, on-demand location — the only thing left of location in v1, and it
 * exists for ONE caller: the weather service, which needs a rough fix to ask
 * Open-Meteo for the right forecast and to tell a stale cached forecast from a
 * local one.
 *
 * What used to live here — a rolling sample log, saved places, the commute
 * state machine, the home anchor for auto-fill — is gone. v1 fills the calendar
 * from what the user types, not from what the phone can infer, so nothing
 * observes the user in the background and no location history is stored.
 *
 * This module NEVER prompts. It reads a fix only when permission is already
 * granted and returns null otherwise, so the calendar can decorate itself with
 * weather without a permission dialog appearing out of nowhere.
 */

export async function getCurrentCoords(): Promise<{ lat: number; lon: number } | null> {
  try {
    const perm = await Location.getForegroundPermissionsAsync();
    if (!perm.granted) return null;
    // Only accept a cached fix from the last minute — an unbounded last-known
    // position can be hours old, which would defeat the weather cache-drift
    // check that keeps a traveler from seeing yesterday's city.
    let pos = await Location.getLastKnownPositionAsync({ maxAge: 60_000 });
    if (!pos) {
      // A fresh fix, but never for longer than the weather fetch itself would
      // take: on a phone indoors it can hang, and the weather cache tolerates
      // 25 km of drift, so a fix from the last few hours is good enough.
      pos = await Promise.race([
        Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }).catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 8_000)),
      ]);
      if (!pos) pos = await Location.getLastKnownPositionAsync({ maxAge: 6 * 60 * 60_000 });
    }
    if (!pos) return null;
    return { lat: pos.coords.latitude, lon: pos.coords.longitude };
  } catch {
    return null;
  }
}

const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in km (haversine). Used for the weather cache drift check. */
export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

/** Ask for foreground location permission — used by the weather opt-in in Settings. */
export async function requestLocationPermission(): Promise<boolean> {
  try {
    const res = await Location.requestForegroundPermissionsAsync();
    return res.granted;
  } catch {
    return false;
  }
}
