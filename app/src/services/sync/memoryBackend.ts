import type { SyncBackend, SyncChange } from './types';

/**
 * An in-memory SyncBackend: a Map per `users/{uid}/{store}` with subscribers.
 * Two engines sharing one MemoryBackend are two devices on one account, which
 * is exactly the situation the engine tests need.
 *
 * Delivery is synchronous, so a test that wants to model latency can hold the
 * `paused` flag and `flush()`.
 */
export class MemoryBackend implements SyncBackend {
  private data = new Map<string, Map<string, SyncChange['doc']>>();
  private subs = new Map<string, Set<(changes: SyncChange[], fromServer: boolean) => void>>();
  /** Every write, in order, for assertions. */
  readonly writes: { uid: string; store: string; changes: SyncChange[] }[] = [];
  readonly users = new Map<string, Record<string, unknown>>();

  private key(uid: string, store: string): string {
    return `${uid}/${store}`;
  }

  async writeBatch(uid: string, store: string, changes: SyncChange[]): Promise<void> {
    this.writes.push({ uid, store, changes });
    const k = this.key(uid, store);
    const col = this.data.get(k) ?? new Map();
    for (const c of changes) col.set(c.id, c.doc);
    this.data.set(k, col);
    for (const fn of this.subs.get(k) ?? []) fn(changes, true);
  }

  subscribe(
    uid: string,
    store: string,
    onChanges: (changes: SyncChange[], fromServer: boolean) => void,
  ): () => void {
    const k = this.key(uid, store);
    const set = this.subs.get(k) ?? new Set();
    set.add(onChanges);
    this.subs.set(k, set);
    // Initial contents, like Firestore's first snapshot (empty is still a snapshot).
    const col = this.data.get(k) ?? new Map();
    onChanges([...col.entries()].map(([id, doc]) => ({ id, doc })), true);
    return () => {
      set.delete(onChanges);
    };
  }

  async deleteAccount(uid: string, stores: string[]): Promise<void> {
    for (const s of stores) this.data.delete(this.key(uid, s));
    this.users.delete(uid);
  }

  async touchUser(uid: string, fields: Record<string, unknown>): Promise<void> {
    this.users.set(uid, { ...(this.users.get(uid) ?? {}), ...fields });
  }

  /** Test helper: what is stored for a record. */
  read(uid: string, store: string, id: string): SyncChange['doc'] | undefined {
    return this.data.get(this.key(uid, store))?.get(id);
  }

  count(uid: string, store: string): number {
    return this.data.get(this.key(uid, store))?.size ?? 0;
  }
}
