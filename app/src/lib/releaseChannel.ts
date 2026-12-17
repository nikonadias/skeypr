/**
 * Which build this is. scripts/release.sh bakes EXPO_PUBLIC_RELEASE_CHANNEL
 * into the bundle. Anything but "beta" is the store build, so a build made any
 * other way can never show an early feature.
 */
export const RELEASE_CHANNEL = process.env.EXPO_PUBLIC_RELEASE_CHANNEL === 'beta' ? 'beta' : 'store';
/** A development bundle (Metro) shows early features too, so the simulator can exercise them. */
export const isBeta = RELEASE_CHANNEL === 'beta' || (typeof __DEV__ !== 'undefined' && __DEV__);

/**
 * Early features, by key. Take one off this list to release it to everyone.
 * timeType (the questionnaire on Your Data) and messages (the chat with the
 * agents in Connect) stay early (Eli, 2026-11-05: "for the app store i don't
 * want the questionnaire or anything not proven"). health (sleep and workouts
 * from the Apple Health app, the switch in Connect) is early again (Eli,
 * 2026-11-17: "remove the healthkit request off of this build. so off of
 * prod"). App Review 2026-11-06, guideline 2.5.1, rejected a store binary that
 * linked HealthKit with the switch hidden, so the store channel now carries no
 * HealthKit at all: scripts/release.sh leaves the pod, the entitlement and the
 * usage strings out of it (see react-native.config.js). Never take health off
 * this list without undoing that in the same change.
 */
export const EARLY_FEATURES = new Set(['outlook', 'notion', 'whoop', 'garmin', 'vault', 'timeType', 'messages', 'health']);

/** Whether this build may show a feature. */
export function featureOn(key: string, beta: boolean = isBeta): boolean {
  return beta || !EARLY_FEATURES.has(key);
}
