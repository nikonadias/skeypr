/**
 * The sync engine, exercised as two devices on one account sharing an
 * in-memory backend. What is pinned: diffs become writes, deletes become
 * tombstones, device-only fields never leave and are kept on merge, an echo
 * never re-pushes, last writer wins, a newer schema parks the store, a frozen
 * store is untouched, and sign-out forgets the snapshots.
 */
import { MemoryBackend } from '../memoryBackend';
import { SyncEngine } from '../syncEngine';
import type { SyncSpec } from '../types';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

interface Rec {
  id: string;
  title: string;
  notificationId?: string;
}

const SPEC: SyncSpec<Rec> = { name: 'things', key: 'skeypr_things', version: 1, localOnly: ['notificationId'] };

let clock = 1_000_000;
const tick = (ms = 1000) => {
  clock += ms;
  return clock;
};

/** A provider stand-in: state, the engine hooks, and a way to mutate. */
function device(engine: SyncEngine, spec: SyncSpec<Rec> = SPEC) {
  const state = { records: [] as Rec[] };
  const events: string[] = [];
  const detach = engine.attach(spec, {
    get: () => state.records,
    apply: (fn) => {
      state.records = fn(state.records);
    },
    onRemoteUpsert: (r) => events.push(`upsert:${r.id}`),
    onRemoteDelete: (r) => events.push(`delete:${r.id}`),
  });
  return {
    state,
    events,
    detach,
    set(records: Rec[]) {
      state.records = records;
      engine.localChanged(spec.name);
    },
  };
}

// Each engine is a device: its own snapshot storage, even though every
// engine in this file shares one AsyncStorage mock.
let deviceNo = 0;
function engine(opts: { frozen?: boolean } = {}) {
  deviceNo += 1;
  return new SyncEngine({
    now: () => clock,
    debounceMs: 0,
    frozen: () => opts.frozen ?? false,
    appVersion: 'test',
    snapshotPrefix: `device${deviceNo}_sync_`,
  });
}

const flush = async (...engines: SyncEngine[]) => {
  for (const e of engines) await e.flush();
  await new Promise((r) => setTimeout(r, 0));
  for (const e of engines) await e.flush();
};

describe('outbound', () => {
  it('pushes new and changed records with a fresh clock, and nothing when nothing changed', async () => {
    const be = new MemoryBackend();
    const a = engine();
    const dev = device(a);
    await a.setUser({ uid: 'u1', backend: be });
    dev.set([{ id: 'r1', title: 'Dentist', notificationId: 'n-local' }]);
    await flush(a);

    expect(be.count('u1', 'things')).toBe(1);
    const stored = be.read('u1', 'things', 'r1')!;
    expect(stored).toMatchObject({ v: 1, u: clock, deletedAt: null, d: { id: 'r1', title: 'Dentist' } });
    // Device-only fields never leave.
    expect(stored.d).not.toHaveProperty('notificationId');

    const writesBefore = be.writes.length;
    dev.set([{ id: 'r1', title: 'Dentist', notificationId: 'n-other' }]); // only a local field changed
    await flush(a);
    expect(be.writes.length).toBe(writesBefore);

    tick();
    dev.set([{ id: 'r1', title: 'Dentist at 3' }]);
    await flush(a);
    expect(be.read('u1', 'things', 'r1')).toMatchObject({ u: clock, d: { title: 'Dentist at 3' } });
    expect(a.getStatus()).toMatchObject({ state: 'idle', pending: 0 });
  });

  it('a record that disappears locally becomes a tombstone, once', async () => {
    const be = new MemoryBackend();
    const a = engine();
    const dev = device(a);
    await a.setUser({ uid: 'u1', backend: be });
    dev.set([{ id: 'r1', title: 'x' }, { id: 'r2', title: 'y' }]);
    await flush(a);
    tick();
    dev.set([{ id: 'r2', title: 'y' }]);
    await flush(a);
    expect(be.read('u1', 'things', 'r1')).toMatchObject({ deletedAt: clock, d: null });
    const writes = be.writes.length;
    tick();
    dev.set([{ id: 'r2', title: 'y' }]);
    await flush(a);
    expect(be.writes.length).toBe(writes);
  });

  it('does nothing without a session, and leaves a frozen store alone', async () => {
    const be = new MemoryBackend();
    const a = engine();
    const dev = device(a);
    dev.set([{ id: 'r1', title: 'x' }]);
    await flush(a);
    expect(be.count('u1', 'things')).toBe(0);
    expect(a.getStatus().state).toBe('off');

    const f = engine({ frozen: true });
    const fdev = device(f);
    await f.setUser({ uid: 'u1', backend: be });
    fdev.set([{ id: 'r9', title: 'never' }]);
    await flush(f);
    expect(be.count('u1', 'things')).toBe(0);
    expect(f.getStatus().stores.things.state).toBe('frozen');
  });
});

describe('two devices', () => {
  it('a record created on A appears on B, with B keeping its own device-only field', async () => {
    const be = new MemoryBackend();
    const a = engine();
    const b = engine();
    const da = device(a);
    const db = device(b);
    await a.setUser({ uid: 'u1', backend: be });
    await b.setUser({ uid: 'u1', backend: be });

    da.set([{ id: 'r1', title: 'Dentist' }]);
    await flush(a, b);
    expect(db.state.records).toEqual([{ id: 'r1', title: 'Dentist' }]);
    expect(db.events).toEqual(['upsert:r1']);

    // B schedules its own alarm (a local-only field) — that must not go back up.
    const writes = be.writes.length;
    db.set([{ id: 'r1', title: 'Dentist', notificationId: 'n-b' }]);
    await flush(b, a);
    expect(be.writes.length).toBe(writes);

    // A renames it; B gets the rename and keeps its alarm id.
    tick();
    da.set([{ id: 'r1', title: 'Dentist at 3' }]);
    await flush(a, b);
    expect(db.state.records).toEqual([{ id: 'r1', title: 'Dentist at 3', notificationId: 'n-b' }]);
  });

  it('a delete on B removes it on A and cancels through the hook', async () => {
    const be = new MemoryBackend();
    const a = engine();
    const b = engine();
    const da = device(a);
    const db = device(b);
    await a.setUser({ uid: 'u1', backend: be });
    await b.setUser({ uid: 'u1', backend: be });
    da.set([{ id: 'r1', title: 'x' }]);
    await flush(a, b);
    tick();
    db.set([]);
    await flush(b, a);
    expect(da.state.records).toEqual([]);
    expect(da.events).toContain('delete:r1');
  });

  it('first sign-in with data on both sides is a union', async () => {
    const be = new MemoryBackend();
    const a = engine();
    const da = device(a);
    da.state.records = [{ id: 'a1', title: 'from A' }];
    await a.setUser({ uid: 'u1', backend: be });
    await flush(a);

    const b = engine();
    const db = device(b);
    db.state.records = [{ id: 'b1', title: 'from B' }];
    await b.setUser({ uid: 'u1', backend: be });
    await flush(b, a);

    expect(db.state.records.map((r) => r.id).sort()).toEqual(['a1', 'b1']);
    expect(da.state.records.map((r) => r.id).sort()).toEqual(['a1', 'b1']);
  });

  it('when both edit the same record, the newer stamp wins everywhere', async () => {
    const be = new MemoryBackend();
    const a = engine();
    const b = engine();
    const da = device(a);
    const db = device(b);
    await a.setUser({ uid: 'u1', backend: be });
    await b.setUser({ uid: 'u1', backend: be });
    da.set([{ id: 'r1', title: 'v0' }]);
    await flush(a, b);

    tick();
    da.set([{ id: 'r1', title: 'older edit' }]);
    await flush(a);
    tick();
    db.set([{ id: 'r1', title: 'newer edit' }]);
    await flush(b, a);
    expect(da.state.records[0].title).toBe('newer edit');
    expect(db.state.records[0].title).toBe('newer edit');
  });

  it('a document from a newer build parks the store instead of applying it', async () => {
    const be = new MemoryBackend();
    const future = engine();
    const df = device(future, { ...SPEC, version: 2 });
    await future.setUser({ uid: 'u1', backend: be });
    df.set([{ id: 'r1', title: 'from the future' }]);
    await flush(future);

    const old = engine();
    const dold = device(old);
    await old.setUser({ uid: 'u1', backend: be });
    await flush(old);
    expect(dold.state.records).toEqual([]);
    expect(old.getStatus().stores.things.state).toBe('needsUpdate');

    // And it will not push over the newer data either.
    dold.set([{ id: 'r1', title: 'stale overwrite' }]);
    await flush(old);
    expect(be.read('u1', 'things', 'r1')).toMatchObject({ d: { title: 'from the future' } });
  });
});

describe('sessions', () => {
  it('sign-out tears down and a different account starts from a clean snapshot', async () => {
    const be = new MemoryBackend();
    const a = engine();
    const da = device(a);
    await a.setUser({ uid: 'u1', backend: be });
    da.set([{ id: 'r1', title: 'mine' }]);
    await flush(a);

    await a.setUser(null);
    await a.purgeSnapshots();
    expect(a.getStatus().state).toBe('off');

    // Same device, another account: the local record is uploaded to the new
    // account (it is that person's data on that phone), nothing leaks between them.
    await a.setUser({ uid: 'u2', backend: be });
    await flush(a);
    expect(be.count('u2', 'things')).toBe(1);
    expect(be.count('u1', 'things')).toBe(1);
  });

  it('account purge deletes everything upstream and forgets the snapshots', async () => {
    const be = new MemoryBackend();
    const a = engine();
    const da = device(a);
    await a.setUser({ uid: 'u1', backend: be });
    da.set([{ id: 'r1', title: 'mine' }]);
    await flush(a);
    await a.purgeAccount('u1');
    expect(be.count('u1', 'things')).toBe(0);
  });
});
