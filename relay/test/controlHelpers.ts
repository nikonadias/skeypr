import { afterEach, beforeAll, expect, vi } from 'vitest';
import { SignJWT, decodeJwt, generateKeyPair } from 'jose';

import worker, { type Env } from '../src/index';
import { AG9_BASE, kidOf, registrationMessage } from '../src/connect/ag9';
import { idToken, installTestJwks, MemoryConnectNamespace, MemoryKV, MemoryMeterNamespace, TEST_PROJECT } from './helpers';

/**
 * Shared harness for the control-panel suites: an environment, a phone that
 * holds an Ed25519 key (the way the app does), the OAuth dance an assistant
 * performs, the app's authenticated calls, and a stand-in AG9.
 *
 * Importing this file installs the AG9 test signing key in beforeAll and
 * unstubs globals in afterEach, so a suite only has to call installFakeAg9()
 * where it wants an AG9.
 */

export const ISSUER = 'https://relay.test';
export const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';

export function makeEnv(): Env {
  return {
    PAIRINGS: new MemoryKV() as unknown as KVNamespace,
    SESSION: {} as DurableObjectNamespace,
    METER: new MemoryMeterNamespace({}) as unknown as DurableObjectNamespace,
    CONNECT: new MemoryConnectNamespace() as unknown as DurableObjectNamespace,
    DRY_RUN: 'true',
    TOKEN_SECRET: 'test-token-secret',
    PAIR_SECRET: 'test-pair-secret',
    FIREBASE_PROJECT_ID: TEST_PROJECT,
    FIREBASE_WEB_CONFIG: JSON.stringify({ apiKey: 'AIzaWEB', projectId: TEST_PROJECT, appId: '1:1:web:1' }),
  };
}

export const b64url = (bytes: Uint8Array) => {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const b64 = (bytes: ArrayBuffer | Uint8Array) => {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (const b of u) bin += String.fromCharCode(b);
  return btoa(bin);
};

/** An agent that holds its own Ed25519 key, the way an OpenClaw or Grok Bot skill does. */
export async function makeAgentKey() {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const spki = b64((await crypto.subtle.exportKey('spki', pair.publicKey)) as ArrayBuffer);
  const sign = async (message: string) => b64(await crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, new TextEncoder().encode(message)));
  return { publicKey: spki, sign, deviceId: `agent-${spki.slice(20, 32).replace(/[^A-Za-z0-9]/g, 'x')}` };
}

export type Phone = Awaited<ReturnType<typeof makeAgentKey>>;

/**
 * The phone each account approves with, per environment. The first phone a
 * test registers for an account becomes "the" phone the harness signs with
 * (connectAssistant needs one to get through the connect gate); a test that
 * made its phone another way (the palm) tells the harness with usePhone().
 */
const phones = new WeakMap<Env, Map<string, Phone>>();
const phoneBook = (env: Env) => {
  let book = phones.get(env);
  if (!book) {
    book = new Map();
    phones.set(env, book);
  }
  return book;
};
/**
 * Connected assistants is part of Skeypr Plus, so the harness gives every
 * account Plus the first time it connects — through the owner's admin route,
 * exactly as the review account gets it. A test about the gate itself calls
 * setPlus(env, uid, 'free' | 'grace' | 'plus') to say otherwise.
 */
const plusSet = new WeakMap<Env, Set<string>>();
export async function setPlus(env: Env, uid: string, standing: 'plus' | 'free' | 'grace' | 'lapsed' = 'plus'): Promise<void> {
  const now = Date.now();
  const body =
    standing === 'plus'
      ? { uid, tier: 'plus' }
      : standing === 'grace'
        ? { uid, tier: 'plus', until: now - 60_000 }
        : standing === 'lapsed'
          ? { uid, tier: 'plus', until: now - 30 * 86_400_000 }
          : { uid, tier: 'free' };
  const res = await worker.fetch(
    new Request(`${ISSUER}/admin/tier`, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${env.PAIR_SECRET}` }, body: JSON.stringify(body) }),
    env,
  );
  if (res.status !== 200) throw new Error(`harness could not set the tier: ${res.status} ${await res.text()}`);
  let set = plusSet.get(env);
  if (!set) {
    set = new Set();
    plusSet.set(env, set);
  }
  set.add(uid);
}
async function ensurePlus(env: Env, uid: string): Promise<void> {
  if (plusSet.get(env)?.has(uid)) return;
  await setPlus(env, uid, 'plus');
}

export function usePhone(env: Env, uid: string, phone: Phone): void {
  phoneBook(env).set(uid, phone);
}
/** The account's phone, registering a fresh one (trusted on first use) when it has none. */
export async function phoneFor(env: Env, uid: string): Promise<Phone> {
  const known = phoneBook(env).get(uid);
  if (known) return known;
  const phone = await makeAgentKey();
  await registerDevice(env, uid, phone);
  return phone;
}

/** The phone registers its key with the relay (device proof, no Face ID). */
export async function registerDevice(env: Env, uid: string, phone: Phone, name = 'Eli’s iPhone') {
  const ts = Date.now();
  const signature = await phone.sign(`skeypr-device:v1:register:${uid}:${phone.deviceId}:${ts}`);
  const reply = await app(env, uid, 'POST', '/me/devices', { deviceId: phone.deviceId, publicKey: phone.publicKey, name, proof: { deviceId: phone.deviceId, ts, signature } });
  if (reply.status === 200 && !phoneBook(env).has(uid)) phoneBook(env).set(uid, phone);
  return reply;
}

/** Open a step-up and sign it the way the app does after Face ID. Returns the step-up id and the relay's view. */
export async function approve(env: Env, uid: string, phone: Phone, kind: string, extra: { family?: string; subject?: string } = {}) {
  const start = await app(env, uid, 'POST', '/me/stepup', { kind, ...extra });
  if (start.status !== 200) return { id: '', start, signed: start };
  const signature = await phone.sign(`skeypr-approve:v1:${phone.deviceId}:${start.body.id}:${start.body.actionHash}`);
  const palm = start.body.palm
    ? { signature: await phone.sign(start.body.palm.message), actionToken: await actionTokenFor(phone, start.body.palm.audience, start.body.actionHash) }
    : undefined;
  const signed = await app(env, uid, 'POST', `/me/stepup/${start.body.id}/approve`, { deviceId: phone.deviceId, signature, ...(palm ? { palm } : {}) });
  return { id: start.body.id as string, start, signed };
}

/** The registration proof KYA wants from a key: `kya-register:v1:<device>:<kid>:<ts>`. */
export async function registrationFor(phone: Phone, ts: number = Date.now()): Promise<{ message: string; timestamp: number }> {
  return { message: registrationMessage(phone.deviceId, await kidOf(phone.publicKey), ts), timestamp: ts };
}

/** Start binding a key to the palm, the way the phone does. */
export async function bindStart(env: Env, uid: string, phone: Phone) {
  const { message, timestamp } = await registrationFor(phone);
  return app(env, uid, 'POST', '/me/identity', { deviceId: phone.deviceId, publicKey: phone.publicKey, message, signature: await phone.sign(message), timestamp });
}

/** A `kya-action+jwt` the phone signs for the final verdict, exactly as KYA specifies it. */
export async function actionTokenFor(phone: Phone, audience: string, actionHash: string, nowS: number = Math.floor(Date.now() / 1000)): Promise<string> {
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const header = enc({ alg: 'EdDSA', typ: 'kya-action+jwt', kid: await kidOf(phone.publicKey) });
  const payload = enc({ iss: phone.deviceId, aud: audience, iat: nowS, exp: nowS + 300, jti: b64url(crypto.getRandomValues(new Uint8Array(16))), action_hash: actionHash });
  const sig = await phone.sign(`${header}.${payload}`);
  return `${header}.${payload}.${sig.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

export async function connectAssistant(env: Env, uid: string, clientName = 'Grok Bot', scope = 'calendar:read calendar:propose', redirect = CLAUDE) {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const reg = (await (
    await worker.fetch(
      new Request(`${ISSUER}/oauth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_name: clientName, redirect_uris: [redirect] }),
      }),
      env,
    )
  ).json()) as { client_id: string };
  const request = { response_type: 'code', client_id: reg.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', scope };
  // The gate is on by default: the account needs Plus and a phone, and the phone says yes.
  await ensurePlus(env, uid);
  const phone = await phoneFor(env, uid);
  const complete = (await (
    await worker.fetch(
      new Request(`${ISSUER}/oauth/authorize/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ idToken: await idToken(uid), request }),
      }),
      env,
    )
  ).json()) as { redirect?: string; pending?: string; error?: string; error_description?: string };
  let redirectTo = complete.redirect;
  let lastPoll: unknown = null;
  if (complete.pending) {
    const got = await approve(env, uid, phone, 'connect', { subject: complete.pending });
    if (got.signed.status !== 200) throw new Error(`harness could not approve the connection: ${JSON.stringify(got.signed.body)}`);
    // The palm on top, when the account turned it on: the fake AG9 scans.
    if (got.start.body.palmRequired) await scan(env, uid, phone, got.id, got.start.body.actionHash);
    const approved = await app(env, uid, 'POST', `/me/connect-requests/${complete.pending}/approve`, { stepUpId: got.id });
    if (approved.status !== 200) throw new Error(`harness could not approve the request: ${JSON.stringify(approved.body)}`);
    const polled = await pollPending(env, uid, complete.pending);
    lastPoll = polled;
    redirectTo = polled.redirect;
  }
  if (!redirectTo) throw new Error(`no code: ${JSON.stringify(complete)} / last poll: ${JSON.stringify(lastPoll)}`);
  const code = new URL(redirectTo).searchParams.get('code')!;
  const tok = (await (
    await worker.fetch(
      new Request(`${ISSUER}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: redirect, code_verifier: verifier }).toString(),
      }),
      env,
    )
  ).json()) as { access_token: string; refresh_token: string; scope: string };
  return { token: tok.access_token, refreshToken: tok.refresh_token, clientId: reg.client_id, scope: tok.scope };
}

/** The person's palm lands on the fake AG9 for one step-up, and the relay is polled until it sees it. */
export async function scan(env: Env, uid: string, phone: Phone, stepUpId: string, actionHash: string) {
  const sessionId = [...ag9.attestations.keys()].pop();
  if (!sessionId) throw new Error('harness: no AG9 attestation session to scan');
  const humanId = ag9.known.get(phone.deviceId)?.humanId ?? 'human-eli';
  ag9.attestations.set(sessionId, { status: 'pending', jwt: await ag9Attestation({ action_hash: actionHash, human_id: humanId, device_id: phone.deviceId }) });
  return app(env, uid, 'GET', `/me/stepup/${stepUpId}`);
}

/** What the consent page does while it waits: ask the relay, with the same sign-in. */
export async function pollPending(env: Env, uid: string, id: string) {
  const res = await worker.fetch(
    new Request(`${ISSUER}/oauth/authorize/pending`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idToken: await idToken(uid), id }),
    }),
    env,
  );
  return { http: res.status, ...((await res.json()) as { status?: string; redirect?: string; expiresAt?: number; error?: string }) };
}

/**
 * The OAuth dance up to the consent page's answer, without the harness
 * deciding anything — for tests about the gate itself.
 */
export async function beginConnect(env: Env, uid: string, clientName = 'Grok Bot', scope = 'calendar:read calendar:propose', redirect = CLAUDE) {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const reg = (await (
    await worker.fetch(
      new Request(`${ISSUER}/oauth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_name: clientName, redirect_uris: [redirect] }),
      }),
      env,
    )
  ).json()) as { client_id: string };
  const request = { response_type: 'code', client_id: reg.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', scope, state: 'st-1' };
  await ensurePlus(env, uid);
  const res = await worker.fetch(
    new Request(`${ISSUER}/oauth/authorize/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idToken: await idToken(uid), request }),
    }),
    env,
  );
  const complete = (await res.json()) as { redirect?: string; pending?: string; expiresAt?: number; error?: string; error_description?: string };
  const exchange = async (redirectUrl: string) => {
    const code = new URL(redirectUrl).searchParams.get('code') ?? '';
    const tok = await worker.fetch(
      new Request(`${ISSUER}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: redirect, code_verifier: verifier }).toString(),
      }),
      env,
    );
    return { status: tok.status, body: (await tok.json()) as { access_token?: string; error?: string } };
  };
  return { status: res.status, complete, clientId: reg.client_id, exchange, verifier };
}

let rpcId = 0;
export async function callTool(env: Env, token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await worker.fetch(
    new Request(`${ISSUER}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }),
    }),
    env,
  );
  const body = (await res.json()) as Record<string, any>;
  return { status: res.status, isError: body?.result?.isError === true, text: (body?.result?.content?.[0]?.text as string) ?? '' };
}

export async function app(env: Env, uid: string, method: string, path: string, body?: unknown, tokenOverride?: string) {
  const res = await worker.fetch(
    new Request(`${ISSUER}${path}`, {
      method,
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${tokenOverride ?? (await idToken(uid))}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    env,
  );
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

export const SNAPSHOT = {
  capturedAt: Date.now(),
  today: '2026-09-24',
  timezone: 'America/New_York',
  days: [
    { date: '2026-09-24', events: [{ id: '1758700000000_111', title: 'Stats lecture', time: '09:00', durationHours: 1.5 }], reminders: [] },
  ],
};

/**
 * A stand-in AG9. Each test decides what it knows; the stub answers the real
 * paths with the real shapes, and records what was asked.
 */
export interface FakeAg9 {
  known: Map<string, { registered: boolean; verified: boolean; humanId?: string }>;
  attestations: Map<string, { jwt?: string; status: 'pending' | 'expired' | 'failed' }>;
  calls: string[];
  down: boolean;
  /** Every push the relay tried to send through Expo while the fake was up. Tests never reach the real Expo. */
  pushes: { to: string; title: string; body: string; data: Record<string, unknown> }[];
}
export let ag9: FakeAg9;
export const realFetch = globalThis.fetch;

export function installFakeAg9() {
  ag9 = { known: new Map(), attestations: new Map(), calls: [], down: false, pushes: [] };
  const owner = (k: { humanId?: string; human_id?: string } | undefined) => k?.humanId ?? k?.human_id;
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith('https://exp.host/')) {
      const messages = JSON.parse(String(init?.body)) as { to: string; title: string; body: string; data: Record<string, unknown> }[];
      ag9.pushes.push(...messages);
      return new Response(JSON.stringify({ data: messages.map(() => ({ status: 'ok', id: 'x' })) }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (!url.startsWith(AG9_BASE)) return realFetch(input as string, init);
    const path = url.slice(AG9_BASE.length);
    ag9.calls.push(`${init?.method ?? 'GET'} ${path}`);
    if (ag9.down) throw new TypeError('fetch failed');
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    const body = (init?.body ? JSON.parse(String(init.body)) : {}) as Record<string, string>;
    const agentOf = (id: string, k: { registered: boolean; verified: boolean; humanId?: string }) => ({
      device_id: id,
      kid: `kid-${id}`,
      public_key: 'x',
      status: 'active',
      owner_id: owner(k),
      owner_standing: k.verified ? 'good' : 'unknown',
      registered_at: '2026-09-01T00:00:00Z',
    });
    if (path === '/v1/signatures/verify') {
      const k = ag9.known.get(body.device_id ?? '');
      return json({
        valid: k?.verified === true,
        signature_verified: true,
        device_id: body.device_id,
        kid: k ? `kid-${body.device_id}` : null,
        agent_status: k ? 'active' : 'unregistered',
        owner_id: k ? (owner(k) ?? null) : null,
        owner_standing: k?.verified ? 'good' : 'unknown',
        reason_codes: k ? (k.verified ? [] : ['owner_suspended']) : ['agent_unregistered'],
        verified_at: new Date().toISOString(),
      });
    }
    const agent = /^\/v1\/agents\/([^/]+)$/.exec(path);
    if (agent && (init?.method ?? 'GET') === 'GET') {
      const id = decodeURIComponent(agent[1]!);
      const k = ag9.known.get(id);
      return k ? json(agentOf(id, k)) : json({ error: 'agent_not_found', message: 'no agent with this device id' }, 404);
    }
    if (path === '/v1/registrations') {
      if (ag9.known.get(body.device_id ?? '')?.registered) return json({ error: 'agent_exists', message: 'already registered' }, 409);
      const id = `sess-${body.device_id}`;
      return json({ approval_id: id, kind: 'registration', status: 'pending', device_id: body.device_id, expires_at: '2026-12-01T00:00:00Z', links: { app_link: `very://kya/approve/${id}`, qr_url: `https://very.org/kya/a/${id}` } }, 201);
    }
    const approval = /^\/v1\/approvals\/([^/]+)$/.exec(path);
    if (approval) {
      const id = decodeURIComponent(approval[1]!);
      if (id.startsWith('sess-')) {
        const deviceId = id.slice('sess-'.length);
        const k = ag9.known.get(deviceId);
        return json(
          k?.verified
            ? { approval_id: id, kind: 'registration', status: 'completed', device_id: deviceId, expires_at: 'x', result: { agent: { device_id: deviceId, kid: `kid-${deviceId}`, owner_id: owner(k), registered_at: 'x' } } }
            : { approval_id: id, kind: 'registration', status: 'pending', device_id: deviceId, expires_at: 'x', links: { app_link: `very://kya/approve/${id}` } },
        );
      }
      const a = ag9.attestations.get(id);
      if (!a) return json({ error: 'approval_not_found', message: 'no such approval' }, 404);
      if (a.jwt) return json({ approval_id: id, kind: 'action', status: 'completed', device_id: 'x', expires_at: 'x', result: { authorization: a.jwt, authorization_expires_at: 'x' } });
      return json({ approval_id: id, kind: 'action', status: a.status, device_id: 'x', expires_at: 'x', ...(a.status === 'pending' ? { links: { app_link: `very://kya/approve/${id}` } } : { failure_reason: 'access_denied' }) });
    }
    if (path === '/v1/approvals') {
      const k = ag9.known.get(body.device_id ?? '');
      if (!k) return json({ error: 'agent_not_found', message: 'no agent with this device id' }, 404);
      if (!k.verified) return json({ error: 'owner_suspended', message: 'owner not in good standing' }, 403);
      const proof = body.proof as unknown as { message?: string; signature?: string; timestamp?: number } | undefined;
      if (!proof?.message?.startsWith(`kya-approve:v2:${body.device_id}:`) || !proof.signature) return json({ error: 'invalid_proof', message: 'proof does not verify' }, 403);
      const id = `att-${ag9.attestations.size + 1}`;
      ag9.attestations.set(id, { status: 'pending' });
      (ag9 as unknown as { lastInit: Record<string, string> }).lastInit = body;
      return json({ approval_id: id, kind: 'action', status: 'pending', device_id: body.device_id, expires_at: 'x', links: { app_link: `very://kya/approve/${id}`, qr_url: `https://very.org/kya/a/${id}` } }, 201);
    }
    if (path === '/v1/actions/verify') {
      const reasons: string[] = [];
      const token = String(body.action_token ?? '');
      let tokenClaims: Record<string, unknown> = {};
      try {
        tokenClaims = decodeJwt(token) as Record<string, unknown>;
      } catch {
        reasons.push('malformed_token');
      }
      let auth: Record<string, unknown> = {};
      try {
        auth = decodeJwt(String(body.human_authorization ?? '')) as Record<string, unknown>;
      } catch {
        reasons.push('human_authorization_invalid');
      }
      if (tokenClaims.aud !== body.expected_aud) reasons.push('aud_mismatch');
      if (tokenClaims.action_hash !== body.expected_action_hash) reasons.push('action_hash_mismatch');
      if (auth.aud !== body.expected_aud) reasons.push('human_authorization_aud_mismatch');
      if (auth.action_hash !== body.expected_action_hash) reasons.push('human_authorization_action_mismatch');
      if (auth.device_id && tokenClaims.iss && auth.device_id !== tokenClaims.iss) reasons.push('human_authorization_device_mismatch');
      const k = ag9.known.get(String(tokenClaims.iss ?? ''));
      if (!k) reasons.push('agent_unregistered');
      const valid = reasons.length === 0;
      return json({
        valid,
        signature_verified: true,
        device_id: tokenClaims.iss ?? null,
        kid: null,
        agent_status: k ? 'active' : 'unregistered',
        owner_id: typeof auth.human_id === 'string' ? auth.human_id : (k ? owner(k) : null),
        owner_standing: k?.verified ? 'good' : 'unknown',
        aud: tokenClaims.aud ?? null,
        action_hash: tokenClaims.action_hash ?? null,
        replay: 'fresh',
        human_authorization: { required: true, present: true, valid, consumed: valid },
        reason_codes: reasons,
        verified_at: new Date().toISOString(),
      });
    }
    return json({ error: 'not_found', message: 'no such route' }, 404);
  });
}

/** KYA's signing key stand-in: the fake reads the claims of what it signs, the relay never does. */
let ag9Signer: CryptoKey;
beforeAll(async () => {
  await installTestJwks();
  const { privateKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
  ag9Signer = privateKey as CryptoKey;
});
afterEach(() => vi.unstubAllGlobals());

/** What the fake AG9 binds a scan to unless a test says otherwise. A test that pins AG9_AUDIENCE sets this to match. */
export const harness = { audience: 'relay.test' };

export async function ag9Attestation(claims: Record<string, unknown>, overrides: { issuer?: string; subject?: string; audience?: string } = {}) {
  return new SignJWT({ verification_method: 'veryai_oauth_palm', ...claims })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'ag9-test' })
    .setIssuer(overrides.issuer ?? 'api.very.org')
    .setSubject(overrides.subject ?? 'kya-authorization')
    .setAudience(overrides.audience ?? harness.audience)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(ag9Signer);
}

