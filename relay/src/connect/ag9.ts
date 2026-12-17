/**
 * KYA by VeryAI (Know Your Agent), the service that was AG9.
 *
 * On 2026-11-05 api.ag9.ai answered 410 api_moved on every route: "AG9 is now
 * KYA by VeryAI. api.ag9.ai is retired; use https://api.very.org/kya. Agents
 * must register again there." Every palm step in Skeypr had failed closed
 * since. This module is the client for the new API (openapi at
 * https://api.very.org/kya/openapi.yaml), keeping the names the Worker calls.
 *
 * KYA answers two questions Skeypr cannot answer on its own:
 *   1. Is this Ed25519 key registered under a human who passed a palm scan?
 *      (`GET /v1/agents/{device_id}`, `POST /v1/signatures/verify`.)
 *   2. Did THAT human just approve THIS exact action with their palm?
 *      An approval the agent itself opens with a proof it signed
 *      (`POST /v1/approvals`), the owner completes in the Very app (no browser:
 *      `links.app_link` opens the app, `links.qr_url` is for another phone), and
 *      the relying party settles with `POST /v1/actions/verify`, sending the
 *      agent's action token and the `kya-authorization+jwt` the approval returned.
 *      KYA checks the signature, the agent, the owner's standing, the audience,
 *      the action hash and replay; we gate on `valid` and never on our own reading
 *      of a token.
 *
 * Everything here is a thin, typed client over fetch. Nothing is cached and
 * nothing is trusted that KYA did not say. The API is unauthenticated by
 * design (security is in the signatures), which is also why every call is
 * bounded and every failure fails CLOSED: an unreachable KYA never turns into
 * a badge or an approval.
 */

export const AG9_BASE = 'https://api.very.org/kya';
export const AG9_JWKS_URL = 'https://api.very.org/kya/.well-known/jwks.json';
/** A challenge older than this is stale regardless of the nonce. */
export const CHALLENGE_MAX_AGE_MS = 10 * 60 * 1000;
/** KYA refuses a proof timestamp more than five minutes from its clock. */
export const PROOF_MAX_AGE_MS = 5 * 60 * 1000;
/** An action token may live at most this long after it was issued (KYA's ceiling). */
export const ACTION_TOKEN_TTL_S = 300;
/** How long one KYA call may take before it counts as unreachable. */
const TIMEOUT_MS = 8_000;

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Where KYA is. Production is the default and needs no configuration; a
 * staging relay (api.stg.very.org) or a rehearsal against a recorded KYA
 * points elsewhere with the AG9_BASE_URL var (the name stayed so no deploy
 * config changed with the move).
 */
let base = AG9_BASE;
export function configureAg9(env: { AG9_BASE_URL?: string; AG9_JWKS_URL?: string }): void {
  base = (env.AG9_BASE_URL || AG9_BASE).replace(/\/+$/, '');
}

/** A path with its ids taken out, for a log line that names the call and no one's device. */
const redact = (path: string): string => path.replace(/\/(agents|approvals)\/[^/]+/, '/$1/…');

/** The payload the person's phone or an assistant signs: proof that the sender holds the key. */
export interface AgentChallenge {
  deviceId: string;
  publicKey: string;
  message: string;
  signature: string;
  timestamp: number;
}

export class Ag9Unavailable extends Error {
  constructor(detail: string) {
    super(`KYA unavailable: ${detail}`);
  }
}

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const DEVICE_ID = /^[A-Za-z0-9._~-]{3,128}$/;

/** Shape-check a challenge an assistant or the phone sent. Says what is wrong, in words. */
export function parseChallenge(raw: unknown, nowMs: number): { ok: true; challenge: AgentChallenge } | { ok: false; error: string } {
  const a = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const deviceId = typeof a.deviceId === 'string' ? a.deviceId.trim() : '';
  const publicKey = typeof a.publicKey === 'string' ? a.publicKey.trim() : '';
  const message = typeof a.message === 'string' ? a.message : '';
  const signature = typeof a.signature === 'string' ? a.signature.trim() : '';
  const timestamp = typeof a.timestamp === 'number' ? a.timestamp : NaN;
  if (!DEVICE_ID.test(deviceId)) return { ok: false, error: 'deviceId must be 3 to 128 letters, digits, dots, dashes, tildes or underscores.' };
  // An Ed25519 SPKI DER is exactly 44 bytes → 60 base64 characters.
  if (!B64.test(publicKey) || publicKey.length !== 60) return { ok: false, error: 'publicKey must be an Ed25519 public key as base64 DER SPKI (60 characters).' };
  // A raw Ed25519 signature is 64 bytes → 88 base64 characters.
  if (!B64.test(signature) || signature.length !== 88) return { ok: false, error: 'signature must be a raw Ed25519 signature, base64 (88 characters).' };
  if (!message || message.length > 512) return { ok: false, error: 'message is required and at most 512 characters.' };
  if (!Number.isFinite(timestamp) || Math.abs(nowMs - timestamp) > CHALLENGE_MAX_AGE_MS) {
    return { ok: false, error: 'timestamp must be the current Unix time in milliseconds (within 10 minutes).' };
  }
  return { ok: true, challenge: { deviceId, publicKey, message, signature, timestamp } };
}

const fromB64 = (s: string): Uint8Array => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const toB64url = (bytes: Uint8Array): string => {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/**
 * Check the signature ourselves before anyone else is asked. A forged
 * challenge never costs a KYA round-trip, and the nonce the assistant was
 * handed is spent only on a challenge that was genuinely signed.
 */
export async function verifyEd25519(publicKeySpkiB64: string, message: string, signatureB64: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey('spki', fromB64(publicKeySpkiB64), { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, fromB64(signatureB64), new TextEncoder().encode(message));
  } catch {
    return false;
  }
}

/**
 * The key id KYA uses in every proof: the RFC 7638 thumbprint of the key as
 * a JWK, base64url(SHA-256(`{"crv":"Ed25519","kty":"OKP","x":"<base64url raw key>"}`)).
 * The raw key is the last 32 bytes of the SPKI DER.
 */
export async function kidOf(publicKeySpkiB64: string): Promise<string> {
  const der = fromB64(publicKeySpkiB64);
  const raw = der.slice(der.length - 32);
  const jwk = `{"crv":"Ed25519","kty":"OKP","x":"${toB64url(raw)}"}`;
  return toB64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(jwk))));
}

/** What the phone signs to register: `kya-register:v1:<device_id>:<kid>:<timestamp_ms>`. */
export function registrationMessage(deviceId: string, kid: string, timestampMs: number): string {
  return `kya-register:v1:${deviceId}:${kid}:${timestampMs}`;
}

/**
 * The binding an action approval's proof covers (KYA `POST /v1/approvals`):
 * base64url of SHA-256 over u32be(len(audience)) || audience ||
 * action_hash_digest || u32be(len(description)) || description. Byte lengths,
 * UTF-8, the 32 raw digest bytes.
 */
export async function approvalBinding(audience: string, actionHashB64url: string, description: string): Promise<string> {
  const enc = new TextEncoder();
  const aud = enc.encode(audience);
  const desc = enc.encode(description);
  const digest = fromB64(actionHashB64url);
  if (digest.length !== 32) throw new Error('action hash is not a 32 byte digest');
  const out = new Uint8Array(4 + aud.length + 32 + 4 + desc.length);
  const view = new DataView(out.buffer);
  let o = 0;
  view.setUint32(o, aud.length);
  o += 4;
  out.set(aud, o);
  o += aud.length;
  out.set(digest, o);
  o += 32;
  view.setUint32(o, desc.length);
  o += 4;
  out.set(desc, o);
  return toB64url(new Uint8Array(await crypto.subtle.digest('SHA-256', out)));
}

/** What the phone signs to open an action approval: `kya-approve:v2:<device_id>:<kid>:<timestamp_ms>:<binding>`. */
export function approvalMessage(deviceId: string, kid: string, timestampMs: number, binding: string): string {
  return `kya-approve:v2:${deviceId}:${kid}:${timestampMs}:${binding}`;
}

async function call<T>(fetchImpl: Fetch, method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const started = Date.now();
  try {
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (res.status >= 500) throw new Ag9Unavailable(`HTTP ${res.status}`);
    return { status: res.status, body: parsed as T };
  } catch (e) {
    // Every way KYA can be unreachable, in one line an operator can search for.
    const detail = e instanceof Ag9Unavailable ? e.message.replace('KYA unavailable: ', '') : e instanceof Error ? e.message : String(e);
    console.log(`[ag9] ${method} ${redact(path)} failed after ${Date.now() - started}ms: ${detail}`);
    if (e instanceof Ag9Unavailable) throw e;
    throw new Ag9Unavailable(detail);
  } finally {
    clearTimeout(timer);
  }
}

type KyaAgent = { device_id?: string; kid?: string; status?: string; owner_id?: string; owner_standing?: string };
type KyaError = { error?: string; message?: string };
type KyaApproval = {
  approval_id?: string;
  kind?: string;
  status?: string;
  failure_reason?: string;
  expires_at?: string;
  links?: { qr_url?: string; app_link?: string };
  result?: { agent?: KyaAgent; authorization?: string; authorization_expires_at?: string };
};

export interface AgentStanding {
  signatureValid: boolean;
  registered: boolean;
  verified: boolean;
  humanId?: string;
}

/** A KYA owner id is the human: never a Very user id, the same across every endpoint. */
export function humanIdOf(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const v = (body as Record<string, unknown>).owner_id;
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

const standingOf = (b: { agent_status?: string; status?: string; owner_standing?: string } | null | undefined) => {
  const status = b?.agent_status ?? b?.status;
  const registered = status === 'active' || status === 'revoked';
  const verified = status === 'active' && b?.owner_standing === 'good';
  return { registered, verified };
};

/**
 * Ask KYA whether this signed challenge comes from a key registered under a
 * verified human: one call, `POST /v1/signatures/verify`, which checks the
 * signature with the registered key and reports the agent and its owner.
 * A message starting with `kya-` is KYA's own and refused; ours never do.
 */
export async function lookupAgent(challenge: AgentChallenge, fetchImpl: Fetch): Promise<AgentStanding> {
  const r = await call<{ valid?: boolean; signature_verified?: boolean; agent_status?: string; owner_standing?: string; owner_id?: string } & KyaError>(
    fetchImpl,
    'POST',
    '/v1/signatures/verify',
    { device_id: challenge.deviceId, message: challenge.message, signature: challenge.signature },
  );
  if (r.status !== 200) throw new Ag9Unavailable(`signatures/verify ${r.status}${r.body?.error ? ` ${r.body.error}` : ''}`);
  const { registered, verified } = standingOf(r.body);
  const humanId = humanIdOf(r.body);
  return { signatureValid: r.body?.signature_verified === true, registered, verified, ...(verified && humanId ? { humanId } : {}) };
}

export interface DeviceStanding {
  registered: boolean;
  verified: boolean;
  humanId?: string;
}

/**
 * What KYA says about a device id, with no signature involved. This is the
 * question to ask about a key whose possession was ALREADY proven to us (the
 * person's own identity at binding, an assistant's passport at prove_identity):
 * it answers "is that key registered under a verified human now", which is
 * all a status poll or a freshness re-check needs. It must never be the only
 * check on a key nobody has signed with.
 */
export async function deviceStanding(deviceId: string, fetchImpl: Fetch): Promise<DeviceStanding> {
  const r = await call<KyaAgent & KyaError>(fetchImpl, 'GET', `/v1/agents/${encodeURIComponent(deviceId)}`);
  if (r.status === 404) return { registered: false, verified: false };
  if (r.status !== 200) throw new Ag9Unavailable(`agents ${r.status}`);
  const { registered, verified } = standingOf(r.body);
  const humanId = humanIdOf(r.body);
  return { registered, verified, ...(verified && humanId ? { humanId } : {}) };
}

export interface RegisterStart {
  sessionId: string;
  /** Opens the Very app on the phone that has it. */
  registrationUrl: string;
  /** For another phone to scan, when the Very app is not on this one. */
  qrUrl: string | null;
  expiresAt: string;
}

/** Start binding a key to a human. KYA opens a registration approval the person completes in the Very app. */
export async function registerInit(
  challenge: AgentChallenge,
  fetchImpl: Fetch,
): Promise<{ ok: true; start: RegisterStart } | { ok: false; error: 'already_registered' | 'rejected'; detail: string }> {
  const r = await call<KyaApproval & KyaError>(fetchImpl, 'POST', '/v1/registrations', {
    device_id: challenge.deviceId,
    public_key: challenge.publicKey,
    proof: { message: challenge.message, signature: challenge.signature, timestamp: challenge.timestamp },
  });
  if (r.status === 409) {
    const code = r.body?.error ?? '';
    if (code === 'agent_exists' || code === 'key_already_registered') return { ok: false, error: 'already_registered', detail: code };
    return { ok: false, error: 'rejected', detail: r.body?.message ?? code ?? 'HTTP 409' };
  }
  if (r.status !== 201 && r.status !== 200) return { ok: false, error: 'rejected', detail: r.body?.message ?? r.body?.error ?? `HTTP ${r.status}` };
  const id = r.body?.approval_id;
  const url = r.body?.links?.app_link || r.body?.links?.qr_url;
  if (typeof id !== 'string' || typeof url !== 'string') throw new Ag9Unavailable('registrations: no approval in reply');
  return { ok: true, start: { sessionId: id, registrationUrl: url, qrUrl: r.body?.links?.qr_url ?? null, expiresAt: r.body?.expires_at ?? '' } };
}

export type RegisterStatus = 'pending' | 'completed' | 'expired' | 'failed';

/** Where a registration approval stands, and the owner it named once completed. */
export async function registerStatus(sessionId: string, fetchImpl: Fetch): Promise<{ status: RegisterStatus | 'unknown'; humanId?: string; failureReason?: string }> {
  const r = await call<KyaApproval>(fetchImpl, 'GET', `/v1/approvals/${encodeURIComponent(sessionId)}`);
  if (r.status === 404) return { status: 'unknown' };
  const s = r.body?.status;
  if (s !== 'pending' && s !== 'completed' && s !== 'expired' && s !== 'failed') return { status: 'unknown' };
  const humanId = humanIdOf(r.body?.result?.agent);
  return { status: s, ...(humanId ? { humanId } : {}), ...(r.body?.failure_reason ? { failureReason: r.body.failure_reason } : {}) };
}

/**
 * The action digest a palm approval binds to. Canonical JSON (sorted keys),
 * sha256, base64url — computed here and only here, so the hash the person
 * approves and the hash we later check are the same bytes.
 */
export async function actionHash(action: Record<string, unknown>): Promise<string> {
  const canonical = JSON.stringify(sortKeys(action));
  return toB64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical))));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

export interface AttestationStart {
  sessionId: string;
  verificationUrl: string;
  qrUrl: string | null;
  expiresAt?: string;
}

/**
 * Open a palm approval for one action. Only the agent (here, the person's
 * phone) can open it: the proof is its signature over the approval message,
 * which binds the audience, the action hash and the description.
 */
export async function attestationInit(
  input: { deviceId: string; audience: string; actionHash: string; description: string; proof: { message: string; signature: string; timestamp: number } },
  fetchImpl: Fetch,
): Promise<{ ok: true; start: AttestationStart } | { ok: false; error: 'agent_unregistered' | 'invalid_proof' | 'owner_suspended' | 'rejected'; detail: string }> {
  const r = await call<KyaApproval & KyaError>(fetchImpl, 'POST', '/v1/approvals', {
    device_id: input.deviceId,
    audience: input.audience,
    action_hash: input.actionHash,
    action_description: input.description.slice(0, 200),
    proof: input.proof,
  });
  const code = r.body?.error ?? '';
  const detail = r.body?.message ?? code ?? `HTTP ${r.status}`;
  if (r.status === 404) return { ok: false, error: 'agent_unregistered', detail };
  if (r.status === 403) return { ok: false, error: code === 'owner_suspended' ? 'owner_suspended' : 'invalid_proof', detail };
  if (r.status !== 201 && r.status !== 200) return { ok: false, error: 'rejected', detail };
  const id = r.body?.approval_id;
  const url = r.body?.links?.app_link || r.body?.links?.qr_url;
  if (typeof id !== 'string' || typeof url !== 'string') throw new Ag9Unavailable('approvals: no approval in reply');
  return { ok: true, start: { sessionId: id, verificationUrl: url, qrUrl: r.body?.links?.qr_url ?? null, expiresAt: r.body?.expires_at } };
}

export type AttestationPoll =
  | { status: 'pending' }
  | { status: 'approved'; authorization: string }
  | { status: 'expired' | 'failed' | 'unknown'; reason?: string };

/** Poll one approval. Completed means the owner's palm landed and KYA minted the authorization. */
export async function attestationStatus(sessionId: string, fetchImpl: Fetch): Promise<AttestationPoll> {
  const r = await call<KyaApproval>(fetchImpl, 'GET', `/v1/approvals/${encodeURIComponent(sessionId)}`);
  if (r.status === 404) return { status: 'unknown' };
  const s = r.body?.status;
  if (s === 'completed') {
    const authorization = r.body?.result?.authorization;
    if (typeof authorization === 'string' && authorization) return { status: 'approved', authorization };
    console.log(`[ag9] approval completed but no authorization in result; fields present: ${Object.keys(r.body?.result ?? {}).sort().join(', ') || 'none'}`);
    return { status: 'unknown' };
  }
  if (s === 'expired' || s === 'failed') return { status: s, ...(r.body?.failure_reason ? { reason: r.body.failure_reason } : {}) };
  return { status: 'pending' };
}

export interface ActionVerdict {
  valid: boolean;
  humanId?: string;
  reasons: string[];
}

/**
 * The only call that turns a palm approval into trust. KYA checks the agent's
 * action token (signed by the phone, naming our audience and the action hash
 * we computed), the human authorization against that same agent, owner,
 * audience and action, and replay. We send what we expect and gate on `valid`.
 */
export async function verifyAction(
  input: { actionToken: string; audience: string; actionHash: string; authorization: string },
  fetchImpl: Fetch,
): Promise<ActionVerdict> {
  const r = await call<{ valid?: boolean; owner_id?: string; reason_codes?: unknown } & KyaError>(fetchImpl, 'POST', '/v1/actions/verify', {
    action_token: input.actionToken,
    expected_aud: input.audience,
    expected_action_hash: input.actionHash,
    human_authorization: input.authorization,
    require_human_authorization: true,
  });
  if (r.status !== 200) throw new Ag9Unavailable(`actions/verify ${r.status}${r.body?.error ? ` ${r.body.error}` : ''}`);
  const reasons = Array.isArray(r.body?.reason_codes) ? r.body.reason_codes.filter((x): x is string => typeof x === 'string') : [];
  const humanId = humanIdOf(r.body);
  return { valid: r.body?.valid === true, ...(humanId ? { humanId } : {}), reasons };
}
