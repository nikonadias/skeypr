import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState, type AppStateStatus } from 'react-native';

import * as biometric from '@/services/biometric';
import { useLanguage } from '@/state/LanguageContext';

/**
 * App-lock state (parity M3.5).
 *
 * When `lockEnabled`, the app locks on cold start and whenever it returns to
 * the foreground after being idle/backgrounded for longer than IDLE_TIMEOUT.
 * `unlock()` runs Face ID or Touch ID with the passcode behind it, and only a
 * phone with no passcode at all opens unasked: there is nothing to ask with.
 *
 * `covered` is the plain opaque layer for the moments that are not a lock:
 * before the preference has hydrated, and while the app is not active, so the
 * App Switcher snapshot never holds what a lock is meant to hide.
 *
 * Persisted to AsyncStorage:
 *  - lockEnabled  (user preference)
 *  - lastActiveAt (timestamp used for the idle-timeout check)
 */

interface LockContextType {
  /** True while the lock overlay should be shown. */
  locked: boolean;
  /** User preference: is the Face ID lock turned on. */
  lockEnabled: boolean;
  /** True while an opaque cover should hide the app, locked or not. */
  covered: boolean;
  /** True while the unlock prompt is up. */
  unlocking: boolean;
  /** Toggle the lock preference (persisted). Turning it on has to pass the check first; false means it stayed off. */
  setLockEnabled: (v: boolean) => Promise<boolean>;
  /** Run the biometric prompt; on success clears the lock. Returns success. */
  unlock: () => Promise<boolean>;
  /** Force the app into the locked state immediately. */
  lockNow: () => void;
  /** True once persisted state has hydrated. */
  ready: boolean;
}

const LockContext = createContext<LockContextType | null>(null);

const KEY_ENABLED = 'skeypr_lock_enabled';
const KEY_LAST_ACTIVE = 'skeypr_lock_last_active';

/** Re-lock after this much time in the background. */
const IDLE_TIMEOUT_MS = 3 * 60 * 1000;

export function LockProvider({ children }: { children: ReactNode }) {
  const [lockEnabled, setLockEnabledState] = useState(false);
  const [locked, setLocked] = useState(false);
  const [ready, setReady] = useState(false);
  const [inactiveCover, setInactiveCover] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const { t } = useLanguage();
  // A language change must not re-create unlock and re-fire the auto prompt.
  const tRef = useRef(t);
  tRef.current = t;
  const unlockInFlight = useRef<Promise<boolean> | null>(null);

  const hydrated = useRef(false);
  // Mirror state into refs so the AppState listener always sees current values.
  const lockEnabledRef = useRef(lockEnabled);
  const lockedRef = useRef(locked);
  useEffect(() => {
    lockEnabledRef.current = lockEnabled;
    lockedRef.current = locked;
  }, [lockEnabled, locked]);

  // Hydrate persisted preference on mount.
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(KEY_ENABLED);
        const enabled = raw === 'true';
        if (active && enabled) {
          setLockEnabledState(true);
          // Cold start with lock enabled → require unlock before showing content.
          setLocked(true);
        }
      } catch {
        // keep defaults (disabled / unlocked)
      } finally {
        if (active) {
          hydrated.current = true;
          setReady(true);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const recordActiveNow = useCallback(() => {
    AsyncStorage.setItem(KEY_LAST_ACTIVE, String(Date.now())).catch(() => {});
  }, []);

  // Foreground / background handling.
  useEffect(() => {
    let previous = AppState.currentState;
    const onChange = (next: AppStateStatus) => {
      const leavingActive = previous === 'active';
      previous = next;
      if (next === 'active') {
        // Returning to the foreground: lock if idle long enough. The cover
        // stays until that is decided, or the content flashes first.
        if (!lockEnabledRef.current || lockedRef.current) {
          setInactiveCover(false);
          return;
        }
        AsyncStorage.getItem(KEY_LAST_ACTIVE)
          .then((raw) => {
            const last = raw ? parseInt(raw, 10) : 0;
            if (!last || Date.now() - last > IDLE_TIMEOUT_MS) {
              setLocked(true);
            }
          })
          .catch(() => setLocked(true))
          .finally(() => {
            if (previous === 'active') setInactiveCover(false);
          });
      } else {
        // Only the step away from active counts: 'inactive' on the way BACK
        // would restamp the clock and the idle lock would never fire.
        if (leavingActive) recordActiveNow();
        if (lockEnabledRef.current) setInactiveCover(true);
      }
    };
    const sub = AppState.addEventListener('change', onChange);
    return () => sub.remove();
  }, [recordActiveNow]);

  const setLockEnabled = useCallback(
    async (v: boolean): Promise<boolean> => {
      if (v) {
        // A lock that was never tested is a lock that does nothing.
        const check = await biometric.checkDeviceOwner(tRef.current('lock.enablePrompt'));
        if (check !== 'passed') return false;
        recordActiveNow();
      }
      setLockEnabledState(v);
      AsyncStorage.setItem(KEY_ENABLED, v ? 'true' : 'false').catch(() => {});
      // Turning the lock off clears any active lock immediately.
      if (!v) setLocked(false);
      return true;
    },
    [recordActiveNow],
  );

  const unlock = useCallback((): Promise<boolean> => {
    // The auto prompt and the button can race; there is only ever one prompt.
    if (unlockInFlight.current) return unlockInFlight.current;
    const run = (async () => {
      setUnlocking(true);
      try {
        const check = await biometric.checkDeviceOwner(tRef.current('lock.prompt'));
        if (check === 'refused') return false;
        setLocked(false);
        recordActiveNow();
        return true;
      } finally {
        unlockInFlight.current = null;
        setUnlocking(false);
      }
    })();
    unlockInFlight.current = run;
    return run;
  }, [recordActiveNow]);

  const lockNow = useCallback(() => {
    setLocked(true);
  }, []);

  return (
    <LockContext.Provider
      value={{ locked, covered: !ready || inactiveCover, unlocking, lockEnabled, setLockEnabled, unlock, lockNow, ready }}
    >
      {children}
    </LockContext.Provider>
  );
}

export function useLock(): LockContextType {
  const ctx = useContext(LockContext);
  if (!ctx) throw new Error('useLock must be used within a LockProvider');
  return ctx;
}
