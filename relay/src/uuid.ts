/**
 * RFC 4122 version-5 UUIDs (SHA-1, name-based), via WebCrypto.
 *
 * Used for StoreKit's `appAccountToken`: the app passes UUIDv5(uid) when it
 * buys, Apple echoes it on the transaction, and the Worker recomputes it from
 * the caller's uid to prove the purchase belongs to this account. The uid is
 * never sent to Apple in the clear, and the mapping is deterministic so no
 * table has to remember it.
 */

/** Fixed, arbitrary namespace for Skeypr account tokens. Changing it orphans every purchase. */
export const SKEYPR_ACCOUNT_NS = '7f3c1c5e-4b1c-4c8a-9e5d-2a6f0b9d1c11';

function parseUuid(uuid: string): Uint8Array {
  const hex = uuid.replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/i.test(hex)) throw new Error(`not a uuid: ${uuid}`);
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function formatUuid(bytes: Uint8Array): string {
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function uuidV5(namespace: string, name: string): Promise<string> {
  const ns = parseUuid(namespace);
  const nameBytes = new TextEncoder().encode(name);
  const input = new Uint8Array(ns.length + nameBytes.length);
  input.set(ns, 0);
  input.set(nameBytes, ns.length);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', input));
  const bytes = digest.slice(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50; // version 5
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // RFC 4122 variant
  return formatUuid(bytes);
}

/** The appAccountToken for an account. */
export function appAccountTokenFor(uid: string): Promise<string> {
  return uuidV5(SKEYPR_ACCOUNT_NS, uid);
}
