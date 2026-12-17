import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import { cacheDirectory, deleteAsync } from 'expo-file-system/legacy';

import VaultFile from '../../modules/skeypr-vault-file';
import { destroyVault, isUnlocked, moveToVault, readFromVault } from '@/services/vault';
import { VOICE_MEMO_DIR, voiceMemoExists, voiceMemoUri, type VoiceMemo } from '@/services/voiceMemos';
import type { JournalEntry } from '@/state/RambleContext';

/**
 * Rambles in the Vault. A Keychain value is too small for one (Expo warns that
 * some iOS releases reject values past about 2048 bytes), so the body sits in a
 * sealed file (modules/skeypr-vault-file), and the file key sits in the Vault,
 * so nothing opens until the PIN does.
 *
 * Nothing here may be imported by src/ai, sync or Connect. A test holds that.
 *
 * The rule: nothing is ever deleted until its other copy has been read back and
 * matches. A failure at any step leaves the ramble where it was. A crash between
 * the two steps leaves two copies, never none.
 */
const KEY_NAME = 'ramble_key';
const PLAY_DIR = `${cacheDirectory ?? ''}vault-play/`;

export interface VaultedEntry {
  at: string;
  kind: JournalEntry['kind'];
  content: string;
  audio?: VoiceMemo;
}

export interface VaultedRamble {
  file: string;
  /** Null was the Main ramble, and goes back there. */
  title: string | null;
  vaultedAt: string;
  entries: VaultedEntry[];
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const audioName = (memo: VoiceMemo) => `a_${memo.file}.enc`;
const newName = () => `r_${hex(Crypto.getRandomBytes(8))}.enc`;

/** The file key. Readable only while the Vault is unlocked, made the first time it is needed. */
async function fileKey(): Promise<string | null> {
  if (!isUnlocked()) return null;
  const have = await readFromVault(KEY_NAME);
  if (have) return have;
  const fresh = hex(Crypto.getRandomBytes(32));
  if (!(await moveToVault(KEY_NAME, fresh))) return null;
  return (await readFromVault(KEY_NAME)) === fresh ? fresh : null;
}

async function removeAll(names: string[]): Promise<void> {
  await Promise.all(names.map((n) => VaultFile.remove(n).catch(() => undefined)));
}

/** Writes and proves one body. Throws when the copy read back is not the same. */
async function writeBody(name: string, item: Omit<VaultedRamble, 'file'>, key: string): Promise<void> {
  const body = JSON.stringify(item);
  await VaultFile.writeText(name, body, key);
  if ((await VaultFile.readText(name, key)) !== body) throw new Error('vault copy does not match');
}

/**
 * Seals a ramble and its recordings. True means every byte was read back, and
 * only then may the caller delete the original. False leaves nothing behind here.
 */
export async function moveIntoVault(title: string | null, entries: readonly JournalEntry[]): Promise<boolean> {
  const key = await fileKey();
  if (!key) return false;
  const name = newName();
  const written = [name];
  try {
    const sealed: VaultedEntry[] = [];
    for (const e of entries) {
      const { at, kind, content } = e;
      const uri = e.audio ? voiceMemoUri(e.audio) : null;
      // A recording made on another phone is not on this one. The words still move.
      if (e.audio && uri && (await voiceMemoExists(e.audio))) {
        const file = audioName(e.audio);
        written.push(file);
        await VaultFile.encryptFile(uri, file, key);
        if (!(await VaultFile.verifyFile(file, uri, key))) throw new Error('vault audio does not match');
        sealed.push({ at, kind, content, audio: e.audio });
      } else {
        sealed.push({ at, kind, content });
      }
    }
    await writeBody(name, { title, vaultedAt: new Date().toISOString(), entries: sealed }, key);
    return true;
  } catch {
    await removeAll(written);
    return false;
  }
}

/** Everything in the Vault, newest first. One unreadable file does not hide the rest. */
export async function listVaulted(): Promise<VaultedRamble[]> {
  const key = await fileKey();
  if (!key) return [];
  const names = (await VaultFile.list()).filter((n) => n.startsWith('r_'));
  const out: VaultedRamble[] = [];
  for (const file of names) {
    try {
      out.push({ ...(JSON.parse(await VaultFile.readText(file, key)) as Omit<VaultedRamble, 'file'>), file });
    } catch {
      // kept on disk: a file we cannot read today is never a file we delete
    }
  }
  return out.sort((a, b) => b.vaultedAt.localeCompare(a.vaultedAt));
}

/** A private note: onto a ramble already here, or a new one with no title of its own. */
export async function writeInVault(item: VaultedRamble | null, title: string, content: string, now: Date = new Date()): Promise<boolean> {
  const key = await fileKey();
  if (!key) return false;
  const entry: VaultedEntry = { at: now.toISOString(), kind: 'note', content };
  try {
    if (item) {
      const { file, ...rest } = item;
      await writeBody(file, { ...rest, entries: [...rest.entries, entry] }, key);
    } else {
      await writeBody(newName(), { title, vaultedAt: now.toISOString(), entries: [entry] }, key);
    }
    return true;
  } catch {
    return false;
  }
}

/** Polls the journal on disk: state is saved a moment after it is set. */
async function stored(key: string, id: string): Promise<boolean> {
  for (let i = 0; i < 15; i++) {
    const raw = await AsyncStorage.getItem(key).catch(() => null);
    if (raw?.includes(id)) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

/**
 * Moves a ramble back. Recordings return first, `restore` puts the entries in the
 * store, and the Vault copy goes only once the store on disk holds them.
 */
export async function moveOutOfVault(
  item: VaultedRamble,
  restore: (item: VaultedRamble) => { key: string; id: string } | null,
): Promise<boolean> {
  const key = await fileKey();
  if (!key) return false;
  try {
    const audio = item.entries.map((e) => e.audio).filter((m): m is VoiceMemo => !!m);
    for (const memo of audio) {
      await VaultFile.decryptFile(audioName(memo), `${VOICE_MEMO_DIR}${memo.file}`, key);
      if (!(await voiceMemoExists(memo))) throw new Error('recording did not come back');
    }
    const marker = restore(item);
    if (!marker || !(await stored(marker.key, marker.id))) return false;
    await removeAll([item.file, ...audio.map(audioName)]);
    return true;
  } catch {
    return false;
  }
}

/** Gone for good. Only ever from a confirmed tap in the Vault. */
export async function deleteVaulted(item: VaultedRamble): Promise<void> {
  const audio = item.entries.map((e) => e.audio).filter((m): m is VoiceMemo => !!m);
  await removeAll([item.file, ...audio.map(audioName)]);
}

/** A recording, opened for this visit only. closeOpenedAudio removes it. */
export async function openAudio(memo: VoiceMemo): Promise<string | null> {
  const key = await fileKey();
  if (!key) return null;
  const uri = `${PLAY_DIR}${memo.file}`;
  try {
    await VaultFile.decryptFile(audioName(memo), uri, key);
    return uri;
  } catch {
    return null;
  }
}

export async function closeOpenedAudio(): Promise<void> {
  await deleteAsync(PLAY_DIR, { idempotent: true }).catch(() => undefined);
}

/** Everything: the PIN, the key and every file. A forgotten PIN, or erasing the app's data. */
export async function wipeVault(): Promise<void> {
  await closeOpenedAudio();
  await VaultFile.wipe().catch(() => undefined);
  await destroyVault();
}
