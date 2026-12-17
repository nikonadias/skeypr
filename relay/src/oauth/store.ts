/**
 * The OAuth authorization server's storage and crypto primitives, kept pure
 * and small so the handlers read like the RFCs they implement.
 *
 * Everything lives in the PAIRINGS KV namespace under `oauth:` keys:
 *   oauth:client:<client_id>   registered MCP client (RFC 7591)
 *   oauth:code:<code>          authorization code, 10 minutes, single use
 *   oauth:refresh:<sha256>     refresh token by hash, 90 days, rotated on use
 *   oauth:family:<family>      one connection = one token family (revocable)
 *   oauth:rl:<ip>:<minute>     best-effort per-IP counters on the public routes
 *
 * KV is eventually consistent (about a minute across edges). Codes are
 * deleted on use, and refresh rotation invalidates by hash, so a race window
 * is bounded to that minute and never widens a token's reach; revocation is
 * also enforced against the strongly consistent per-user object: the connector
 * asks it on every call and on every refresh.
 */
import type { KVStore } from '../kv';

export const SCOPE_READ = 'calendar:read';
export const SCOPE_PROPOSE = 'calendar:propose';
export const SCOPE_CONTACTS_READ = 'contacts:read';
export const SCOPE_CONTACTS_PROPOSE = 'contacts:propose';
/** Call notes and the touch log. Read only: an assistant cannot write the person's notes. */
export const SCOPE_NOTES_READ = 'notes:read';
export const AGENT_SCOPES = [SCOPE_READ, SCOPE_PROPOSE, SCOPE_CONTACTS_READ, SCOPE_CONTACTS_PROPOSE, SCOPE_NOTES_READ] as const;
/** What a client gets when it asks for nothing in particular: the calendar, never contacts or notes. */
export const DEFAULT_AGENT_SCOPES = [SCOPE_READ, SCOPE_PROPOSE] as const;

export const CODE_TTL_SECONDS = 10 * 60;
export const REFRESH_TTL_SECONDS = 90 * 24 * 60 * 60;
export const CLIENT_TTL_SECONDS = 365 * 24 * 60 * 60;
export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;

export type ClientAuthMethod = 'none' | 'client_secret_post' | 'client_secret_basic';

export interface OAuthClient {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  created_at: number;
  /** How the client authenticates at the token endpoint. Absent means a public client (none). */
  auth_method?: ClientAuthMethod;
  /** sha256url of the client secret, for a confidential client. The secret itself is never stored. */
  secret_hash?: string;
}

export interface AuthCode {
  uid: string;
  clientId: string;
  redirectUri: string;
  challenge: string;
  scope: string[];
  family: string;
  createdAt: number;
}

export interface TokenFamily {
  uid: string;
  clientId: string;
  clientName: string;
  scope: string[];
  createdAt: number;
  lastUsedAt: number;
  /** Hash of the refresh token that is currently valid; anything else is a replay. */
  currentRefresh: string;
  revokedAt?: number;
}

export interface RefreshRecord {
  family: string;
  uid: string;
  clientId: string;
  scope: string[];
  createdAt: number;
}

export const clientKey = (id: string) => `oauth:client:${id}`;
export const codeKey = (code: string) => `oauth:code:${code}`;
export const refreshKey = (hash: string) => `oauth:refresh:${hash}`;
export const familyKey = (family: string) => `oauth:family:${family}`;

const encoder = new TextEncoder();

export function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomToken(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return base64url(buf);
}

export async function sha256url(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return base64url(new Uint8Array(digest));
}

/** RFC 7636, S256 only: the verifier's SHA-256, base64url, must equal the challenge. */
export async function pkceMatches(verifier: string, challenge: string): Promise<boolean> {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const expected = await sha256url(verifier);
  if (expected.length !== challenge.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ challenge.charCodeAt(i);
  return diff === 0;
}

async function readJson<T>(kv: KVStore, key: string): Promise<T | null> {
  const raw = await kv.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export const store = {
  getClient: (kv: KVStore, id: string) => readJson<OAuthClient>(kv, clientKey(id)),
  putClient: (kv: KVStore, c: OAuthClient) =>
    kv.put(clientKey(c.client_id), JSON.stringify(c), { expirationTtl: CLIENT_TTL_SECONDS }),

  putCode: (kv: KVStore, code: string, record: AuthCode) =>
    kv.put(codeKey(code), JSON.stringify(record), { expirationTtl: CODE_TTL_SECONDS }),
  /** Read and burn: a code is good exactly once. */
  async takeCode(kv: KVStore, code: string): Promise<AuthCode | null> {
    const record = await readJson<AuthCode>(kv, codeKey(code));
    if (record) await kv.delete(codeKey(code));
    return record;
  },

  getFamily: (kv: KVStore, family: string) => readJson<TokenFamily>(kv, familyKey(family)),
  putFamily: (kv: KVStore, family: string, record: TokenFamily) =>
    kv.put(familyKey(family), JSON.stringify(record), { expirationTtl: REFRESH_TTL_SECONDS }),

  getRefresh: (kv: KVStore, hash: string) => readJson<RefreshRecord>(kv, refreshKey(hash)),
  putRefresh: (kv: KVStore, hash: string, record: RefreshRecord) =>
    kv.put(refreshKey(hash), JSON.stringify(record), { expirationTtl: REFRESH_TTL_SECONDS }),
  deleteRefresh: (kv: KVStore, hash: string) => kv.delete(refreshKey(hash)),
};

/**
 * Best-effort per-IP limiter for the public OAuth routes. KV has no atomic
 * increment, so this bounds abuse rather than counting exactly — which is all
 * a limiter in front of a sign-in page has to do.
 */
export async function overLimit(kv: KVStore, ip: string, nowMs: number, limit: number): Promise<boolean> {
  const key = `oauth:rl:${ip}:${Math.floor(nowMs / 60_000)}`;
  // A write-limited key is the limiter's problem, never the caller's 500.
  try {
    const count = Number((await kv.get(key)) ?? '0');
    if (count >= limit) return true;
    await kv.put(key, String(count + 1), { expirationTtl: 120 });
  } catch (e) {
    console.log(`[oauth] limiter unavailable: ${String(e)}`);
  }
  return false;
}
