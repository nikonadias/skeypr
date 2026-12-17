import AsyncStorage from '@react-native-async-storage/async-storage';
import { documentDirectory, writeAsStringAsync } from 'expo-file-system/legacy';
import { Share } from 'react-native';

import { dumpAllStores, formatCensus, takeCensus, type DataCensus } from '@/services/dataCensus';

/**
 * Full-store backup export — the mechanism the app-update data census needs.
 *
 * Before this existed the rule could not actually be run: contactExport.ts
 * writes ONE contact to the iPhone address book, one way, and there was no path
 * to get the real data off the device at all. Seeded simulator runs are not a
 * substitute, because the install an update overwrites is the one on the phone.
 *
 * The bundle is census + raw bytes of every AsyncStorage key. The Vault is
 * excluded by dataCensus (expo-secure-store, never backed up — see vault.ts).
 *
 * Uses React Native's built-in Share rather than expo-sharing so this needs no
 * new native dependency and therefore no rebuild.
 */

/**
 * When the last backup completed. Surfaced in Settings so the user can see the
 * state of their protection, not just a button that offers it — a backup nobody
 * can confirm is a backup nobody trusts.
 */
export const LAST_BACKUP_KEY = 'skeypr_last_backup_at';

export async function getLastBackupAt(): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(LAST_BACKUP_KEY);
  } catch {
    return null;
  }
}

export interface BackupBundle {
  formatVersion: 1;
  census: DataCensus;
  /** Raw stored strings, keyed by AsyncStorage key. The restorable part. */
  stores: Record<string, string | null>;
}

export async function buildBackupBundle(): Promise<BackupBundle> {
  const [census, stores] = await Promise.all([takeCensus(), dumpAllStores()]);
  return { formatVersion: 1, census, stores };
}

export function backupFileName(at = new Date()): string {
  return `skeypr-backup-${at.toISOString().replace(/[:.]/g, '-')}.json`;
}

/** Write the bundle to app storage. Returns the file URI. */
export async function writeBackupFile(): Promise<{ uri: string; bundle: BackupBundle }> {
  const bundle = await buildBackupBundle();
  if (!documentDirectory) throw new Error('No document directory available on this platform');
  const uri = `${documentDirectory}${backupFileName()}`;
  await writeAsStringAsync(uri, JSON.stringify(bundle, null, 2));
  return { uri, bundle };
}

/**
 * Write the backup and hand it to the OS share sheet so it can leave the device
 * (AirDrop, Files, mail). Returns false if the user dismissed or it failed.
 */
export async function exportBackup(): Promise<{ ok: boolean; uri?: string; summary: string }> {
  try {
    const { uri, bundle } = await writeBackupFile();
    const summary = formatCensus(bundle.census);
    const result = await Share.share({ url: uri, message: summary, title: 'Skeypr backup' });
    // The file is written either way — the share sheet is only how it leaves the
    // device — so the backup timestamp records the write, not the share.
    await AsyncStorage.setItem(LAST_BACKUP_KEY, new Date().toISOString()).catch(() => {});
    return { ok: result.action !== Share.dismissedAction, uri, summary };
  } catch (error) {
    console.warn('[dataExport] backup failed', error);
    return { ok: false, summary: String(error) };
  }
}

/** Census-only text report, for a quick before/after check without a full dump. */
export async function censusReport(previous?: DataCensus): Promise<string> {
  const census = await takeCensus();
  return formatCensus(census, previous);
}
