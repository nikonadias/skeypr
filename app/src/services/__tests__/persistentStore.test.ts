import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  __resetPersistentStore,
  envelope,
  isFrozen,
  isObjectArray,
  loadStore,
  persist,
  saveStore,
  type StoreSpec,
} from '@/services/persistentStore';

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

interface Row {
  id: string;
}

const SPEC: StoreSpec<Row[]> = {
  key: 'skeypr_test_rows',
  fallback: [],
  version: 1,
  migrations: [(d) => d],
  validate: isObjectArray,
};

const REAL_DATA: Row[] = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

beforeEach(async () => {
  await AsyncStorage.clear();
  __resetPersistentStore();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('absent vs unreadable', () => {
  it('treats a missing key as absent and writable', async () => {
    const r = await loadStore(SPEC);
    expect(r.status).toBe('absent');
    expect(r.writable).toBe(true);
    expect(r.value).toEqual([]);
    expect(isFrozen(SPEC.key)).toBe(false);
  });

  it('round-trips a saved store', async () => {
    await saveStore(SPEC, REAL_DATA);
    const r = await loadStore(SPEC);
    expect(r.status).toBe('ok');
    expect(r.value).toEqual(REAL_DATA);
  });

  it('reads a legacy bare-array blob and reports it as migrated', async () => {
    await AsyncStorage.setItem(SPEC.key, JSON.stringify(REAL_DATA));
    const r = await loadStore(SPEC);
    expect(r.value).toEqual(REAL_DATA);
    expect(r.status).toBe('migrated');
    expect(r.writable).toBe(true);
  });
});

describe('the regression: a failed read must never erase the store', () => {
  it('marks corrupt JSON unreadable instead of returning the empty fallback as if real', async () => {
    await AsyncStorage.setItem(SPEC.key, '{"id":"a",{{{ truncated');
    const r = await loadStore(SPEC);
    expect(r.status).toBe('unreadable');
    expect(r.writable).toBe(false);
    expect(isFrozen(SPEC.key)).toBe(true);
  });

  it('quarantines the raw bytes so the data can be recovered', async () => {
    const raw = '{"id":"a",{{{ truncated';
    await AsyncStorage.setItem(SPEC.key, raw);
    const r = await loadStore(SPEC);
    expect(r.quarantineKey).toBeDefined();
    await expect(AsyncStorage.getItem(r.quarantineKey as string)).resolves.toBe(raw);
  });

  it('DROPS writes to a frozen store — this is the bug that deleted the CRM', async () => {
    const raw = 'not json at all';
    await AsyncStorage.setItem(SPEC.key, raw);
    await loadStore(SPEC);

    // The provider renders with the empty fallback and a state change fires.
    persist(SPEC.key, []);
    await Promise.resolve();

    // Under the old code this overwrote the real data with "[]".
    await expect(AsyncStorage.getItem(SPEC.key)).resolves.toBe(raw);
  });

  it('allows writes again once the store loads cleanly', async () => {
    await AsyncStorage.setItem(SPEC.key, 'garbage');
    await loadStore(SPEC);
    expect(isFrozen(SPEC.key)).toBe(true);

    await AsyncStorage.setItem(SPEC.key, envelope(1, REAL_DATA));
    await loadStore(SPEC);
    expect(isFrozen(SPEC.key)).toBe(false);
  });

  it('freezes when the shape is wrong rather than silently dropping to fallback', async () => {
    await AsyncStorage.setItem(SPEC.key, JSON.stringify({ notAnArray: true }));
    const r = await loadStore(SPEC);
    expect(r.status).toBe('unreadable');
    expect(r.writable).toBe(false);
  });

  it('freezes when the stored version is newer than this build', async () => {
    await AsyncStorage.setItem(SPEC.key, envelope(99, REAL_DATA));
    const r = await loadStore(SPEC);
    expect(r.status).toBe('unreadable');
    expect(r.writable).toBe(false);
  });

  it('freezes when a migration throws instead of losing the data', async () => {
    const throwing: StoreSpec<Row[]> = {
      ...SPEC,
      version: 2,
      migrations: [
        (d) => d,
        () => {
          throw new Error('bad migration');
        },
      ],
    };
    await AsyncStorage.setItem(SPEC.key, envelope(1, REAL_DATA));
    const r = await loadStore(throwing);
    expect(r.status).toBe('unreadable');
    expect(r.writable).toBe(false);
  });
});

describe('migrations', () => {
  it('applies each step in order from the stored version to the current one', async () => {
    const spec: StoreSpec<Row[]> = {
      key: 'skeypr_test_migrate',
      fallback: [],
      version: 2,
      migrations: [
        (d) => (d as Row[]).map((r) => ({ ...r, id: `${r.id}1` })),
        (d) => (d as Row[]).map((r) => ({ ...r, id: `${r.id}2` })),
      ],
      validate: isObjectArray,
    };
    await AsyncStorage.setItem(spec.key, JSON.stringify([{ id: 'x' }]));
    const r = await loadStore(spec);
    expect(r.value).toEqual([{ id: 'x12' }]);
  });

  it('does not re-run migrations on an already-current blob', async () => {
    const migrate = jest.fn((d: unknown) => d);
    const spec: StoreSpec<Row[]> = {
      key: 'skeypr_test_current',
      fallback: [],
      version: 1,
      migrations: [migrate],
      validate: isObjectArray,
    };
    await saveStore(spec, REAL_DATA);
    await loadStore(spec);
    expect(migrate).not.toHaveBeenCalled();
  });
});
