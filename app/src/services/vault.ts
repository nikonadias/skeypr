import { pbkdf2Async } from '@noble/hashes/pbkdf2';
import { sha256 } from '@noble/hashes/sha2';
import { Buffer } from 'buffer';
import { getRandomBytes } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

import VaultFile from '../../modules/skeypr-vault-file';

/**
 * Encrypted key-value Vault over expo-secure-store.
 *
 * ┌─────────────────────────────────────────────────────────────────────────┐
 * │ PRIVACY GUARANTEE — READ BEFORE USING                                     │
 * │                                                                           │
 * │ Vault contents are NEVER sent to the AI / cloud. Nothing in this module   │
 * │ may be passed to '@/ai/debriefModel', '@/ai/llm', calendar sync, remote   │
 * │ backups, or analytics. AI services must NOT import this file. The Vault   │
 * │ is the user's private, on-device store — treat every value as secret.     │
 * └─────────────────────────────────────────────────────────────────────────┘
 *
 * Storage model:
 *
 *  - expo-secure-store holds everything in the Keychain, this device only.
 *  - Each value is also sealed with AES-GCM (CryptoKit) under a key derived from
 *    the PIN (PBKDF2, salted per device), so it is unreadable until unlock(pin).
 *    The old XOR layer gave up its key to anyone holding the check value; it
 *    never shipped, because the Vault had no screen until 2026-11-02.
 *  - Keychain values stay small: Expo warns some iOS releases reject past about
 *    2048 bytes. Long text goes through src/services/rambleVault.ts.
 *
 * All secure-store keys are namespaced under `skeypr_vault_`.
 * Every native call is wrapped in try/catch so a failure can never crash the
 * app (mirrors services/notifications.ts).
 */

const NS = 'skeypr_vault_';
/** Meta keys (double underscore avoids colliding with a user key). */
const K_CHECK = `${NS}_check`; // encrypted sentinel used to verify the PIN
const K_INDEX = `${NS}_index`; // JSON array of user-facing key names
const K_MASTER = `${NS}_master`; // stored master key when no PIN is used
const K_SALT = `${NS}_salt`; // random per device, for the PIN derivation

const CHECK_VALUE = 'SKEYPR_VAULT_CHECK_VALUE';
const PBKDF2_ROUNDS = 150_000;

/** SecureStore options: keep vault items on this device only. */
const OPTS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

// ── In-memory unlock state ──────────────────────────────────────────────────
let unlocked = false;
let encryptionKey: Uint8Array | null = null;

// ── Low-level secure-store helpers (all guarded) ────────────────────────────
async function ssGet(key: string): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(key, OPTS);
  } catch {
    return null;
  }
}
async function ssSet(key: string, value: string): Promise<boolean> {
  try {
    await SecureStore.setItemAsync(key, value, OPTS);
    return true;
  } catch {
    return false;
  }
}
async function ssDelete(key: string): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(key, OPTS);
  } catch {
    // ignore
  }
}

// ── Key derivation + sealing ────────────────────────────────────────────────
/** Slows a guess at a PIN to a fraction of a second per try on a phone. */
async function deriveKey(pin: string, salt: Uint8Array): Promise<Uint8Array> {
  return pbkdf2Async(sha256, pin, salt, { c: PBKDF2_ROUNDS, dkLen: 32, asyncTick: 20 });
}

const bytesOf = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'));
const b64Of = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

const hexOf = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** AES-GCM in Apple's CryptoKit: a wrong key or a changed byte fails instead of reading as garbage. */
const encrypt = (content: string, key: Uint8Array) => VaultFile.sealString(content, hexOf(key));
const decrypt = (sealed: string, key: Uint8Array) => VaultFile.openString(sealed, hexOf(key));

// ── Index management ────────────────────────────────────────────────────────
async function readIndex(): Promise<string[]> {
  const raw = await ssGet(K_INDEX);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } catch {
    return [];
  }
}
async function writeIndex(keys: string[]): Promise<void> {
  await ssSet(K_INDEX, JSON.stringify(Array.from(new Set(keys))));
}

/** Namespaced secure-store key for a user key. */
function storeKeyFor(userKey: string): string {
  // Encode to keep the secure-store key charset valid and collision-free.
  return `${NS}item_${Buffer.from(userKey, 'utf8').toString('base64').replace(/[^A-Za-z0-9]/g, '')}`;
}

// ── Public API ──────────────────────────────────────────────────────────────

/** Whether the vault has been set up (a check/master value exists). */
export async function isVaultSetup(): Promise<boolean> {
  const check = await ssGet(K_CHECK);
  return check !== null;
}

/**
 * Set up the vault.
 *  - With a `pin`: derives the encryption key from the PIN. unlock(pin) is
 *    required later, and the PIN gates decryption.
 *  - Without a `pin`: generates a random master key stored in secure-store
 *    (itself protected by the OS keychain / biometrics). The vault can then be
 *    unlocked with unlock() (no argument), typically behind a biometric gate.
 * Returns true on success. Leaves the vault UNLOCKED after setup.
 */
export async function setupVault(pin?: string): Promise<boolean> {
  try {
    if (await isVaultSetup()) {
      // Already set up — treat as success (idempotent), do not clobber data.
      return true;
    }
    if (pin && pin.length < 4) {
      throw new Error('PIN must be at least 4 characters');
    }

    let key: Uint8Array;
    if (pin) {
      const salt = getRandomBytes(16);
      if (!(await ssSet(K_SALT, b64Of(salt)))) return false;
      key = await deriveKey(pin, salt);
    } else {
      // Biometric-only vault: random master key persisted in secure-store.
      key = getRandomBytes(32);
      await ssSet(K_MASTER, b64Of(key));
    }

    // Store the encrypted sentinel used to verify unlock later.
    await ssSet(K_CHECK, await encrypt(CHECK_VALUE, key));
    await writeIndex([]);

    encryptionKey = key;
    unlocked = true;
    return true;
  } catch {
    return false;
  }
}

/**
 * Unlock the vault.
 *  - PIN vaults: pass the PIN. Returns false on wrong PIN.
 *  - Biometric-only vaults: call with no argument (the biometric prompt should
 *    already have succeeded via services/biometric before calling this).
 */
export async function unlock(pin?: string): Promise<boolean> {
  try {
    const check = await ssGet(K_CHECK);
    if (!check) return false; // not set up

    let key: Uint8Array;
    if (pin) {
      const salt = await ssGet(K_SALT);
      if (!salt) return false;
      key = await deriveKey(pin, bytesOf(salt));
    } else {
      const master = await ssGet(K_MASTER);
      if (!master) return false; // this vault requires a PIN
      key = bytesOf(master);
    }

    try {
      if ((await decrypt(check, key)) !== CHECK_VALUE) return false;
    } catch {
      return false; // wrong PIN / corrupted
    }

    encryptionKey = key;
    unlocked = true;
    return true;
  } catch {
    return false;
  }
}

/** Lock the vault — drops the in-memory key so contents are unreadable. */
export function lock(): void {
  unlocked = false;
  encryptionKey = null;
}

/** Whether the vault is currently unlocked. */
export function isUnlocked(): boolean {
  return unlocked && encryptionKey !== null;
}

/**
 * Move a value INTO the vault under `key`, encrypting it. Requires the vault to
 * be unlocked. Returns true on success. Overwrites an existing key.
 *
 * PRIVACY: the value passed here must never simultaneously be sent to AI/cloud.
 */
export async function moveToVault(key: string, value: string): Promise<boolean> {
  try {
    if (!isUnlocked() || !encryptionKey) return false;
    const ok = await ssSet(storeKeyFor(key), await encrypt(value, encryptionKey));
    if (!ok) return false;
    const index = await readIndex();
    if (!index.includes(key)) {
      index.push(key);
      await writeIndex(index);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Read and decrypt a value from the vault. Requires unlock. Returns null if the
 * vault is locked, the key is missing, or decryption fails.
 */
export async function readFromVault(key: string): Promise<string | null> {
  try {
    if (!isUnlocked() || !encryptionKey) return null;
    const raw = await ssGet(storeKeyFor(key));
    if (raw == null) return null;
    return await decrypt(raw, encryptionKey);
  } catch {
    return null;
  }
}

/** Remove a value from the vault. Returns true on success (or if absent). */
export async function removeFromVault(key: string): Promise<boolean> {
  try {
    await ssDelete(storeKeyFor(key));
    const index = await readIndex();
    if (index.includes(key)) {
      await writeIndex(index.filter((k) => k !== key));
    }
    return true;
  } catch {
    return false;
  }
}

/** List the user-facing keys currently stored in the vault. */
export async function listVaultKeys(): Promise<string[]> {
  return readIndex();
}

/**
 * Destroy the vault entirely: every stored value, the index, check + master.
 * Use for "reset vault" flows. Returns true on success.
 */
export async function destroyVault(): Promise<boolean> {
  try {
    const index = await readIndex();
    await Promise.all(index.map((k) => ssDelete(storeKeyFor(k))));
    await Promise.all([ssDelete(K_INDEX), ssDelete(K_CHECK), ssDelete(K_MASTER), ssDelete(K_SALT)]);
    lock();
    return true;
  } catch {
    return false;
  }
}
