import { getAuth, getReactNativePersistence, initializeAuth, type Auth } from '@firebase/auth';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';

// Auth is imported from `@firebase/auth`, not the `firebase/auth` umbrella:
// only the former publishes a `react-native` export condition, which is the
// build that carries getReactNativePersistence. Through the umbrella Metro
// would load the browser build and every sign-in would evaporate on relaunch.
// Everything auth-related must import from the same place — two copies of
// the package would register two Auth components against one app.

/**
 * The Firebase project behind accounts and sync. Configured from the
 * EXPO_PUBLIC_FIREBASE_* values in `.env` (see `.env.example`); those are the
 * public web config, not secrets — they identify the project, and every rule
 * that protects data is enforced server-side by Firebase.
 *
 * Everything is lazy and guarded: a build without the config (a fresh clone,
 * jest) has `firebaseReady === false`, and the app runs local-only with the
 * Account card saying so rather than a sign-in button that cannot work.
 */
const config = {
  apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID,
};

export const firebaseReady = !!(config.apiKey && config.projectId && config.appId);
export const FIREBASE_PROJECT_ID = config.projectId ?? null;

let app: FirebaseApp | null = null;
let authInstance: Auth | null = null;

export function firebaseApp(): FirebaseApp | null {
  if (!firebaseReady) return null;
  if (!app) app = getApps()[0] ?? initializeApp(config);
  return app;
}

/**
 * The Auth instance, persisted in AsyncStorage so a sign-in survives a
 * relaunch. `initializeAuth` may only run once per app; after a Fast Refresh
 * the module re-evaluates, so the already-initialized error falls back to
 * `getAuth`.
 */
export function firebaseAuth(): Auth | null {
  const a = firebaseApp();
  if (!a) return null;
  if (!authInstance) {
    try {
      authInstance = initializeAuth(a, { persistence: getReactNativePersistence(AsyncStorage) });
    } catch {
      authInstance = getAuth(a);
    }
  }
  return authInstance;
}
