import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { Alert } from 'react-native';

import type { Language, TransKey } from '@/lib/translations';
import { openAccount, type AccountChoice } from '@/services/sync/accountGate';
import { createFirestoreBackend } from '@/services/sync/firestoreBackend';
import { syncEngine } from '@/services/sync/syncEngine';
import type { StoreSyncState, SyncStatus } from '@/services/sync/types';
import { registerAccountPurge, useAuth } from '@/state/AuthContext';
import { useLanguage } from '@/state/LanguageContext';

/**
 * Binds the sync engine to the account: sign in → the engine gets a Firestore
 * backend for that uid; sign out → it tears down and keeps its snapshots, so
 * the same account comes back knowing what it last agreed with the server. A
 * different account on this device is asked about the data already here before
 * anything uploads (see accountGate). Also owns the Firestore half of account
 * deletion. Providers attach their stores through useStoreSync regardless of
 * mount order; the engine starts them when a session exists.
 */
const OTHER_ACCOUNT_COPY: Record<Language, { title: string; body: string; keep: string; discard: string }> = {
  en: {
    title: 'Data from another account',
    body: 'This device has calendar, notes and more from another account. Add it to this account, or remove it from this device?',
    keep: 'Add to this account',
    discard: 'Remove from this device',
  },
  es: {
    title: 'Datos de otra cuenta',
    body: 'Este dispositivo tiene calendario, notas y más de otra cuenta. ¿Quieres añadirlos a esta cuenta o quitarlos de este dispositivo?',
    keep: 'Añadir a esta cuenta',
    discard: 'Quitar del dispositivo',
  },
};

function askAboutOtherAccount(lang: Language): Promise<AccountChoice> {
  const copy = OTHER_ACCOUNT_COPY[lang];
  return new Promise((resolve) => {
    Alert.alert(
      copy.title,
      copy.body,
      [
        { text: copy.discard, style: 'destructive', onPress: () => resolve('discard') },
        { text: copy.keep, onPress: () => resolve('keep') },
      ],
      { cancelable: false },
    );
  });
}

export function SyncProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const uid = auth.status === 'signedIn' ? (auth.user?.uid ?? null) : null;
  const { lang } = useLanguage();
  const langRef = useRef(lang);
  useEffect(() => {
    langRef.current = lang;
  });

  useEffect(() => {
    if (!uid) {
      void syncEngine.setUser(null);
      return;
    }
    const backend = createFirestoreBackend();
    if (!backend) return;
    let current = true;
    void openAccount(uid, syncEngine, () => askAboutOtherAccount(langRef.current), () => current).then((open) => {
      if (open && current) void syncEngine.setUser({ uid, backend });
    });
    return () => {
      current = false;
    };
  }, [uid]);

  useEffect(
    () =>
      registerAccountPurge(async (accountUid) => {
        await syncEngine.purgeAccount(accountUid, createFirestoreBackend() ?? undefined);
      }),
    [],
  );

  return <>{children}</>;
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(
    (cb) => syncEngine.subscribe(cb),
    () => syncEngine.getStatus(),
    () => syncEngine.getStatus(),
  );
}

export function syncStateKey(state: StoreSyncState): TransKey {
  switch (state) {
    case 'syncing':
      return 'account.sync.syncing';
    case 'idle':
      return 'account.sync.idle';
    case 'offline':
      return 'account.sync.offline';
    case 'error':
      return 'account.sync.error';
    case 'needsUpdate':
      return 'account.sync.needsUpdate';
    case 'frozen':
      return 'account.sync.frozen';
    case 'capped':
      return 'account.sync.capped';
    default:
      return 'account.sync.off';
  }
}

/** One line for the Account row: "Synced 14:02", "Syncing…", "Offline — will sync when connected". */
export function formatSyncStatus(status: SyncStatus, t: (key: TransKey) => string, now: number = Date.now()): string {
  const line = t(syncStateKey(status.state));
  if (status.state !== 'idle') return line;
  const at = status.lastSyncedAt;
  if (!at) return line.replace('{when}', '').trim();
  const ageMs = now - at;
  const d = new Date(at);
  const when =
    ageMs < 60_000
      ? t('account.sync.justNow')
      : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return line.replace('{when}', when);
}
