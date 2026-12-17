import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

/**
 * Lightweight local profile + onboarding state: the username chosen on first
 * launch, which is what makes the app usable before (or without) an account.
 * The Firebase account layers on beside this in AuthContext; it does not
 * replace the local identity.
 *
 * `shareData` used to live here — a "share anonymous data" switch nothing ever
 * read. A stored value is tolerated on read and ignored.
 */
interface Profile {
  username: string;
  biometricLock: boolean;
}

interface ProfileContextType extends Profile {
  ready: boolean;
  onboarded: boolean;
  setUsername: (username: string) => void;
  setBiometricLock: (on: boolean) => void;
  signOut: () => void;
}

const ProfileContext = createContext<ProfileContextType | null>(null);

const KEY = 'skeypr_profile';
const empty: Profile = {
  username: '',
  biometricLock: false,
};

export function ProfileProvider({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState<Profile>(empty);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(KEY);
        if (active && raw) {
          const stored = JSON.parse(raw) as Partial<Profile> & Record<string, unknown>;
          setProfile({
            username: typeof stored.username === 'string' ? stored.username : '',
            biometricLock: stored.biometricLock === true,
          });
        }
      } catch {
        // ignore — fall back to empty profile
      } finally {
        if (active) setReady(true);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const persist = (next: Profile) => {
    setProfile(next);
    AsyncStorage.setItem(KEY, JSON.stringify(next));
  };

  const value: ProfileContextType = {
    ...profile,
    ready,
    onboarded: profile.username.trim().length > 0,
    setUsername: (username) => persist({ ...profile, username: username.trim() }),
    setBiometricLock: (biometricLock) => persist({ ...profile, biometricLock }),
    signOut: () => persist(empty),
  };

  return <ProfileContext.Provider value={value}>{children}</ProfileContext.Provider>;
}

export function useProfile() {
  const ctx = useContext(ProfileContext);
  if (!ctx) throw new Error('useProfile must be used within a ProfileProvider');
  return ctx;
}
