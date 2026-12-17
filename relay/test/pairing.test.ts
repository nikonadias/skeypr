import { describe, expect, it } from 'vitest';
import {
  claimPairing,
  createPairing,
  generatePairingCode,
  isPairingExpired,
  PAIRING_CODE_LENGTH,
  PAIRING_CODE_TTL_SECONDS,
} from '../src/pairing';
import { MemoryKV } from './helpers';

const T0 = Date.UTC(2026, 6, 3, 9, 0, 0); // 2026-07-03T09:00:00Z

describe('generatePairingCode', () => {
  it('produces codes of the right length from the unambiguous alphabet', () => {
    for (let i = 0; i < 50; i++) {
      const code = generatePairingCode();
      expect(code).toHaveLength(PAIRING_CODE_LENGTH);
      expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]+$/);
    }
  });

  it('is deterministic given a seeded random source', () => {
    const fixed = (n: number) => new Uint8Array(n).fill(7);
    expect(generatePairingCode(8, fixed)).toBe(generatePairingCode(8, fixed));
  });
});

describe('pairing lifecycle', () => {
  it('issues a code that the phone can claim exactly once', async () => {
    const kv = new MemoryKV(() => T0);
    const { code, sessionId } = await createPairing(kv, T0);

    const claimed = await claimPairing(kv, code, T0 + 1000);
    expect(claimed).not.toBeNull();
    expect(claimed!.sessionId).toBe(sessionId);

    // single-use: second claim fails
    const again = await claimPairing(kv, code, T0 + 2000);
    expect(again).toBeNull();
  });

  it('claim is case-insensitive on the code', async () => {
    const kv = new MemoryKV(() => T0);
    const { code, sessionId } = await createPairing(kv, T0);
    const claimed = await claimPairing(kv, code.toLowerCase(), T0 + 1000);
    expect(claimed?.sessionId).toBe(sessionId);
  });

  it('rejects unknown codes', async () => {
    const kv = new MemoryKV(() => T0);
    await createPairing(kv, T0);
    expect(await claimPairing(kv, 'WRONGCOD', T0)).toBeNull();
  });

  it('rejects a claim after TTL expiry (KV-level)', async () => {
    let now = T0;
    const kv = new MemoryKV(() => now);
    const { code } = await createPairing(kv, T0);

    now = T0 + (PAIRING_CODE_TTL_SECONDS + 1) * 1000;
    expect(await claimPairing(kv, code, now)).toBeNull();
  });

  it('rejects a claim after TTL expiry even if KV still returns the record', async () => {
    // KV TTLs are coarse near the boundary; the explicit createdAt check must hold.
    const kv = new MemoryKV(() => T0); // clock frozen: KV never expires the entry
    const { code } = await createPairing(kv, T0);
    const late = T0 + (PAIRING_CODE_TTL_SECONDS + 1) * 1000;
    expect(await claimPairing(kv, code, late)).toBeNull();
  });

  it('isPairingExpired is exact at the boundary', () => {
    const record = { sessionId: 's', createdAt: T0 };
    expect(isPairingExpired(record, T0 + PAIRING_CODE_TTL_SECONDS * 1000 - 1)).toBe(false);
    expect(isPairingExpired(record, T0 + PAIRING_CODE_TTL_SECONDS * 1000)).toBe(true);
  });
});
