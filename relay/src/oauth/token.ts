/**
 * The token endpoint (RFC 6749 §4.1.3 and §6), revocation (RFC 7009), and
 * the check every connector call runs: is this bearer a live agent token of
 * a connection that has not been disconnected?
 *
 * Access tokens are the relay's HMAC tokens (src/tokens.ts) with role 'agent',
 * one hour. Refresh tokens are opaque, stored by hash, rotated on every use;
 * presenting a refresh token that has already been rotated is treated as
 * theft and revokes the whole family (RFC 6819 §5.2.2.3).
 */
import type { KVStore } from '../kv';
import { buildTokenPayload, signToken, verifyToken, type TokenPayload } from '../tokens';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  pkceMatches,
  randomToken,
  sha256url,
  store,
  type RefreshRecord,
  type TokenFamily,
} from './store';

export interface TokenSuccess {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

/** A connection that just died, so the caller can drop it from the app's list too. */
export interface RevokedConnection {
  family: string;
  uid: string;
}

export type TokenOutcome =
  | {
      ok: true;
      body: TokenSuccess;
      /** Set on a first exchange so the caller can record the connection for the app to show. */
      connection?: { family: string; uid: string; clientId: string; clientName: string; scope: string[]; createdAt: number; redirectUri: string };
    }
  | TokenFailure;

export interface TokenFailure {
  ok: false;
  status: 400 | 401;
  error: string;
  description: string;
  /** Set when this failure also burned a connection (reuse detection), so the app's list can catch up. */
  revoked?: RevokedConnection;
}

const fail = (error: string, description: string, status: 400 | 401 = 400): TokenFailure => ({ ok: false, status, error, description });

/**
 * A confidential client proves itself before anything else is looked at. A
 * public client (no secret on record) is never asked for one, so a secret
 * presented by mistake is ignored rather than refused.
 */
async function clientAuthFailure(kv: KVStore, clientId: string, presented: string | undefined): Promise<TokenFailure | null> {
  const client = await store.getClient(kv, clientId);
  if (!client?.secret_hash) return null;
  if (!presented) return fail('invalid_client', 'This client registered with a secret; send client_secret (post) or HTTP Basic credentials.', 401);
  if ((await sha256url(presented)) !== client.secret_hash) return fail('invalid_client', 'client_secret does not match.', 401);
  return null;
}

async function issue(
  kv: KVStore,
  secret: string,
  nowMs: number,
  family: string,
  fam: TokenFamily,
): Promise<TokenSuccess> {
  const refresh = randomToken(32);
  const hash = await sha256url(refresh);
  const record: RefreshRecord = { family, uid: fam.uid, clientId: fam.clientId, scope: fam.scope, createdAt: nowMs };
  await store.putRefresh(kv, hash, record);
  await store.putFamily(kv, family, { ...fam, currentRefresh: hash, lastUsedAt: nowMs });
  const payload = buildTokenPayload(family, 'agent', nowMs, ACCESS_TOKEN_TTL_SECONDS, {
    uid: fam.uid,
    clientId: fam.clientId,
    scope: fam.scope,
  });
  return {
    access_token: await signToken(payload, secret),
    token_type: 'Bearer',
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: refresh,
    scope: fam.scope.join(' '),
  };
}

export async function exchangeCode(
  form: Record<string, string>,
  kv: KVStore,
  secret: string,
  nowMs: number,
): Promise<TokenOutcome> {
  const code = form.code ?? '';
  const clientId = form.client_id ?? '';
  const verifier = form.code_verifier ?? '';
  if (!code || !clientId || !verifier) return fail('invalid_request', 'code, client_id and code_verifier are required');
  const unauthenticated = await clientAuthFailure(kv, clientId, form.client_secret);
  if (unauthenticated) return unauthenticated;
  const record = await store.takeCode(kv, code);
  if (!record) return fail('invalid_grant', 'The code is unknown, used, or expired.');
  if (record.clientId !== clientId) return fail('invalid_grant', 'The code was issued to a different client.');
  if (form.redirect_uri !== undefined && form.redirect_uri !== record.redirectUri) return fail('invalid_grant', 'redirect_uri does not match.');
  if (!(await pkceMatches(verifier, record.challenge))) return fail('invalid_grant', 'PKCE verification failed.');
  const client = await store.getClient(kv, clientId);
  const fam: TokenFamily = {
    uid: record.uid,
    clientId,
    clientName: client?.client_name ?? 'An assistant',
    scope: record.scope,
    createdAt: nowMs,
    lastUsedAt: nowMs,
    currentRefresh: '',
  };
  return {
    ok: true,
    body: await issue(kv, secret, nowMs, record.family, fam),
    connection: { family: record.family, uid: fam.uid, clientId, clientName: fam.clientName, scope: fam.scope, createdAt: nowMs, redirectUri: record.redirectUri },
  };
}

/**
 * Asks the per-account object whether a family is still connected. KV cannot
 * answer that: a stale read here, written back by issue(), would erase a
 * revocation and bring a disconnected assistant back.
 */
export type FamilyLive = (family: string, uid: string) => Promise<boolean>;

export async function refreshGrant(
  form: Record<string, string>,
  kv: KVStore,
  secret: string,
  nowMs: number,
  isLive?: FamilyLive,
): Promise<TokenOutcome> {
  const presented = form.refresh_token ?? '';
  const clientId = form.client_id ?? '';
  if (!presented || !clientId) return fail('invalid_request', 'refresh_token and client_id are required');
  const unauthenticated = await clientAuthFailure(kv, clientId, form.client_secret);
  if (unauthenticated) return unauthenticated;
  const hash = await sha256url(presented);
  const record = await store.getRefresh(kv, hash);
  if (!record) return fail('invalid_grant', 'The refresh token is unknown or expired.', 401);
  if (record.clientId !== clientId) return fail('invalid_grant', 'The refresh token belongs to a different client.', 401);
  const fam = await store.getFamily(kv, record.family);
  if (!fam || fam.revokedAt) {
    await store.deleteRefresh(kv, hash);
    return fail('invalid_grant', 'This connection was disconnected.', 401);
  }
  if (fam.currentRefresh !== hash) {
    // A rotated-out token came back: somebody has a copy. Burn the connection
    // (RFC 6819 §5.2.2.3). This is why rotation keeps the old record instead
    // of deleting it — a deleted one is indistinguishable from an unknown
    // token, and a replay would pass unnoticed.
    await store.putFamily(kv, record.family, { ...fam, revokedAt: nowMs });
    await store.deleteRefresh(kv, hash);
    return {
      ...fail('invalid_grant', 'The refresh token was already used; the connection has been disconnected for safety.', 401),
      revoked: { family: record.family, uid: fam.uid },
    };
  }
  // Asked on both sides of issue(): a disconnect landing during it would
  // otherwise be overwritten by the family this call holds.
  const dead = async (): Promise<TokenFailure | null> => {
    if (!isLive) return null;
    let live: boolean;
    try {
      live = await isLive(record.family, fam.uid);
    } catch {
      return fail('temporarily_unavailable', 'Try again in a moment.');
    }
    if (live) return null;
    await revokeFamily(kv, record.family, nowMs);
    await store.deleteRefresh(kv, hash);
    return fail('invalid_grant', 'This connection was disconnected.', 401);
  };
  const before = await dead();
  if (before) return before;
  const body = await issue(kv, secret, nowMs, record.family, fam);
  const after = await dead();
  return after ?? { ok: true, body };
}

/**
 * RFC 7009: always report success whether or not the token meant anything.
 * Returns the connection it killed (family + uid) so the caller can drop it
 * from the app's Connected-assistants list too — an assistant revoking its own
 * token should not linger there as a dead entry. Null when nothing was revoked.
 */
export async function revokeToken(token: string, kv: KVStore, secret: string, nowMs: number): Promise<RevokedConnection | null> {
  if (!token) return null;
  const hash = await sha256url(token);
  const asRefresh = await store.getRefresh(kv, hash);
  const payload = asRefresh ? null : await verifyToken(token, secret, nowMs);
  const family = asRefresh?.family ?? payload?.sessionId;
  if (!family) return null;
  await revokeFamily(kv, family, nowMs);
  // The uid comes from whichever kind of token was presented; fall back to the
  // family record for a token that carried none.
  const uid = asRefresh?.uid ?? payload?.uid ?? (await store.getFamily(kv, family))?.uid;
  return uid ? { family, uid } : null;
}

export async function revokeFamily(kv: KVStore, family: string, nowMs: number): Promise<void> {
  const fam = await store.getFamily(kv, family);
  if (!fam) return;
  if (fam.currentRefresh) await store.deleteRefresh(kv, fam.currentRefresh);
  await store.putFamily(kv, family, { ...fam, revokedAt: fam.revokedAt ?? nowMs, currentRefresh: '' });
}

export interface AgentIdentity {
  uid: string;
  clientId: string;
  family: string;
  scope: string[];
  clientName: string;
}

/**
 * The bearer on a connector call: a valid, unexpired agent token whose family
 * is still connected. Anything else is null — the caller answers 401 with the
 * resource metadata so a client can start the flow.
 */
export async function authenticateAgent(
  bearer: string | null,
  kv: KVStore,
  secret: string,
  nowMs: number,
): Promise<AgentIdentity | null> {
  if (!bearer) return null;
  const payload: TokenPayload | null = await verifyToken(bearer, secret, nowMs);
  if (!payload || payload.role !== 'agent' || !payload.uid || !payload.clientId) return null;
  const fam = await store.getFamily(kv, payload.sessionId);
  if (!fam || fam.revokedAt || fam.uid !== payload.uid) return null;
  return { uid: payload.uid, clientId: payload.clientId, family: payload.sessionId, scope: payload.scope, clientName: fam.clientName };
}
