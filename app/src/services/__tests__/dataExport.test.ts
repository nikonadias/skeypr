import AsyncStorage from '@react-native-async-storage/async-storage';
import { Share } from 'react-native';

import { LAST_BACKUP_KEY, backupFileName, exportBackup, getLastBackupAt } from '@/services/dataExport';
import { __resetPersistentStore } from '@/services/persistentStore';

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '1.0.0' } } }));

jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///docs/',
  writeAsStringAsync: jest.fn(async () => undefined),
}));

beforeEach(async () => {
  await AsyncStorage.clear();
  __resetPersistentStore();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('backupFileName', () => {
  it('is filesystem-safe and timestamped', () => {
    const name = backupFileName(new Date('2026-08-29T14:05:09.123Z'));
    expect(name).toBe('skeypr-backup-2026-08-29T14-05-09-123Z.json');
    expect(name).not.toMatch(/[:]/);
  });
});

describe('exportBackup', () => {
  it('records when the backup completed so the UI can show protection state', async () => {
    jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as never);
    await expect(getLastBackupAt()).resolves.toBeNull();

    const result = await exportBackup();

    expect(result.uri).toContain('skeypr-backup-');
    const at = await getLastBackupAt();
    expect(at).not.toBeNull();
    expect(Number.isNaN(Date.parse(at as string))).toBe(false);
  });

  it('still records the backup when the user dismisses the share sheet', async () => {
    // The file is already written; sharing is only how it leaves the device.
    jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.dismissedAction } as never);

    const result = await exportBackup();

    expect(result.ok).toBe(false);
    expect(result.uri).toBeDefined();
    await expect(AsyncStorage.getItem(LAST_BACKUP_KEY)).resolves.not.toBeNull();
  });

  it('reports failure without throwing when sharing blows up', async () => {
    jest.spyOn(Share, 'share').mockRejectedValue(new Error('no share sheet'));
    const result = await exportBackup();
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('no share sheet');
  });
});
