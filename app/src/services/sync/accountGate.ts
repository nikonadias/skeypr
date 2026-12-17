import AsyncStorage from '@react-native-async-storage/async-storage';

import { SYNC } from './specs';

/**
 * Local stores are not scoped by account, so the data on this device belongs
 * to whoever last synced here. That uid is kept under OWNER_KEY. A different
 * account signing in is asked what to do with what is already here before
 * sync starts; nothing uploads silently.
 */
export const OWNER_KEY = 'skeypr_sync_owner';

export type AccountChoice = 'keep' | 'discard';

/** The part of the engine the gate needs. */
export interface GateEngine {
  waitForStores(count: number): Promise<void>;
  hasLocalData(): boolean;
  discardLocal(): void;
  purgeSnapshots(): Promise<void>;
}

/**
 * True when sync may start for `uid`. False when the owner could not be read,
 * which fails closed: the cost is a session without sync, not a leak, or when
 * `stillCurrent` went false while the question was open, in which case the
 * answer belongs to nobody and is dropped.
 */
export async function openAccount(
  uid: string,
  engine: GateEngine,
  ask: () => Promise<AccountChoice>,
  stillCurrent: () => boolean,
): Promise<boolean> {
  let owner: string | null;
  try {
    owner = await AsyncStorage.getItem(OWNER_KEY);
  } catch {
    return false;
  }
  if (owner && owner !== uid) {
    // Stores attach as their providers hydrate; the question needs all of them.
    await engine.waitForStores(Object.keys(SYNC).length);
    if (!stillCurrent()) return false;
    if (engine.hasLocalData()) {
      const choice = await ask();
      if (!stillCurrent()) return false;
      if (choice === 'discard') {
        engine.discardLocal();
        // The old owner's snapshot would read this empty store as deletions
        // when that account comes back, and tombstone its cloud copy.
        await engine.purgeSnapshots();
      }
    }
  }
  if (owner !== uid) {
    try {
      await AsyncStorage.setItem(OWNER_KEY, uid);
    } catch {
      // Asked again next launch, which is the safe way to be wrong.
    }
  }
  return stillCurrent();
}
