import AsyncStorage from '@react-native-async-storage/async-storage';
import { documentDirectory, getInfoAsync, readDirectoryAsync } from 'expo-file-system/legacy';

import { VOICE_MEMO_DIR } from '@/services/voiceMemos';

/**
 * How much room Skeypr is taking on this phone, by kind (Eli, 2026-11-18:
 * "have the users usage be tracked of data and storage so that they could
 * see"). Measured when asked, from what is actually on disk; nothing is
 * logged or sent anywhere.
 */
export interface StorageUsage {
  /** Everything kept as records: calendar, reminders, sessions, notes, settings. */
  records: number;
  /** Files attached to hour notes and to Ramble. */
  attachments: number;
  /** Voice recordings kept with Ramble entries. */
  voice: number;
  /** The speech model, when it has been downloaded. */
  models: number;
  total: number;
}

const DOCS = documentDirectory ?? '';
const ATTACHMENT_DIRS = [`${DOCS}hour-attachments/`, `${DOCS}ramble-attachments/`];
const MODEL_DIR = `${DOCS}models/`;

/** Bytes of the files directly inside `dir`. A folder that is not there weighs nothing. */
export async function folderBytes(dir: string): Promise<number> {
  try {
    const info = await getInfoAsync(dir);
    if (!info.exists) return 0;
    const names = await readDirectoryAsync(dir);
    let sum = 0;
    for (const name of names) {
      const f = await getInfoAsync(`${dir}${name}`);
      if (f.exists && typeof f.size === 'number') sum += f.size;
    }
    return sum;
  } catch {
    return 0;
  }
}

/** Bytes of everything in the app's key and value store, counted as UTF-8. */
export async function recordBytes(): Promise<number> {
  try {
    const keys = await AsyncStorage.getAllKeys();
    let sum = 0;
    for (let i = 0; i < keys.length; i += 40) {
      const pairs = await AsyncStorage.multiGet(keys.slice(i, i + 40));
      for (const [k, v] of pairs) sum += utf8Length(k) + utf8Length(v ?? '');
    }
    return sum;
  } catch {
    return 0;
  }
}

export function utf8Length(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

export async function measureStorage(): Promise<StorageUsage> {
  const [records, voice, models, ...attached] = await Promise.all([recordBytes(), folderBytes(VOICE_MEMO_DIR), folderBytes(MODEL_DIR), ...ATTACHMENT_DIRS.map(folderBytes)]);
  const attachments = attached.reduce((a, b) => a + b, 0);
  return { records, attachments, voice, models, total: records + attachments + voice + models };
}
