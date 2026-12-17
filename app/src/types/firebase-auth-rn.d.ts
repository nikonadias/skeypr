import type { Persistence, ReactNativeAsyncStorage } from '@firebase/auth';

/**
 * `@firebase/auth` ships getReactNativePersistence only in its `react-native`
 * build (dist/rn/index.rn.d.ts). Metro picks that build at runtime through
 * the `react-native` export condition, but TypeScript matches the `types`
 * condition first and reads the browser declarations, which do not list it.
 * This declares the one function the browser types are missing.
 */
declare module '@firebase/auth' {
  export function getReactNativePersistence(storage: ReactNativeAsyncStorage): Persistence;
}
