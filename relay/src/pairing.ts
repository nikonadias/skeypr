/**
 * Device pairing (Clauder pattern).
 *
 * Desktop calls POST /pair/new -> gets a short-lived human-typeable code
 * (stored in KV with a TTL) plus its own desktop-scoped session token.
 * Phone calls POST /pair/claim with the code -> the code is consumed
 * (single-use) and the phone receives a phone-scoped session token.
 */
import type { KVStore } from './kv';

export const PAIRING_CODE_TTL_SECONDS = 300; // 5 minutes
export const PAIRING_CODE_LENGTH = 8;

/** No 0/O/1/I/L to keep codes unambiguous when read aloud or typed. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export interface PairingRecord {
  sessionId: string;
  /** unix ms */
  createdAt: number;
}

export type RandomBytes = (length: number) => Uint8Array;

const defaultRandomBytes: RandomBytes = (length) =>
  crypto.getRandomValues(new Uint8Array(length));

/** Rejection sampling keeps the code distribution uniform over the alphabet. */
export function generatePairingCode(
  length: number = PAIRING_CODE_LENGTH,
  randomBytes: RandomBytes = defaultRandomBytes,
): string {
  const max = Math.floor(256 / CODE_ALPHABET.length) * CODE_ALPHABET.length;
  let code = '';
  while (code.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < max && code.length < length) {
        code += CODE_ALPHABET[byte % CODE_ALPHABET.length]!;
      }
    }
  }
  return code;
}

export function isPairingExpired(
  record: PairingRecord,
  nowMs: number,
  ttlSeconds: number = PAIRING_CODE_TTL_SECONDS,
): boolean {
  return nowMs >= record.createdAt + ttlSeconds * 1000;
}

function codeKey(code: string): string {
  return `code:${code.toUpperCase()}`;
}

/** Issue a new pairing code + session id and persist it in KV with a TTL. */
export async function createPairing(
  kv: KVStore,
  nowMs: number,
  randomBytes: RandomBytes = defaultRandomBytes,
): Promise<{ code: string; sessionId: string; expiresAt: number }> {
  const code = generatePairingCode(PAIRING_CODE_LENGTH, randomBytes);
  const sessionId = crypto.randomUUID();
  const record: PairingRecord = { sessionId, createdAt: nowMs };
  await kv.put(codeKey(code), JSON.stringify(record), {
    // KV enforces a minimum TTL of 60s; ours is comfortably above it.
    expirationTtl: PAIRING_CODE_TTL_SECONDS,
  });
  return { code, sessionId, expiresAt: nowMs + PAIRING_CODE_TTL_SECONDS * 1000 };
}

/**
 * Claim (and consume) a pairing code. Returns the record on success, null on
 * unknown/expired code. Codes are single-use: the KV entry is deleted before
 * the claim is honored. Expiry is enforced both by the KV TTL and by an
 * explicit createdAt check (KV TTLs are coarse near the boundary).
 */
export async function claimPairing(
  kv: KVStore,
  code: string,
  nowMs: number,
): Promise<PairingRecord | null> {
  const raw = await kv.get(codeKey(code));
  if (!raw) return null;
  await kv.delete(codeKey(code));
  let record: PairingRecord;
  try {
    record = JSON.parse(raw) as PairingRecord;
  } catch {
    return null;
  }
  if (isPairingExpired(record, nowMs)) return null;
  return record;
}
