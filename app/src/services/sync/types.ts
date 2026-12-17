/**
 * The sync contract, in one place.
 *
 * A store is an array of records with string ids, held in a provider's React
 * state and persisted by persistentStore. Sync mirrors each record to
 * `users/{uid}/{store}/{id}` as a SyncDoc and merges what other devices
 * wrote back into the provider, last writer wins per record.
 *
 * Nothing about a record has to change for it to sync: the engine keeps a
 * per-store snapshot of `{id → {hash, u}}` and stamps `u` itself when the
 * content hash moves. That is what lets sync arrive without a migration
 * across nine providers.
 */

export interface SyncSpec<T extends { id: string }> {
  /** Firestore subcollection name under users/{uid}. */
  name: string;
  /** The AsyncStorage key the provider persists under (for the freeze check). */
  key: string;
  /** Mirrors the provider's StoreSpec.version; written on every doc as `v`. */
  version: number;
  /**
   * Fields that belong to THIS device and must never sync: stripped before
   * hashing and upload, and kept from the local copy on an inbound merge. A
   * notification id is the canonical example — the other phone has its own.
   */
  localOnly?: (keyof T & string)[];
  /**
   * Whole records that belong to THIS device and never reach the account: a
   * calendar mirrored from the phone or a signed in service is rebuilt by each
   * device for itself, so a copy from another device is only ever wrong. They
   * stay in the local store, are never pushed, do not count against the cap,
   * and a copy left in the cloud by an older build is tombstoned on sight.
   */
  deviceOnly?: (record: T) => boolean;
}

/** One document as stored. `d` is the record with localOnly fields removed; a tombstone has `d: null`. */
export interface SyncDoc {
  v: number;
  /** Last-writer-wins clock, ms epoch, stamped by the writing device. */
  u: number;
  deletedAt: number | null;
  d: Record<string, unknown> | null;
}

export interface SyncChange {
  id: string;
  doc: SyncDoc;
}

/**
 * What the engine needs from a datastore. Firestore in the app, a Map in
 * tests. `subscribe` must deliver the current contents first, then every
 * later change; `fromServer` is false for the echo of this device's own
 * pending writes, which the engine ignores.
 */
export interface SyncBackend {
  writeBatch(uid: string, store: string, changes: SyncChange[]): Promise<void>;
  subscribe(
    uid: string,
    store: string,
    onChanges: (changes: SyncChange[], fromServer: boolean) => void,
    onError: (error: unknown) => void,
  ): () => void;
  /** Everything under users/{uid}: every listed store and the user doc itself. */
  deleteAccount(uid: string, stores: string[]): Promise<void>;
  touchUser(uid: string, fields: Record<string, unknown>): Promise<void>;
}

export type StoreSyncState =
  | 'off'
  | 'syncing'
  | 'idle'
  | 'offline'
  | 'error'
  | 'needsUpdate'
  | 'frozen'
  | 'capped';

export interface StoreStatus {
  state: StoreSyncState;
  lastSyncedAt: number | null;
  /** Local changes not yet acknowledged by the backend. */
  pending: number;
}

export interface SyncStatus extends StoreStatus {
  /** Per-store detail, for Settings. */
  stores: Record<string, StoreStatus>;
}

/** Above this many records a store stops pushing and says so. */
export const STORE_RECORD_CAP = 5_000;
/** Firestore's batch limit. */
export const BATCH_LIMIT = 500;
/** Local changes are coalesced for this long before a push. */
export const PUSH_DEBOUNCE_MS = 500;
/** Tombstones older than this are dropped from the snapshot (and, later, from the collection). */
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
