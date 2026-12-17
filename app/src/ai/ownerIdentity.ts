import { Buffer } from 'buffer';
import * as ed from '@noble/ed25519';
import { sha256 } from '@noble/hashes/sha256';
import { sha512 } from '@noble/hashes/sha512';
import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import * as SecureStore from 'expo-secure-store';

import type { BiometricProof } from '@/services/biometric';

/**
 * The person's own identity key — the one they bind to their palm, once.
 *
 * An Ed25519 key pair made on this phone and kept in the Keychain. The
 * private half never leaves the device: the relay receives the public half
 * and ONE signature, over AG9's registration challenge, which is what lets
 * the person bind the key to their palm in the VeryAI app. From then on the
 * relay asks AG9, in this key's name, for a palm approval whenever one of
 * the person's assistants is about to be given more than it had.
 *
 * Pure JS (noble) because React Native has no crypto.subtle; the randomness
 * comes from expo-crypto, which is the OS's.
 */

const STORE_KEY = 'skeypr_identity_v1';
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

/** SPKI DER wrapper for a raw Ed25519 public key (RFC 8410): fixed 12 bytes. */
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));

export interface OwnerKey {
  deviceId: string;
  /** Ed25519 public key, base64 DER SPKI — the form AG9 and the relay store. */
  publicKey: string;
}

interface Stored {
  priv: string;
  pub: string;
}

const toSpki = (pub: Uint8Array): string => Buffer.concat([SPKI_PREFIX, Buffer.from(pub)]).toString('base64');
const deviceIdFor = (pub: Uint8Array): string => `skeypr-${Buffer.from(sha256(pub)).toString('hex').slice(0, 16)}`;

async function read(): Promise<Stored | null> {
  try {
    const raw = await SecureStore.getItemAsync(STORE_KEY, OPTS);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Stored>;
    return typeof parsed.priv === 'string' && typeof parsed.pub === 'string' ? { priv: parsed.priv, pub: parsed.pub } : null;
  } catch {
    return null;
  }
}

/** The key on this phone, made on first use. */
export async function loadOrCreateOwnerKey(): Promise<OwnerKey> {
  const existing = await read();
  if (existing) {
    const pub = Buffer.from(existing.pub, 'hex');
    return { deviceId: deviceIdFor(pub), publicKey: toSpki(pub) };
  }
  const priv = Crypto.getRandomBytes(32);
  const pub = ed.getPublicKey(priv);
  await SecureStore.setItemAsync(STORE_KEY, JSON.stringify({ priv: Buffer.from(priv).toString('hex'), pub: Buffer.from(pub).toString('hex') }), OPTS);
  return { deviceId: deviceIdFor(pub), publicKey: toSpki(pub) };
}

export async function hasOwnerKey(): Promise<boolean> {
  return (await read()) !== null;
}

/** Forget the key. A binding removed on the relay has nothing left to point at. */
export async function forgetOwnerKey(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(STORE_KEY, OPTS);
  } catch {
    // Nothing to forget.
  }
}

/** What this device calls itself on the relay's list. A label, never trusted. */
export function deviceName(): string {
  const name = (Device.deviceName ?? '').trim();
  if (name) return name.slice(0, 40);
  // An iPad approving from the couch should not show up as "iPhone".
  return Device.modelName ?? (Device.deviceType === Device.DeviceType.TABLET ? 'iPad' : 'iPhone');
}

async function signWith(message: string): Promise<{ signature: string; deviceId: string; publicKey: string }> {
  const stored = (await read()) ?? (await loadOrCreateOwnerKey().then(read));
  if (!stored) throw new Error('No identity key on this phone.');
  const priv = Buffer.from(stored.priv, 'hex');
  const pub = Buffer.from(stored.pub, 'hex');
  const signature = ed.sign(new TextEncoder().encode(message), priv);
  return { signature: Buffer.from(signature).toString('base64'), deviceId: deviceIdFor(pub), publicKey: toSpki(pub) };
}

export type DeviceProofPurpose = 'register' | 'push' | 'push-remove' | 'deny-connect' | 'deny-device' | 'cancel-removal';

/**
 * Proof that a request comes from this registered phone, for the SAFE
 * direction only (registering, denying, push tokens). No Face ID: denying
 * and registering can never hand anyone more than they had. The prefix is
 * different from an approval's, so one can never be passed off as the other.
 */
export async function signDeviceProof(purpose: DeviceProofPurpose, uid: string, now: number = Date.now()): Promise<{ deviceId: string; ts: number; signature: string }> {
  const { deviceId } = await loadOrCreateOwnerKey();
  const { signature } = await signWith(`skeypr-device:v1:${purpose}:${uid}:${deviceId}:${now}`);
  return { deviceId, ts: now, signature };
}

/**
 * The person's yes, for ONE step-up naming ONE exact action. Only after Face
 * ID: the proof parameter is the type-level guarantee. There is no other
 * function that can sign this prefix.
 */
export async function signApproval(stepUp: { id: string; actionHash: string }, proof: BiometricProof): Promise<{ deviceId: string; signature: string }> {
  if (!proof || typeof proof !== 'object' || typeof proof.reason !== 'string') throw new Error('An approval needs the person.');
  const { deviceId } = await loadOrCreateOwnerKey();
  const { signature } = await signWith(`skeypr-approve:v1:${deviceId}:${stepUp.id}:${stepUp.actionHash}`);
  return { deviceId, signature };
}

const b64url = (bytes: Uint8Array | Buffer): string => Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/**
 * The key id KYA (VeryAI) names in every proof: the RFC 7638 thumbprint of
 * the key as a JWK, base64url(SHA-256(`{"crv":"Ed25519","kty":"OKP","x":"<base64url raw key>"}`)).
 */
export function kidOf(pub: Uint8Array): string {
  return b64url(sha256(new TextEncoder().encode(`{"crv":"Ed25519","kty":"OKP","x":"${b64url(pub)}"}`)));
}

/**
 * The registration proof KYA wants from this key, signed here and only here:
 * `kya-register:v1:<device_id>:<kid>:<timestamp_ms>`. The relay checks it
 * against the key, forwards it, and hands back the Very app link.
 */
export async function signRegistration(now: number = Date.now()): Promise<{
  deviceId: string;
  publicKey: string;
  message: string;
  signature: string;
  timestamp: number;
}> {
  const stored = (await read()) ?? (await loadOrCreateOwnerKey().then(read));
  if (!stored) throw new Error('No identity key on this phone.');
  const priv = Buffer.from(stored.priv, 'hex');
  const pub = Buffer.from(stored.pub, 'hex');
  const message = `kya-register:v1:${deviceIdFor(pub)}:${kidOf(pub)}:${now}`;
  const signature = ed.sign(new TextEncoder().encode(message), priv);
  return {
    deviceId: deviceIdFor(pub),
    publicKey: toSpki(pub),
    message,
    signature: Buffer.from(signature).toString('base64'),
    timestamp: now,
  };
}

/**
 * The palm, on top of Face ID (KYA by VeryAI). Only the agent, this phone,
 * can open a palm approval, with its signature over the message the relay
 * fixed when the step up opened: `kya-approve:v2:<device>:<kid>:<ts>:<binding>`,
 * the binding covering the audience, the action hash and the words shown.
 * Signed only after Face ID (the proof) and only when the message names this
 * key, so no one can have this phone open an approval for another agent.
 */
export async function signPalmApproval(message: string, proof: BiometricProof): Promise<{ deviceId: string; signature: string }> {
  if (!proof || typeof proof !== 'object' || typeof proof.reason !== 'string') throw new Error('An approval needs the person.');
  const stored = (await read()) ?? (await loadOrCreateOwnerKey().then(read));
  if (!stored) throw new Error('No identity key on this phone.');
  const pub = Buffer.from(stored.pub, 'hex');
  const deviceId = deviceIdFor(pub);
  if (!message.startsWith(`kya-approve:v2:${deviceId}:${kidOf(pub)}:`)) throw new Error('That approval message is not for this phone.');
  const { signature } = await signWith(message);
  return { deviceId, signature };
}

/**
 * The action token KYA judges at the end (`kya-action+jwt`): a compact JWS
 * this key signs, naming the relay's audience and the exact action hash, good
 * for five minutes, one random jti. KYA checks it against the owner's palm
 * authorization and answers the relay with one verdict.
 */
export async function signKyaAction(input: { audience: string; actionHash: string; kind?: string }, proof: BiometricProof, nowS: number = Math.floor(Date.now() / 1000)): Promise<string> {
  if (!proof || typeof proof !== 'object' || typeof proof.reason !== 'string') throw new Error('An approval needs the person.');
  const stored = (await read()) ?? (await loadOrCreateOwnerKey().then(read));
  if (!stored) throw new Error('No identity key on this phone.');
  const priv = Buffer.from(stored.priv, 'hex');
  const pub = Buffer.from(stored.pub, 'hex');
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const header = enc({ alg: 'EdDSA', typ: 'kya-action+jwt', kid: kidOf(pub) });
  const payload = enc({
    iss: deviceIdFor(pub),
    aud: input.audience,
    iat: nowS,
    exp: nowS + 300,
    jti: b64url(Crypto.getRandomBytes(16)),
    action_hash: input.actionHash,
    ...(input.kind ? { action_type: input.kind } : {}),
  });
  const signature = ed.sign(new TextEncoder().encode(`${header}.${payload}`), priv);
  return `${header}.${payload}.${b64url(signature)}`;
}
