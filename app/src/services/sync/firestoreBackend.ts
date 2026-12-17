// `@firebase/firestore`, not the `firebase/firestore` umbrella — like Auth,
// only the scoped package publishes a `react-native` export condition, and
// its RN build is the one that works on Hermes.
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  initializeFirestore,
  onSnapshot,
  serverTimestamp,
  setDoc,
  writeBatch,
  type Firestore,
} from '@firebase/firestore';

import { firebaseApp } from '@/services/firebase';

import { BATCH_LIMIT, type SyncBackend, type SyncChange, type SyncDoc } from './types';

let db: Firestore | null = null;

function firestore(): Firestore | null {
  const app = firebaseApp();
  if (!app) return null;
  if (!db) {
    // Memory cache only: AsyncStorage stays the source of truth on the device,
    // so Firestore's own offline persistence would be a second copy of the same
    // data. Auto-detect long polling handles networks where WebChannel stalls.
    // Records routinely carry undefined fields (the event sheet sets elementId
    // or signalId that way); without the ignore flag one of them fails the
    // whole batch and stops the store syncing for the session.
    db = initializeFirestore(app, { experimentalAutoDetectLongPolling: true, ignoreUndefinedProperties: true });
  }
  return db;
}

function toDoc(raw: unknown): SyncDoc | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const v = Number(o.v);
  const u = Number(o.u);
  if (!Number.isFinite(v) || !Number.isFinite(u)) return null;
  const deletedAt = o.deletedAt === null || o.deletedAt === undefined ? null : Number(o.deletedAt);
  const d = o.d && typeof o.d === 'object' ? (o.d as Record<string, unknown>) : null;
  return { v, u, deletedAt: Number.isFinite(deletedAt as number) ? (deletedAt as number) : null, d };
}

export function createFirestoreBackend(): SyncBackend | null {
  const database = firestore();
  if (!database) return null;

  return {
    async writeBatch(uid, store, changes) {
      for (let i = 0; i < changes.length; i += BATCH_LIMIT) {
        const batch = writeBatch(database);
        for (const c of changes.slice(i, i + BATCH_LIMIT)) {
          batch.set(doc(database, 'users', uid, store, c.id), c.doc);
        }
        await batch.commit();
      }
    },

    subscribe(uid, store, onChanges, onError) {
      const col = collection(database, 'users', uid, store);
      return onSnapshot(
        col,
        (snapshot) => {
          const changes: SyncChange[] = [];
          for (const change of snapshot.docChanges()) {
            const parsed = toDoc(change.doc.data());
            if (parsed) changes.push({ id: change.doc.id, doc: parsed });
          }
          // Latency compensation echoes this device's own pending writes back
          // before the server has them; the engine only wants the server's word.
          onChanges(changes, !snapshot.metadata.hasPendingWrites);
        },
        onError,
      );
    },

    async deleteAccount(uid, stores) {
      for (const store of stores) {
        const all = await getDocs(collection(database, 'users', uid, store));
        const ids = all.docs.map((d) => d.id);
        for (let i = 0; i < ids.length; i += BATCH_LIMIT) {
          const batch = writeBatch(database);
          for (const id of ids.slice(i, i + BATCH_LIMIT)) batch.delete(doc(database, 'users', uid, store, id));
          await batch.commit();
        }
      }
      await deleteDoc(doc(database, 'users', uid));
    },

    async touchUser(uid, fields) {
      await setDoc(doc(database, 'users', uid), { ...fields, lastSeenAt: serverTimestamp() }, { merge: true });
    },
  };
}
