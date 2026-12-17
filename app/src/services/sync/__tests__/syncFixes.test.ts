/**
 * Regressions from the sync and calendar pass: mirrored events stay on their
 * device, the same account returning does not undo other devices, a second
 * account is asked before anything uploads, and the real Firestore serializer
 * accepts a record with an undefined field.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { firebaseApp } from '@/services/firebase';

import { OWNER_KEY, openAccount } from '../accountGate';
import { createFirestoreBackend } from '../firestoreBackend';
import { MemoryBackend } from '../memoryBackend';
import { isMirroredEvent, MIRRORED_EVENT_PREFIXES, SYNC } from '../specs';
import { SyncEngine } from '../syncEngine';
import type { SyncSpec } from '../types';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@/services/firebase', () => {
  const { initializeApp } = jest.requireActual('@firebase/app');
  const app = initializeApp({ apiKey: 'x', projectId: 'skeypr-test', appId: 'x' }, 'sync-fixes');
  return { firebaseApp: () => app };
});
// The real serializer runs inside batch.set; only the network step is cut.
jest.mock('@firebase/firestore', () => {
  const real = jest.requireActual('@firebase/firestore');
  return {
    ...real,
    writeBatch: (db: unknown) => {
      const batch = real.writeBatch(db);
      batch.commit = async () => undefined;
      return batch;
    },
  };
});

interface Rec {
  id: string;
  title: string;
  externalId?: string;
}
const SPEC: SyncSpec<Rec> = { name: 'things', key: 'k_things', version: 1, deviceOnly: isMirroredEvent };

let clock = 1_000_000;
let deviceNo = 0;
function engine() {
  deviceNo += 1;
  return new SyncEngine({ now: () => clock, debounceMs: 0, frozen: () => false, appVersion: 'test', snapshotPrefix: `fix${deviceNo}_sync_` });
}
function device(e: SyncEngine, empty: Rec[] = []) {
  const state = { records: [...empty] };
  const deleted: string[] = [];
  e.attach(SPEC, {
    get: () => state.records,
    apply: (fn) => {
      state.records = fn(state.records);
    },
    empty: () => empty,
    onRemoteDelete: (r) => deleted.push(r.id),
  });
  return {
    state,
    deleted,
    set(records: Rec[]) {
      state.records = records;
      e.localChanged(SPEC.name);
    },
  };
}
const flush = async (...engines: SyncEngine[]) => {
  for (let i = 0; i < 3; i++) {
    for (const e of engines) await e.flush();
    await new Promise((r) => setTimeout(r, 0));
  }
};

describe('mirrored events stay on their device', () => {
  it('the prefixes match the ones the mirrors write', () => {
    expect(MIRRORED_EVENT_PREFIXES).toEqual(['ek:', 'gcal:', 'outlook:', 'notion:', 'whoop:', 'health:']);
    expect(SYNC.events.deviceOnly).toBe(isMirroredEvent);
    expect(isMirroredEvent({ externalId: 'some-ics-uid@example.com' })).toBe(false);
    expect(isMirroredEvent({})).toBe(false);
  });

  it('are never pushed, so two devices cannot delete each other', async () => {
    const be = new MemoryBackend();
    const a = engine();
    const b = engine();
    const da = device(a);
    const db = device(b);
    await a.setUser({ uid: 'u', backend: be });
    await b.setUser({ uid: 'u', backend: be });
    da.set([{ id: 'm1', title: 'Mirror', externalId: 'gcal:c|e' }, { id: 'r1', title: 'Mine' }]);
    await flush(a, b);
    expect(be.read('u', 'things', 'm1')).toBeUndefined();
    expect(db.state.records.map((r) => r.id)).toEqual(['r1']);
    expect(da.state.records.map((r) => r.id).sort()).toEqual(['m1', 'r1']);
  });

  it('do not count against the cap', async () => {
    const be = new MemoryBackend();
    const a = engine();
    const da = device(a);
    await a.setUser({ uid: 'u', backend: be });
    const mirrors = Array.from({ length: 5001 }, (_, i) => ({ id: `m${i}`, title: 'M', externalId: `ek:c:${i}:0` }));
    da.set([...mirrors, { id: 'r1', title: 'Mine' }]);
    await flush(a);
    expect(a.getStatus().stores.things.state).toBe('idle');
    expect(be.count('u', 'things')).toBe(1);
  });

  it('a copy left in the cloud by an older build is tombstoned and never applied', async () => {
    const be = new MemoryBackend();
    await be.writeBatch('u', 'things', [{ id: 'old', doc: { v: 1, u: 5, deletedAt: null, d: { id: 'old', title: 'Theirs', externalId: 'ek:c:e:1' } } }]);
    const a = engine();
    const da = device(a);
    await a.setUser({ uid: 'u', backend: be });
    await flush(a);
    expect(da.state.records).toEqual([]);
    expect(be.read('u', 'things', 'old')).toMatchObject({ d: null });
  });

  it('a record an older build synced is tombstoned and dropped locally, once the write lands', async () => {
    const be = new MemoryBackend();
    const a = engine();
    const legacySpec: SyncSpec<Rec> = { name: 'things', key: 'k_things', version: 1 };
    const state = { records: [{ id: 'm1', title: 'M', externalId: 'ek:c:e:1' }] as Rec[] };
    const detach = a.attach(legacySpec, { get: () => state.records, apply: (fn) => { state.records = fn(state.records); } });
    await a.setUser({ uid: 'u', backend: be });
    await flush(a);
    expect(be.read('u', 'things', 'm1')).toMatchObject({ deletedAt: null });
    detach();

    const da = device(a);
    da.state.records = state.records;
    clock += 1000;
    await a.setUser(null);
    await a.setUser({ uid: 'u', backend: be });
    await flush(a);
    expect(be.read('u', 'things', 'm1')).toMatchObject({ d: null });
    expect(da.state.records).toEqual([]);
    expect(da.deleted).toEqual(['m1']);
  });
});

describe('the same account coming back', () => {
  async function twoDevices() {
    const be = new MemoryBackend();
    const a = engine();
    const b = engine();
    const da = device(a);
    const db = device(b);
    await a.setUser({ uid: 'u', backend: be });
    await b.setUser({ uid: 'u', backend: be });
    da.set([{ id: 'r1', title: 'One' }, { id: 'r2', title: 'Two' }]);
    await flush(a, b);
    return { be, a, b, da, db };
  }

  it('keeps a remote delete and a remote edit, with the snapshot kept across sign out', async () => {
    const { be, a, b, da, db } = await twoDevices();
    await a.setUser(null);
    clock += 1000;
    db.set([{ id: 'r2', title: 'Two edited' }]);
    await flush(b);
    await a.setUser({ uid: 'u', backend: be });
    await flush(a, b);
    expect(da.state.records).toEqual([{ id: 'r2', title: 'Two edited' }]);
    expect(db.state.records).toEqual([{ id: 'r2', title: 'Two edited' }]);
    expect(be.read('u', 'things', 'r1')).toMatchObject({ d: null });
  });

  it('with no snapshot at all, the server still wins for an id both sides hold', async () => {
    const { be, a, b, da, db } = await twoDevices();
    await a.setUser(null);
    await a.purgeSnapshots();
    clock += 1000;
    db.set([{ id: 'r2', title: 'Two edited' }]);
    await flush(b);
    await a.setUser({ uid: 'u', backend: be });
    await flush(a, b);
    expect(da.state.records).toEqual([{ id: 'r2', title: 'Two edited' }]);
    expect(db.state.records).toEqual([{ id: 'r2', title: 'Two edited' }]);
  });

  it('a local edit made while signed out still goes up', async () => {
    const { be, a, da } = await twoDevices();
    await a.setUser(null);
    clock += 1000;
    da.state.records = [{ id: 'r1', title: 'Offline edit' }, { id: 'r2', title: 'Two' }];
    await a.setUser({ uid: 'u', backend: be });
    await flush(a);
    expect(be.read('u', 'things', 'r1')).toMatchObject({ d: { title: 'Offline edit' } });
  });
});

describe('a second account on this device', () => {
  beforeEach(() => AsyncStorage.clear());
  const current = () => true;

  it('is asked, and keep uploads', async () => {
    await AsyncStorage.setItem(OWNER_KEY, 'alice');
    const be = new MemoryBackend();
    const a = engine();
    const da = device(a);
    da.state.records = [{ id: 'r1', title: 'Alice' }];
    const ask = jest.fn(async () => 'keep' as const);
    const open = await openAccount('bob', { waitForStores: async () => undefined, hasLocalData: () => a.hasLocalData(), discardLocal: () => a.discardLocal(), purgeSnapshots: async () => undefined }, ask, current);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(open).toBe(true);
    await a.setUser({ uid: 'bob', backend: be });
    await flush(a);
    expect(be.count('bob', 'things')).toBe(1);
    expect(await AsyncStorage.getItem(OWNER_KEY)).toBe('bob');
  });

  it('discard empties the stores back to their defaults, cancels through the hook and uploads nothing', async () => {
    await AsyncStorage.setItem(OWNER_KEY, 'alice');
    const be = new MemoryBackend();
    const a = engine();
    const seeded = [{ id: 'd1', title: 'Default' }];
    const da = device(a, seeded);
    da.state.records = [...seeded, { id: 'r1', title: 'Alice' }];
    await openAccount('bob', { waitForStores: async () => undefined, hasLocalData: () => a.hasLocalData(), discardLocal: () => a.discardLocal(), purgeSnapshots: async () => undefined }, async () => 'discard', current);
    expect(da.state.records).toEqual(seeded);
    expect(da.deleted).toEqual(['r1']);
    await a.setUser({ uid: 'bob', backend: be });
    await flush(a);
    expect(be.read('bob', 'things', 'r1')).toBeUndefined();
  });

  it('discard forgets the old snapshots, so the old owner coming back deletes nothing', async () => {
    await AsyncStorage.setItem(OWNER_KEY, 'alice');
    const gate = { waitForStores: async () => undefined, hasLocalData: () => true, discardLocal: jest.fn(), purgeSnapshots: jest.fn(async () => undefined) };
    await openAccount('bob', gate, async () => 'discard' as const, current);
    expect(gate.discardLocal).toHaveBeenCalledTimes(1);
    expect(gate.purgeSnapshots).toHaveBeenCalledTimes(1);
  });

  it('asks nothing for the same account, a first account, or an empty device', async () => {
    const gate = { waitForStores: async () => undefined, hasLocalData: () => true, discardLocal: jest.fn(), purgeSnapshots: jest.fn(async () => undefined) };
    const ask = jest.fn(async () => 'keep' as const);
    expect(await openAccount('alice', gate, ask, current)).toBe(true);
    expect(await AsyncStorage.getItem(OWNER_KEY)).toBe('alice');
    expect(await openAccount('alice', gate, ask, current)).toBe(true);
    expect(await openAccount('bob', { ...gate, hasLocalData: () => false }, ask, current)).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it('drops the answer when the person signed out while it was open, and asks again next time', async () => {
    await AsyncStorage.setItem(OWNER_KEY, 'alice');
    let live = true;
    const gate = { waitForStores: async () => undefined, hasLocalData: () => true, discardLocal: jest.fn(), purgeSnapshots: jest.fn(async () => undefined) };
    const open = await openAccount('bob', gate, async () => { live = false; return 'discard'; }, () => live);
    expect(open).toBe(false);
    expect(gate.discardLocal).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(OWNER_KEY)).toBe('alice');
  });
});

describe('the real Firestore serializer', () => {
  it('accepts a record with an undefined field', async () => {
    expect(firebaseApp()).toBeTruthy();
    const be = createFirestoreBackend()!;
    await expect(
      be.writeBatch('u', 'events', [{ id: 'e1', doc: { v: 1, u: 1, deletedAt: null, d: { id: 'e1', title: 'x', elementId: undefined, nested: { a: undefined } } } }]),
    ).resolves.toBeUndefined();
  });
});
