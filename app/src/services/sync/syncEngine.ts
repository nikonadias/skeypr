import { isFrozen, loadStore, saveStore, type StoreSpec } from '@/services/persistentStore';

import { hashValue } from './hash';
import {
  PUSH_DEBOUNCE_MS,
  STORE_RECORD_CAP,
  TOMBSTONE_TTL_MS,
  type StoreStatus,
  type StoreSyncState,
  type SyncBackend,
  type SyncChange,
  type SyncSpec,
  type SyncStatus,
} from './types';

/**
 * The sync engine: one instance for the app, one store attached per provider.
 *
 * Outbound — on a local change (debounced): hash every record with its
 * device-only fields stripped, compare with the snapshot, upload what moved
 * with `u = now`, and write a tombstone for every id the snapshot knows and
 * the store no longer has. The snapshot is updated only after the backend
 * acknowledges, so a kill mid-push re-diffs next launch.
 *
 * Inbound — for each server change: a doc newer than the build's schema
 * version parks the store in `needsUpdate` (the mirror of persistentStore's
 * "newer than this build" freeze); a tombstone removes the record, and a live
 * doc replaces ours, when we have not changed the record since our last sync;
 * device-only fields are kept from the local copy. A local change that has
 * not been pushed yet is never replaced — it goes up next and the other
 * device gets it (last pusher wins; what the person sees on this phone never
 * vanishes silently). Between two pushed versions the newer clock wins. The
 * snapshot is updated BEFORE the provider's state, so the provider's own
 * persist → localChanged → diff finds nothing to push: no echo loop.
 *
 * First sign-in with data on both sides is a union by id; ids are
 * `${Date.now()}_${rand}`, so a collision means the same origin.
 *
 * With no snapshot entry for a record (the snapshot was lost, or this is a
 * fresh attach) the first server delivery wins for an id both sides hold, a
 * tombstone included: nothing says the local copy is newer, and pushing it
 * would stamp it `u = now` and undo the other device's work.
 *
 * Snapshots survive sign-out, so the same account coming back still knows what
 * it last agreed with the server. Another account's snapshot is ignored by
 * uid, and SyncContext asks the person before a second account ever gets here.
 */

interface SnapEntry {
  /** Content hash, or TOMB for a tombstone we have written or accepted. */
  h: string;
  u: number;
}
const TOMB = '⌫';

interface Snapshot {
  uid: string;
  entries: Record<string, SnapEntry>;
}

interface AttachedStore<T extends { id: string }> {
  spec: SyncSpec<T>;
  get: () => T[];
  apply: (fn: (prev: T[]) => T[]) => void;
  /** What this store holds with nothing in it. Defaults to []. */
  empty?: () => T[];
  onRemoteUpsert?: (record: T, previous?: T) => void;
  onRemoteDelete?: (record: T) => void;
}

interface StoreRuntime {
  attached: AttachedStore<{ id: string }>;
  snapshot: Snapshot | null;
  unsubscribe: (() => void) | null;
  timer: ReturnType<typeof setTimeout> | null;
  pushing: Promise<void> | null;
  dirty: boolean;
  status: StoreStatus;
  /** Set once the backend delivered its first snapshot; local pushes wait for it. */
  primed: boolean;
}

interface Session {
  uid: string;
  backend: SyncBackend;
}

type Listener = () => void;

const SNAPSHOT_PREFIX = 'skeypr_sync_';

function snapshotSpec(name: string, prefix: string): StoreSpec<Snapshot | null> {
  return { key: `${prefix}${name}`, fallback: null, version: 1, migrations: [(d) => d] };
}

function strip<T extends { id: string }>(record: T, localOnly: (keyof T & string)[] | undefined): Record<string, unknown> {
  if (!localOnly?.length) return { ...record };
  const out: Record<string, unknown> = { ...record };
  for (const k of localOnly) delete out[k];
  return out;
}

export interface EngineOptions {
  now?: () => number;
  frozen?: (key: string) => boolean;
  debounceMs?: number;
  appVersion?: string;
  /** Where snapshots live. Tests running two "devices" in one process give each its own. */
  snapshotPrefix?: string;
}

export class SyncEngine {
  private stores = new Map<string, StoreRuntime>();
  private session: Session | null = null;
  private listeners = new Set<Listener>();
  private aggregate: SyncStatus = { state: 'off', lastSyncedAt: null, pending: 0, stores: {} };
  private readonly now: () => number;
  private readonly frozen: (key: string) => boolean;
  private readonly debounceMs: number;
  private readonly appVersion: string;
  private readonly snapshotPrefix: string;

  constructor(opts: EngineOptions = {}) {
    this.now = opts.now ?? (() => Date.now());
    this.frozen = opts.frozen ?? isFrozen;
    this.debounceMs = opts.debounceMs ?? PUSH_DEBOUNCE_MS;
    this.appVersion = opts.appVersion ?? 'dev';
    this.snapshotPrefix = opts.snapshotPrefix ?? SNAPSHOT_PREFIX;
  }

  private snap(name: string): StoreSpec<Snapshot | null> {
    return snapshotSpec(name, this.snapshotPrefix);
  }

  // ── registry ──────────────────────────────────────────────────────────────

  /** A provider registers its store once hydrated. Returns the detach. */
  attach<T extends { id: string }>(spec: SyncSpec<T>, hooks: Omit<AttachedStore<T>, 'spec'>): () => void {
    const runtime: StoreRuntime = {
      attached: { spec, ...hooks } as unknown as AttachedStore<{ id: string }>,
      snapshot: null,
      unsubscribe: null,
      timer: null,
      pushing: null,
      dirty: false,
      status: { state: 'off', lastSyncedAt: null, pending: 0 },
      primed: false,
    };
    this.stores.set(spec.name, runtime);
    if (this.session) void this.startStore(runtime, this.session);
    this.recompute();
    return () => {
      this.stopStore(runtime);
      this.stores.delete(spec.name);
      this.recompute();
    };
  }

  /** The provider's state changed; push after a short quiet period. */
  localChanged(name: string): void {
    const rt = this.stores.get(name);
    if (!rt || !this.session) return;
    rt.dirty = true;
    if (rt.timer) clearTimeout(rt.timer);
    rt.timer = setTimeout(() => {
      rt.timer = null;
      void this.push(rt);
    }, this.debounceMs);
  }

  /** Who is signed in, and where their data lives. Null tears everything down. */
  async setUser(session: Session | null): Promise<void> {
    if (session?.uid === this.session?.uid && session?.backend === this.session?.backend) return;
    for (const rt of this.stores.values()) this.stopStore(rt);
    this.session = session;
    if (session) {
      void session.backend.touchUser(session.uid, { appVersion: this.appVersion }).catch(() => undefined);
      await Promise.all([...this.stores.values()].map((rt) => this.startStore(rt, session)));
    }
    this.recompute();
  }

  /** Resolves once `count` stores are attached, or after the timeout. */
  waitForStores(count: number, timeoutMs = 5000): Promise<void> {
    if (this.stores.size >= count) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        off();
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      const off = this.subscribe(() => {
        if (this.stores.size >= count) done();
      });
    });
  }

  /** True when any attached store holds more than its empty state. */
  hasLocalData(): boolean {
    for (const rt of this.stores.values()) {
      const empty = rt.attached.empty?.() ?? [];
      if (hashValue(rt.attached.get()) !== hashValue(empty)) return true;
    }
    return false;
  }

  /**
   * The person chose to remove another account's data from this device. Stores
   * go back to empty and every record goes through onRemoteDelete so its alarm
   * goes with it. A frozen store is left alone: it may be unreadable, not empty.
   */
  discardLocal(): void {
    for (const rt of this.stores.values()) {
      if (this.frozen(rt.attached.spec.key)) continue;
      const records = rt.attached.get();
      const empty = rt.attached.empty?.() ?? [];
      const keptIds = new Set(empty.map((r) => r.id));
      rt.attached.apply(() => empty);
      for (const r of records) if (!keptIds.has(r.id)) rt.attached.onRemoteDelete?.(r);
    }
  }

  /** Test seam / diagnostics: wait for every pending push. */
  async flush(): Promise<void> {
    for (const rt of this.stores.values()) {
      if (rt.timer) {
        clearTimeout(rt.timer);
        rt.timer = null;
        await this.push(rt);
      }
      if (rt.pushing) await rt.pushing;
    }
  }

  // ── status ────────────────────────────────────────────────────────────────

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getStatus(): SyncStatus {
    return this.aggregate;
  }

  private setStatus(rt: StoreRuntime, patch: Partial<StoreStatus>): void {
    rt.status = { ...rt.status, ...patch };
    this.recompute();
  }

  private recompute(): void {
    const stores: Record<string, StoreStatus> = {};
    let state: StoreSyncState = this.session ? 'idle' : 'off';
    let pending = 0;
    let lastSyncedAt: number | null = null;
    const rank: StoreSyncState[] = ['off', 'idle', 'syncing', 'offline', 'capped', 'frozen', 'needsUpdate', 'error'];
    for (const [name, rt] of this.stores) {
      stores[name] = rt.status;
      pending += rt.status.pending;
      if (rt.status.lastSyncedAt && (!lastSyncedAt || rt.status.lastSyncedAt > lastSyncedAt)) lastSyncedAt = rt.status.lastSyncedAt;
      if (this.session && rank.indexOf(rt.status.state) > rank.indexOf(state)) state = rt.status.state;
    }
    this.aggregate = { state, pending, lastSyncedAt, stores };
    for (const fn of this.listeners) fn();
  }

  // ── lifecycle per store ───────────────────────────────────────────────────

  private async startStore(rt: StoreRuntime, session: Session): Promise<void> {
    const { spec } = rt.attached;
    if (this.frozen(spec.key)) {
      this.setStatus(rt, { state: 'frozen' });
      return;
    }
    const loaded = await loadStore(this.snap(spec.name));
    // A snapshot from another account is meaningless for this one.
    rt.snapshot = loaded.value && loaded.value.uid === session.uid ? loaded.value : { uid: session.uid, entries: {} };
    rt.primed = false;
    this.setStatus(rt, { state: 'syncing' });
    rt.unsubscribe = session.backend.subscribe(
      session.uid,
      spec.name,
      (changes, fromServer) => {
        if (this.session !== session) return;
        if (!fromServer) return;
        this.mergeRemote(rt, changes);
        if (!rt.primed) {
          rt.primed = true;
          // Initial union: whatever is local and not yet known upstream goes up.
          void this.push(rt);
        }
      },
      () => {
        if (this.session === session) this.setStatus(rt, { state: 'offline' });
      },
    );
  }

  private stopStore(rt: StoreRuntime): void {
    rt.unsubscribe?.();
    rt.unsubscribe = null;
    if (rt.timer) clearTimeout(rt.timer);
    rt.timer = null;
    rt.snapshot = null;
    rt.primed = false;
    rt.dirty = false;
    rt.status = { state: 'off', lastSyncedAt: null, pending: 0 };
  }

  /** On account deletion: forget every snapshot. Sign-out keeps them, for the same account's return. */
  async purgeSnapshots(): Promise<void> {
    for (const rt of this.stores.values()) {
      rt.snapshot = null;
      await saveStore(this.snap(rt.attached.spec.name), null);
    }
  }

  /** Account deletion: everything under users/{uid}, then the local snapshots. */
  async purgeAccount(uid: string, backend?: SyncBackend): Promise<void> {
    const be = backend ?? this.session?.backend;
    if (be) await be.deleteAccount(uid, [...this.stores.keys()]);
    await this.purgeSnapshots();
  }

  // ── outbound ──────────────────────────────────────────────────────────────

  private async push(rt: StoreRuntime): Promise<void> {
    if (rt.pushing) {
      await rt.pushing;
      if (!rt.dirty) return;
    }
    const run = this.pushNow(rt);
    rt.pushing = run;
    try {
      await run;
    } finally {
      rt.pushing = null;
    }
  }

  private async pushNow(rt: StoreRuntime): Promise<void> {
    const session = this.session;
    if (!session || !rt.snapshot || !rt.primed) return;
    const { spec } = rt.attached;
    if (rt.status.state === 'needsUpdate') return;
    if (this.frozen(spec.key)) {
      this.setStatus(rt, { state: 'frozen' });
      return;
    }
    rt.dirty = false;
    const all = rt.attached.get();
    const deviceOnly = spec.deviceOnly;
    const current = deviceOnly ? all.filter((r) => !deviceOnly(r)) : all;
    if (current.length > STORE_RECORD_CAP) {
      this.setStatus(rt, { state: 'capped' });
      return;
    }

    const now = this.now();
    const entries = rt.snapshot.entries;
    const seen = new Set<string>();
    const changes: SyncChange[] = [];
    const nextEntries: Record<string, SnapEntry> = {};

    for (const record of current) {
      if (!record || typeof record.id !== 'string' || !record.id) continue;
      seen.add(record.id);
      const stripped = strip(record, spec.localOnly);
      const h = hashValue(stripped);
      const prev = entries[record.id];
      if (prev && prev.h === h) {
        nextEntries[record.id] = prev;
        continue;
      }
      changes.push({ id: record.id, doc: { v: spec.version, u: now, deletedAt: null, d: stripped } });
      nextEntries[record.id] = { h, u: now };
    }
    for (const [id, prev] of Object.entries(entries)) {
      if (seen.has(id)) continue;
      if (prev.h === TOMB) {
        // Already a tombstone; keep it around a while so a late device sees it.
        if (now - prev.u < TOMBSTONE_TTL_MS) nextEntries[id] = prev;
        continue;
      }
      changes.push({ id, doc: { v: spec.version, u: now, deletedAt: now, d: null } });
      nextEntries[id] = { h: TOMB, u: now };
    }

    // A device-only record the snapshot knows reached the account under an
    // older build, so it may be another device's copy. Its tombstone was
    // written above; the local copy goes too, and the mirror that owns this
    // device's calendars puts its own back, unsynced, on its next run.
    const legacy = deviceOnly
      ? all.filter((r) => deviceOnly(r) && entries[r.id] && entries[r.id].h !== TOMB)
      : [];

    if (changes.length === 0) {
      rt.snapshot = { uid: session.uid, entries: nextEntries };
      this.setStatus(rt, { state: 'idle', pending: 0, lastSyncedAt: rt.status.lastSyncedAt ?? now });
      return;
    }

    this.setStatus(rt, { state: 'syncing', pending: changes.length });
    try {
      await session.backend.writeBatch(session.uid, spec.name, changes);
    } catch {
      this.setStatus(rt, { state: 'offline' });
      rt.dirty = true;
      return;
    }
    if (this.session !== session) return;
    rt.snapshot = { uid: session.uid, entries: nextEntries };
    await saveStore(this.snap(spec.name), rt.snapshot);
    // The tombstone's own echo may have removed them already.
    const present = new Set(rt.attached.get().map((r) => r.id));
    const stale = legacy.filter((r) => present.has(r.id));
    if (stale.length) {
      const gone = new Set(stale.map((r) => r.id));
      rt.attached.apply((prev) => prev.filter((r) => !gone.has(r.id)));
      for (const r of stale) rt.attached.onRemoteDelete?.(r);
    }
    this.setStatus(rt, { state: 'idle', pending: 0, lastSyncedAt: this.now() });
    if (rt.dirty) void this.push(rt);
  }

  // ── inbound ───────────────────────────────────────────────────────────────

  private mergeRemote(rt: StoreRuntime, changes: SyncChange[]): void {
    if (!rt.snapshot || changes.length === 0) {
      if (rt.snapshot && rt.status.state === 'syncing') this.setStatus(rt, { state: 'idle', lastSyncedAt: this.now() });
      return;
    }
    const { spec } = rt.attached;
    const entries = rt.snapshot.entries;
    const current = rt.attached.get();
    const byId = new Map(current.map((r) => [r.id, r]));
    const upserts: { record: { id: string }; previous?: { id: string } }[] = [];
    const deletes: { id: string }[] = [];
    // Before the first delivery is merged, a record with no snapshot entry has
    // no local change to protect. After it, one is simply not acknowledged yet.
    const serverWinsUnknown = !rt.primed;
    let strayDeviceOnly = false;

    for (const { id, doc } of changes) {
      if (doc.v > spec.version) {
        // Another device runs a newer build. Refuse to apply or push this store
        // until this one is updated — the same rule persistentStore applies to
        // a blob newer than the build.
        this.setStatus(rt, { state: 'needsUpdate' });
        return;
      }
      const local = byId.get(id);
      const snap = entries[id];
      if (doc.deletedAt !== null) {
        if (!local) {
          entries[id] = { h: TOMB, u: doc.u };
          continue;
        }
        // A local change not yet pushed outlives a remote delete: the next
        // push resurrects it, the same "last pusher wins" rule as edits.
        const changedLocally = snap ? snap.h !== hashValue(strip(local, spec.localOnly)) : !serverWinsUnknown;
        if (changedLocally) continue;
        deletes.push(local);
        entries[id] = { h: TOMB, u: doc.u };
        continue;
      }
      if (!doc.d) continue;
      const remoteHash = hashValue(doc.d);
      if (spec.deviceOnly?.(doc.d as unknown as { id: string })) {
        // Never applied. Recording it makes the next push tombstone it.
        if (snap?.h !== TOMB) entries[id] = { h: remoteHash, u: doc.u };
        strayDeviceOnly = true;
        continue;
      }
      if (snap && snap.u >= doc.u && snap.h === remoteHash) continue; // nothing new
      if (local) {
        const localHash = hashValue(strip(local, spec.localOnly));
        if (localHash === remoteHash) {
          // Same content on both sides (our own write coming back, or the
          // same record created on both devices): only the clock moves.
          entries[id] = { h: remoteHash, u: doc.u };
          continue;
        }
        // A local change that has not been pushed yet stays: it goes up on
        // the next push and the other device gets it (last pusher wins). What
        // the person can see on this phone is never silently replaced.
        if (snap ? snap.h !== localHash : !serverWinsUnknown) continue;
      }
      const kept: Record<string, unknown> = {};
      for (const k of spec.localOnly ?? []) if (local && k in local) kept[k] = (local as Record<string, unknown>)[k];
      const merged = { ...doc.d, ...kept, id } as { id: string };
      upserts.push({ record: merged, previous: local });
      entries[id] = { h: remoteHash, u: doc.u };
    }

    if (strayDeviceOnly) this.localChanged(spec.name);

    if (upserts.length === 0 && deletes.length === 0) {
      if (rt.status.state === 'syncing') this.setStatus(rt, { state: 'idle', lastSyncedAt: this.now() });
      return;
    }
    const upsertIds = new Map(upserts.map((u) => [u.record.id, u.record]));
    const deleteIds = new Set(deletes.map((d) => d.id));
    // Snapshot first (done above), then state — so the provider's persist →
    // localChanged → diff sees nothing to push.
    rt.attached.apply((prev) => {
      const kept = prev.filter((r) => !deleteIds.has(r.id)).map((r) => upsertIds.get(r.id) ?? r);
      const existing = new Set(prev.map((r) => r.id));
      const added = upserts.filter((u) => !existing.has(u.record.id)).map((u) => u.record);
      return [...kept, ...added];
    });
    for (const u of upserts) rt.attached.onRemoteUpsert?.(u.record, u.previous);
    for (const d of deletes) rt.attached.onRemoteDelete?.(d);
    void saveStore(this.snap(spec.name), rt.snapshot);
    this.setStatus(rt, { state: 'idle', lastSyncedAt: this.now() });
  }
}

/** The app's engine. Tests build their own. */
export const syncEngine = new SyncEngine();
