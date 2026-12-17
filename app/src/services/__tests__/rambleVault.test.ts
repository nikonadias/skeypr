// @ts-nocheck: a node test reading sources; the app's tsconfig carries no node types.
import fs from 'node:fs';
import path from 'node:path';

import { deleteVaulted, listVaulted, moveIntoVault, moveOutOfVault, wipeVault, writeInVault } from '@/services/rambleVault';
import { featureOn } from '@/lib/releaseChannel';
import { translate } from '@/lib/translations';
import { destroyVault, isUnlocked, lock, moveToVault, readFromVault, setupVault, unlock } from '@/services/vault';

const mockKeychain = new Map<string, string>();
const mockFiles = new Map<string, string>();
const mockFail = { write: false, readBack: false, encrypt: false, verify: false, memoMissing: false };

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'this-device',
  getItemAsync: jest.fn(async (k: string) => mockKeychain.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockKeychain.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockKeychain.delete(k)),
}));
jest.mock('expo-crypto', () => ({
  getRandomBytes: (n: number) => Uint8Array.from({ length: n }, () => Math.floor(Math.random() * 256)),
}));
jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  documentDirectory: 'file:///docs/',
  deleteAsync: jest.fn(async () => undefined),
  getInfoAsync: jest.fn(async () => ({ exists: !mockFail.memoMissing })),
  copyAsync: jest.fn(),
  makeDirectoryAsync: jest.fn(),
  readDirectoryAsync: jest.fn(async () => []),
}));
jest.mock('../../../modules/skeypr-vault-file', () => ({
  __esModule: true,
  vaultFileSupported: true,
  default: {
    sealString: jest.fn(async (text: string, key: string) => Buffer.from(`${key}:${text}`).toString('base64')),
    openString: jest.fn(async (sealed: string, key: string) => {
      const raw = Buffer.from(sealed, 'base64').toString();
      if (!raw.startsWith(`${key}:`)) throw new Error('authentication failed');
      return raw.slice(key.length + 1);
    }),
    writeText: jest.fn(async (name: string, text: string) => {
      if (mockFail.write) throw new Error('disk full');
      mockFiles.set(name, text);
    }),
    readText: jest.fn(async (name: string) => {
      if (mockFail.readBack) return 'a torn write';
      const v = mockFiles.get(name);
      if (v === undefined) throw new Error('missing');
      return v;
    }),
    encryptFile: jest.fn(async (_uri: string, name: string) => {
      if (mockFail.encrypt) throw new Error('no space');
      mockFiles.set(name, 'audio');
    }),
    verifyFile: jest.fn(async () => !mockFail.verify),
    decryptFile: jest.fn(async () => undefined),
    remove: jest.fn(async (name: string) => void mockFiles.delete(name)),
    list: jest.fn(async () => [...mockFiles.keys()]),
    wipe: jest.fn(async () => void mockFiles.clear()),
  },
}));

const entry = (over = {}) => ({ id: 'e1', at: '2026-11-01T10:00:00.000Z', kind: 'note', content: 'a private thought', rambleId: 'r1', ...over });
const voice = entry({ id: 'e2', kind: 'voice', audio: { file: 'memo1.wav', ms: 1000 } });

beforeEach(async () => {
  mockKeychain.clear();
  mockFiles.clear();
  Object.keys(mockFail).forEach((k) => (mockFail[k] = false));
  lock();
  await setupVault('123456');
});

describe('the Vault key store', () => {
  it('opens only with the right PIN', async () => {
    lock();
    expect(await unlock('000000')).toBe(false);
    expect(isUnlocked()).toBe(false);
    expect(await unlock('123456')).toBe(true);
  });

  it('holds real ciphertext, keeps a value, and says nothing while locked', async () => {
    await moveToVault('k', 'secret value');
    expect([...mockKeychain.values()].join()).not.toContain('secret value');
    expect(await readFromVault('k')).toBe('secret value');
    lock();
    expect(await readFromVault('k')).toBeNull();
  });
});

describe('moving a ramble in', () => {
  it('answers true only once the copy reads back, and carries no sync ids', async () => {
    expect(await moveIntoVault('Trip', [entry(), voice])).toBe(true);
    const [item] = await listVaulted();
    expect(item.title).toBe('Trip');
    expect(item.entries).toHaveLength(2);
    expect(JSON.stringify(item)).not.toContain('rambleId');
    expect(mockFiles.has('a_memo1.wav.enc')).toBe(true);
  });

  it.each(['write', 'readBack', 'encrypt', 'verify'])('reports failure and leaves nothing behind when %s fails', async (step) => {
    mockFail[step] = true;
    expect(await moveIntoVault('Trip', [voice])).toBe(false);
    mockFail[step] = false;
    expect([...mockFiles.keys()].filter((n) => n.startsWith('r_') || n.startsWith('a_'))).toEqual([]);
  });

  it('refuses while locked, so the caller keeps the original', async () => {
    lock();
    expect(await moveIntoVault('Trip', [entry()])).toBe(false);
  });

  it('keeps the words when a recording is on another phone', async () => {
    mockFail.memoMissing = true;
    expect(await moveIntoVault('Trip', [voice])).toBe(true);
    const [item] = await listVaulted();
    expect(item.entries[0].content).toBe('a private thought');
    expect(item.entries[0].audio).toBeUndefined();
  });

  it('the screen deletes the original only after a true', () => {
    const screen = fs.readFileSync(path.join(__dirname, '../../app/vault.tsx'), 'utf8');
    const moved = screen.indexOf('await moveIntoVault(');
    const guard = screen.indexOf('if (!ok) return Alert.alert', moved);
    expect(moved).toBeGreaterThan(0);
    expect(guard).toBeGreaterThan(moved);
    expect(screen.indexOf('removeRamble(move)')).toBeGreaterThan(guard);
    expect(screen.indexOf('clearRamble(null)')).toBeGreaterThan(guard);
  });
});

describe('moving a ramble back', () => {
  const restored = { key: 'skeypr_journal', id: 'new1' };

  it('keeps the Vault copy until the journal on disk holds it', async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage');
    await moveIntoVault('Trip', [entry()]);
    const [item] = await listVaulted();
    jest.useFakeTimers({ advanceTimers: true });
    await AsyncStorage.removeItem('skeypr_journal');
    const pending = moveOutOfVault(item, () => restored);
    await jest.advanceTimersByTimeAsync(4000);
    expect(await pending).toBe(false);
    jest.useRealTimers();
    expect((await listVaulted()).length).toBe(1);

    await AsyncStorage.setItem('skeypr_journal', '[{"id":"new1"}]');
    expect(await moveOutOfVault(item, () => restored)).toBe(true);
    expect(await listVaulted()).toEqual([]);
  });

  it('keeps the copy when the restore refuses', async () => {
    await moveIntoVault('Trip', [entry()]);
    const [item] = await listVaulted();
    expect(await moveOutOfVault(item, () => null)).toBe(false);
    expect(mockFiles.has(item.file)).toBe(true);
  });
});

describe('inside the Vault', () => {
  it('adds a note to a ramble or starts one', async () => {
    expect(await writeInVault(null, 'Nov 1', 'first')).toBe(true);
    const [item] = await listVaulted();
    expect(await writeInVault(item, 'x', 'second')).toBe(true);
    expect((await listVaulted())[0].entries.map((e) => e.content)).toEqual(['first', 'second']);
  });

  it('deletes with its audio, and a wipe takes everything', async () => {
    await moveIntoVault('Trip', [voice]);
    const [item] = await listVaulted();
    await deleteVaulted(item);
    expect([...mockFiles.keys()].filter((n) => n !== 'k')).toEqual([]);
    await moveIntoVault('Trip', [voice]);
    await wipeVault();
    expect(mockFiles.size).toBe(0);
    expect(mockKeychain.size).toBe(0);
    await destroyVault();
  });
});

describe('leaves every door', () => {
  const src = path.join(__dirname, '../..');
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) return /__tests__|__redteam__/.test(f.name) ? [] : walk(p);
      return /\.tsx?$/.test(f.name) ? [p] : [];
    });

  it('only the Vault screen, erase and the mover touch it. No AI, sync, Connect or export', () => {
    const users = walk(src)
      .filter((p) => /from '@\/services\/(vault|rambleVault)'/.test(fs.readFileSync(p, 'utf8')))
      .map((p) => path.relative(src, p).replace(/\\/g, '/'))
      .sort();
    expect(users).toEqual(['app/account.tsx', 'app/vault.tsx', 'screens/SettingsView.tsx', 'services/rambleVault.ts']);
  });

  it('the native files are excluded from backup with complete protection', () => {
    const swift = fs.readFileSync(path.join(src, '../modules/skeypr-vault-file/ios/SkeyprVaultFileModule.swift'), 'utf8');
    expect(swift).toContain('isExcludedFromBackup = true');
    expect(swift).toContain('.completeFileProtection');
  });

  it('is beta only and warns before it moves', () => {
    expect(featureOn('vault', false)).toBe(false);
    expect(featureOn('vault', true)).toBe(true);
    for (const lang of ['en', 'es']) {
      expect(translate(lang, 'journal.vaultBody').length).toBeLessThan(260);
      expect(translate(lang, 'vault.setupBody')).toMatch(/PIN/);
    }
  });
});
