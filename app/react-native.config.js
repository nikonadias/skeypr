/**
 * Store builds carry no HealthKit at all (Eli, 2026-11-17: "remove the
 * healthkit request off of this build. so off of prod"). App Review 2.5.1
 * (2026-11-06) reads the linked framework, so hiding the switch is not enough:
 * with SKEYPR_NO_HEALTHKIT=1 the HealthKit package is left out of autolinking
 * and `pod install` drops its pod. scripts/release.sh sets it for the store
 * channel and puts the pods back afterwards. Beta and test builds keep it.
 */
const noHealthKit = process.env.SKEYPR_NO_HEALTHKIT === '1';

module.exports = {
  dependencies: noHealthKit
    ? {
        '@kingstinct/react-native-healthkit': { platforms: { ios: null } },
        '@react-native-healthkit/core': { platforms: { ios: null } },
      }
    : {},
};
