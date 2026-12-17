import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';

import { __setJwksForTests } from '../src/auth';
import type { KVStore } from '../src/kv';
import { ConnectDO } from '../src/connectDO';
import { MeterDO, type MeterEnv } from '../src/meterDO';

export const TEST_PROJECT = 'your-firebase-project';

/** base64url without Node's Buffer (the Worker types have no Buffer). */
export function b64url(o: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(o));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * A JWS-shaped string whose payload decodes. Apple's are signed with an x5c
 * chain; the Worker decodes without verifying (see src/billing.ts), so tests
 * need only the shape.
 */
export function fakeJws(payload: Record<string, unknown>): string {
  return `${b64url({ alg: 'ES256', x5c: [] })}.${b64url(payload)}.sig`;
}

let signing: { privateKey: CryptoKey; kid: string } | null = null;

/**
 * Point src/auth at a local RS256 key so tests can mint "Firebase" ID tokens.
 * Idempotent; call from beforeAll.
 */
export async function installTestJwks(): Promise<void> {
  if (signing) return;
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  jwk.kid = 'test-kid';
  jwk.alg = 'RS256';
  jwk.use = 'sig';
  __setJwksForTests(createLocalJWKSet({ keys: [jwk] }));
  signing = { privateKey, kid: 'test-kid' };
}

/** A token exactly shaped like Firebase's, for `uid`, signed with the test key. */
export async function idToken(
  uid = 'user-one',
  overrides: {
    issuer?: string;
    audience?: string;
    expiresIn?: string;
    claims?: Record<string, unknown>;
    kid?: string;
  } = {},
): Promise<string> {
  await installTestJwks();
  return new SignJWT({
    email: `${uid}@example.test`,
    firebase: { sign_in_provider: 'password' },
    ...(overrides.claims ?? {}),
  })
    .setProtectedHeader({ alg: 'RS256', kid: overrides.kid ?? signing!.kid })
    .setIssuer(overrides.issuer ?? `https://securetoken.google.com/${TEST_PROJECT}`)
    .setAudience(overrides.audience ?? TEST_PROJECT)
    .setSubject(uid)
    .setIssuedAt()
    .setExpirationTime(overrides.expiresIn ?? '1h')
    .sign(signing!.privateKey);
}

/**
 * The real MeterDO over an in-memory Durable Object state, one per name, so
 * worker tests exercise the same metering code that runs on Cloudflare.
 */
export class MemoryMeterNamespace {
  private objects = new Map<string, { obj: MeterDO; ready: Promise<unknown> }>();

  constructor(private env: MeterEnv = {}) {}

  idFromName(name: string): DurableObjectId {
    return { name, toString: () => name } as unknown as DurableObjectId;
  }

  get(id: DurableObjectId): { fetch(request: Request): Promise<Response> } {
    const name = (id as unknown as { name: string }).name;
    let entry = this.objects.get(name);
    if (!entry) {
      const store = new Map<string, unknown>();
      let ready: Promise<unknown> = Promise.resolve();
      const state = {
        storage: {
          get: async (key: string) => store.get(key),
          put: async (key: string, value: unknown) => {
            store.set(key, value);
          },
          delete: async (key: string) => store.delete(key),
          deleteAll: async () => {
            store.clear();
          },
        },
        blockConcurrencyWhile: (fn: () => Promise<unknown>) => {
          ready = fn();
          return ready;
        },
      } as unknown as DurableObjectState;
      const obj = new MeterDO(state, this.env);
      entry = { obj, ready };
      this.objects.set(name, entry);
    }
    const { obj, ready } = entry;
    return {
      fetch: async (request: Request) => {
        await ready;
        return obj.fetch(request);
      },
    };
  }

  /** Test helper: the names that have been touched. */
  names(): string[] {
    return [...this.objects.keys()];
  }
}

/**
 * The real ConnectDO over in-memory storage, one instance per name — the same
 * trick MemoryMeterNamespace plays, so the connector tests exercise the
 * object that actually runs on Cloudflare rather than a stand-in.
 */
export class MemoryConnectNamespace {
  private objects = new Map<string, { obj: ConnectDO; ready: Promise<unknown>; alarm: { at: number | null } }>();
  /** What the real runtime hands the object: push settings and the meter namespace. */
  doEnv: { METER?: MemoryMeterNamespace; EXPO_PUSH_TOKEN?: string; EVERYONE_PLUS?: string } = {};

  idFromName(name: string): DurableObjectId {
    return { name, toString: () => name } as unknown as DurableObjectId;
  }

  get(id: DurableObjectId): { fetch(request: Request): Promise<Response> } {
    const name = (id as unknown as { name: string }).name;
    let entry = this.objects.get(name);
    if (!entry) {
      const store = new Map<string, unknown>();
      let ready: Promise<unknown> = Promise.resolve();
      const alarm = { at: null as number | null };
      const state = {
        storage: {
          get: async (key: string) => store.get(key),
          put: async (key: string, value: unknown) => {
            // Structured-clone what the real storage would, so a test cannot
            // accidentally share a mutable object with the DO.
            store.set(key, JSON.parse(JSON.stringify(value)));
          },
          delete: async (key: string) => store.delete(key),
          deleteAll: async () => {
            store.clear();
          },
          getAlarm: async () => alarm.at,
          setAlarm: async (when: number | Date) => {
            alarm.at = typeof when === 'number' ? when : when.getTime();
          },
          deleteAlarm: async () => {
            alarm.at = null;
          },
        },
        blockConcurrencyWhile: (fn: () => Promise<unknown>) => {
          ready = fn();
          return ready;
        },
      } as unknown as DurableObjectState;
      (state as unknown as { id: { name: string } }).id = { name };
      entry = { obj: new ConnectDO(state, this.doEnv), ready, alarm };
      this.objects.set(name, entry);
    }
    const { obj, ready } = entry;
    return {
      fetch: async (request: Request) => {
        await ready;
        return obj.fetch(request);
      },
    };
  }

  names(): string[] {
    return [...this.objects.keys()];
  }

  /** What the runtime would do when the alarm comes due. Returns false when none is set. */
  async fireAlarm(name: string): Promise<boolean> {
    const entry = this.objects.get(name);
    if (!entry || entry.alarm.at === null) return false;
    entry.alarm.at = null;
    await entry.ready;
    await entry.obj.alarm();
    return true;
  }
}

/**
 * In-memory KVStore with TTL support driven by an injectable clock, so
 * pairing-code expiry is testable without a live Cloudflare runtime.
 */
export class MemoryKV implements KVStore {
  private store = new Map<string, { value: string; expiresAtMs: number | null }>();

  constructor(private clock: () => number = () => Date.now()) {}

  setClock(clock: () => number): void {
    this.clock = clock;
  }

  async get(key: string): Promise<string | null> {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs !== null && this.clock() >= entry.expiresAtMs) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  async put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> {
    const expiresAtMs =
      options?.expirationTtl !== undefined ? this.clock() + options.expirationTtl * 1000 : null;
    this.store.set(key, { value, expiresAtMs });
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  async list(options?: { prefix?: string }): Promise<{ keys: { name: string }[] }> {
    const prefix = options?.prefix ?? '';
    const keys: { name: string }[] = [];
    for (const name of this.store.keys()) {
      if (name.startsWith(prefix) && (await this.get(name)) !== null) {
        keys.push({ name });
      }
    }
    return { keys };
  }
}

// The authorize page retries a missing client for a few seconds in production (KV propagation);
// in tests a genuinely unknown client should be answered at once.
import { clientLookup } from "../src/oauth/authorize";
clientLookup.delaysMs = [1];
