import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Safe AsyncStorage layer for the app's persisted stores.
 *
 * WHY THIS EXISTS — the bug it removes:
 * every provider used to hydrate with `try { JSON.parse(raw) } catch { return [] }`
 * and then unconditionally mirror state back on the next change. A single parse
 * failure therefore yielded an empty store, marked itself hydrated, and the next
 * write ERASED the real data. For Lists & Outreach that is unrecoverable — the
 * contacts are hand-entered or CSV-imported and the device Contacts API is never
 * read, so there is no source to re-sync from.
 *
 * The rules here:
 *  1. "absent" (no value yet) and "unreadable" (a blob exists but cannot be
 *     understood) are DIFFERENT. Absent is safe to write over. Unreadable is not.
 *  2. An unreadable blob is copied to a quarantine key BEFORE anything else, so
 *     the bytes survive even if the app keeps running.
 *  3. Stores are versioned and migrated explicitly, so a shape change is a
 *     tested transform rather than a silent reinterpretation.
 *
 * See ~/.skeypr/knowledge/procedures/app-update-data-census.md
 */

/** Marker on the envelope that distinguishes versioned blobs from legacy bare JSON. */
const ENVELOPE_TAG = '__skeypr';

/** Pre-versioning blobs are treated as this version and migrated forward. */
export const LEGACY_VERSION = 0;

export type LoadStatus = 'absent' | 'ok' | 'migrated' | 'unreadable';

export interface StoreSpec<T> {
  /** AsyncStorage key. */
  key: string;
  /** Value used when nothing is stored yet. */
  fallback: T;
  /** Current schema version of `T`. */
  version: number;
  /**
   * migrations[n] upgrades data from version n to version n+1.
   * A migration may throw — that is treated as unreadable, never as empty.
   */
  migrations?: Array<(data: unknown) => unknown>;
  /** Shape guard. Returning false marks the blob unreadable rather than dropping it. */
  validate?: (data: unknown) => boolean;
}

export interface LoadResult<T> {
  value: T;
  status: LoadStatus;
  /**
   * FALSE when a blob exists that we could not read. The caller MUST NOT write
   * this store back while false, or it will overwrite data it never loaded.
   */
  writable: boolean;
  /** Where the raw bytes were copied, when status === 'unreadable'. */
  quarantineKey?: string;
}

export interface StoreFault {
  key: string;
  quarantineKey?: string;
  reason: string;
  at: string;
}

const faults = new Map<string, StoreFault>();

/** Keys whose blob could not be read this session. Writes to these are dropped. */
const frozen = new Set<string>();

/** Specs seen by loadStore, so persist() can re-use the right version/envelope. */
const specs = new Map<string, StoreSpec<unknown>>();

/** True when a store failed to load and must not be overwritten. */
export function isFrozen(key: string): boolean {
  return frozen.has(key);
}

/** Test seam — clears freeze/fault/spec state between cases. */
export function __resetPersistentStore(): void {
  frozen.clear();
  faults.clear();
  specs.clear();
}

/** Stores that failed to load this session and are therefore frozen (read-only). */
export function getStoreFaults(): StoreFault[] {
  return [...faults.values()];
}

export function clearStoreFault(key: string): void {
  faults.delete(key);
}

function recordFault(key: string, reason: string, quarantineKey?: string): void {
  faults.set(key, { key, reason, quarantineKey, at: new Date().toISOString() });
  // Loud on purpose: this is the signal that a store is frozen to protect data.
  console.warn(`[persistentStore] ${key} unreadable (${reason}); writes frozen.`, quarantineKey);
}

export function quarantineKeyFor(key: string, at: string): string {
  return `${key}__corrupt__${at.replace(/[:.]/g, '-')}`;
}

/**
 * Copy an unreadable blob somewhere safe. Best-effort and never throws — if the
 * quarantine write fails we still refuse to overwrite the original, which is the
 * property that actually protects the data.
 */
async function quarantine(key: string, raw: string): Promise<string | undefined> {
  try {
    const qk = quarantineKeyFor(key, new Date().toISOString());
    await AsyncStorage.setItem(qk, raw);
    return qk;
  } catch {
    return undefined;
  }
}

/** Wrap a value in the versioned envelope written to disk. */
export function envelope<T>(version: number, data: T): string {
  return JSON.stringify({ [ENVELOPE_TAG]: 1, v: version, data });
}

function isEnvelope(parsed: unknown): parsed is { v: number; data: unknown } {
  return (
    typeof parsed === 'object' &&
    parsed !== null &&
    ENVELOPE_TAG in (parsed as Record<string, unknown>) &&
    'v' in (parsed as Record<string, unknown>)
  );
}

/**
 * Load a store, migrating and validating it. Never returns the fallback for a
 * blob that exists but could not be read — that case comes back with
 * `writable: false` so the caller freezes writes instead of erasing the data.
 */
export async function loadStore<T>(spec: StoreSpec<T>): Promise<LoadResult<T>> {
  specs.set(spec.key, spec as StoreSpec<unknown>);
  const result = await readStore(spec);
  if (!result.writable) frozen.add(spec.key);
  else frozen.delete(spec.key);
  return result;
}

async function readStore<T>(spec: StoreSpec<T>): Promise<LoadResult<T>> {
  let raw: string | null = null;
  try {
    raw = await AsyncStorage.getItem(spec.key);
  } catch (err) {
    // Storage itself is unavailable. Nothing was read, so nothing may be written.
    recordFault(spec.key, `getItem failed: ${String(err)}`);
    return { value: spec.fallback, status: 'unreadable', writable: false };
  }

  if (raw === null || raw === '') {
    return { value: spec.fallback, status: 'absent', writable: true };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const qk = await quarantine(spec.key, raw);
    recordFault(spec.key, `JSON.parse failed: ${String(err)}`, qk);
    return { value: spec.fallback, status: 'unreadable', writable: false, quarantineKey: qk };
  }

  let version = LEGACY_VERSION;
  let data: unknown = parsed;
  if (isEnvelope(parsed)) {
    version = typeof parsed.v === 'number' ? parsed.v : LEGACY_VERSION;
    data = parsed.data;
  }

  // A blob newer than this build is not something we can safely rewrite.
  if (version > spec.version) {
    const qk = await quarantine(spec.key, raw);
    recordFault(spec.key, `stored version ${version} is newer than ${spec.version}`, qk);
    return { value: spec.fallback, status: 'unreadable', writable: false, quarantineKey: qk };
  }

  const migrations = spec.migrations ?? [];
  const startVersion = version;
  try {
    while (version < spec.version) {
      const migrate = migrations[version];
      data = migrate ? migrate(data) : data;
      version += 1;
    }
  } catch (err) {
    const qk = await quarantine(spec.key, raw);
    recordFault(spec.key, `migration ${version}→${version + 1} threw: ${String(err)}`, qk);
    return { value: spec.fallback, status: 'unreadable', writable: false, quarantineKey: qk };
  }

  const shapeOk = spec.validate
    ? spec.validate(data)
    : !(Array.isArray(spec.fallback) && !Array.isArray(data));
  if (!shapeOk) {
    const qk = await quarantine(spec.key, raw);
    recordFault(spec.key, 'failed shape validation', qk);
    return { value: spec.fallback, status: 'unreadable', writable: false, quarantineKey: qk };
  }

  return {
    value: data as T,
    status: startVersion === spec.version ? 'ok' : 'migrated',
    writable: true,
  };
}

/**
 * Persist a store in the versioned envelope. Callers must gate this on the
 * `writable` flag from loadStore — saveStore deliberately does not re-check,
 * so the freeze decision lives in one obvious place at the call site.
 */
export async function saveStore<T>(spec: StoreSpec<T>, value: T): Promise<void> {
  try {
    await AsyncStorage.setItem(spec.key, envelope(spec.version, value));
  } catch (err) {
    console.warn(`[persistentStore] failed to save ${spec.key}`, err);
  }
}

/** Shape guard helper: an array whose every entry is a non-null object. */
export function isObjectArray(data: unknown): boolean {
  return Array.isArray(data) && data.every((d) => typeof d === 'object' && d !== null);
}

/**
 * Convenience pair for providers that only need the value.
 *
 *   const notes = await loadJson(NOTES_STORE);
 *   ...
 *   useEffect(() => { if (hydrated.current) persist(NOTES_STORE.key, notes); }, [notes]);
 *
 * `persist` is a no-op while the store is frozen, which is the whole point:
 * a provider that failed to hydrate can keep rendering without erasing disk.
 */
export async function loadJson<T>(spec: StoreSpec<T>): Promise<T> {
  const result = await loadStore(spec);
  return result.value;
}

export function persist<T>(key: string, value: T): void {
  if (frozen.has(key)) return;
  const spec = specs.get(key) as StoreSpec<T> | undefined;
  void saveStore(spec ?? { key, fallback: value, version: 1 }, value);
}
