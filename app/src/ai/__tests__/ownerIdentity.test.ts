import { Buffer } from 'buffer';
import * as ed from '@noble/ed25519';
import { sha512 } from '@noble/hashes/sha512';

/**
 * The phone's own identity key: made once, kept in the Keychain, and used for
 * exactly one signature shape — AG9's registration challenge. What is pinned:
 * the public key is in the DER SPKI form AG9 stores (60 base64 characters),
 * the signature verifies against it, the device id is stable across loads,
 * and forgetting the key really forgets it.
 */

const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'this-device',
  getItemAsync: jest.fn(async (k: string) => mockStore.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockStore.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockStore.delete(k);
  }),
}));

const mockSeed = { n: 1 };
jest.mock('expo-crypto', () => ({
  getRandomBytes: (n: number) => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = (mockSeed.n * 31 + i * 7 + 13) % 256;
    mockSeed.n += 1;
    return out;
  },
}));

import { sha256 } from '@noble/hashes/sha256';

import { forgetOwnerKey, hasOwnerKey, kidOf, loadOrCreateOwnerKey, signApproval, signDeviceProof, signKyaAction, signPalmApproval, signRegistration } from '../ownerIdentity';

ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));
const SPKI_PREFIX = '302a300506032b6570032100';

beforeEach(() => mockStore.clear());

describe('the owner key', () => {
  it('is made once and reads back the same', async () => {
    expect(await hasOwnerKey()).toBe(false);
    const first = await loadOrCreateOwnerKey();
    const again = await loadOrCreateOwnerKey();
    expect(again).toEqual(first);
    expect(await hasOwnerKey()).toBe(true);
    expect(first.publicKey).toHaveLength(60);
    expect(Buffer.from(first.publicKey, 'base64').toString('hex').startsWith(SPKI_PREFIX)).toBe(true);
    expect(first.deviceId).toMatch(/^skeypr-[0-9a-f]{16}$/);
  });

  it('signs KYA’s registration proof with the key KYA will be told about', async () => {
    const challenge = await signRegistration(1759300000000);
    const rawKey = Buffer.from(challenge.publicKey, 'base64').subarray(12);
    expect(challenge.message).toBe(`kya-register:v1:${challenge.deviceId}:${kidOf(rawKey)}:1759300000000`);
    // The kid is the RFC 7638 thumbprint: base64url of SHA-256 over the canonical JWK.
    const x = Buffer.from(rawKey).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(kidOf(rawKey)).toBe(Buffer.from(sha256(Buffer.from(`{"crv":"Ed25519","kty":"OKP","x":"${x}"}`))).toString('base64url'));
    expect(challenge.timestamp).toBe(1759300000000);
    expect(challenge.signature).toHaveLength(88);
    const raw = Buffer.from(challenge.publicKey, 'base64').subarray(12);
    expect(raw).toHaveLength(32);
    expect(ed.verify(Buffer.from(challenge.signature, 'base64'), new TextEncoder().encode(challenge.message), raw)).toBe(true);
    // The same key, so the same device id the relay stored.
    expect(challenge.deviceId).toBe((await loadOrCreateOwnerKey()).deviceId);
  });

  it('forgets the key, and the next one is new', async () => {
    const first = await loadOrCreateOwnerKey();
    await forgetOwnerKey();
    expect(await hasOwnerKey()).toBe(false);
    const next = await loadOrCreateOwnerKey();
    expect(next.publicKey).not.toBe(first.publicKey);
    expect(next.deviceId).not.toBe(first.deviceId);
  });

  it('the private half never leaves the module', async () => {
    await loadOrCreateOwnerKey();
    const challenge = await signRegistration();
    const stored = JSON.parse(mockStore.get('skeypr_identity_v1')!) as { priv: string };
    for (const value of Object.values(challenge)) expect(String(value)).not.toContain(stored.priv);
  });
});

describe('the two signatures', () => {
  it('signApproval signs exactly skeypr-approve:v1:<device>:<stepUp>:<hash>, and only with a proof', async () => {
    const key = await loadOrCreateOwnerKey();
    const proof = { reason: 'Approve', at: 1 } as unknown as import('@/services/biometric').BiometricProof;
    const signed = await signApproval({ id: 's_9', actionHash: 'HASH' }, proof);
    expect(signed.deviceId).toBe(key.deviceId);
    const raw = Buffer.from(key.publicKey, 'base64').subarray(12);
    expect(ed.verify(Buffer.from(signed.signature, 'base64'), new TextEncoder().encode(`skeypr-approve:v1:${key.deviceId}:s_9:HASH`), raw)).toBe(true);
    await expect(signApproval({ id: 's_9', actionHash: 'HASH' }, undefined as never)).rejects.toThrow(/needs the person/);

    const dp = await signDeviceProof('register', 'uid-1', 1700000000000);
    expect(dp).toMatchObject({ deviceId: key.deviceId, ts: 1700000000000 });
    expect(ed.verify(Buffer.from(dp.signature, 'base64'), new TextEncoder().encode(`skeypr-device:v1:register:uid-1:${key.deviceId}:1700000000000`), raw)).toBe(true);
    // A device proof is never a valid approval signature, and vice versa: different prefixes.
    expect(ed.verify(Buffer.from(dp.signature, 'base64'), new TextEncoder().encode(`skeypr-approve:v1:${key.deviceId}:s_9:HASH`), raw)).toBe(false);
  });

  it('signs the KYA approval message only for this phone and only with a proof, and mints a five minute action token', async () => {
    const key = await loadOrCreateOwnerKey();
    const raw = Buffer.from(key.publicKey, 'base64').subarray(12);
    const proof = { reason: 'Approve', at: 1 } as unknown as import('@/services/biometric').BiometricProof;
    const message = `kya-approve:v2:${key.deviceId}:${kidOf(raw)}:1759300000000:BINDING`;
    const signed = await signPalmApproval(message, proof);
    expect(ed.verify(Buffer.from(signed.signature, 'base64'), new TextEncoder().encode(message), raw)).toBe(true);
    await expect(signPalmApproval(`kya-approve:v2:someone-else:${kidOf(raw)}:1:B`, proof)).rejects.toThrow(/not for this phone/);
    await expect(signPalmApproval(message, undefined as never)).rejects.toThrow(/needs the person/);

    const token = await signKyaAction({ audience: 'mcp.skeypr.com', actionHash: 'HASH', kind: 'widen' }, proof, 1_700_000_000);
    const [h, p, sig] = token.split('.');
    const header = JSON.parse(Buffer.from(h!, 'base64url').toString());
    const payload = JSON.parse(Buffer.from(p!, 'base64url').toString());
    expect(header).toEqual({ alg: 'EdDSA', typ: 'kya-action+jwt', kid: kidOf(raw) });
    expect(payload).toMatchObject({ iss: key.deviceId, aud: 'mcp.skeypr.com', iat: 1_700_000_000, exp: 1_700_000_300, action_hash: 'HASH', action_type: 'widen' });
    expect(payload.jti).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(ed.verify(Buffer.from(sig!, 'base64url'), new TextEncoder().encode(`${h}.${p}`), raw)).toBe(true);
  });
});
