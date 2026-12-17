/**
 * Short-lived, scoped, HMAC-SHA256-signed session tokens.
 *
 * Format: base64url(JSON payload) + "." + base64url(HMAC-SHA256 signature).
 * No long-lived secrets ever leave the Worker: clients hold only these
 * expiring tokens; the signing secret stays in the Worker environment.
 */

/**
 * Roles. 'desktop' and 'phone' are the relay session roles. 'agent' is an
 * MCP client (Grok Bot, Claude) acting for one account through the
 * connector: its token names the account (`uid`), the client and the token
 * family it belongs to, and carries calendar scopes only — never `relay:*`,
 * so a connected assistant cannot drive a paired desktop, and a paired
 * desktop cannot read a calendar. The managed model proxy used to mint 'ai'
 * tokens here; since 1.1 it authenticates Firebase ID tokens instead
 * (src/auth.ts), so an old 'ai' token is simply invalid now.
 */
export type Role = 'desktop' | 'phone' | 'agent';

const ROLES: readonly Role[] = ['desktop', 'phone', 'agent'];

export interface TokenPayload {
  /** Relay session this token is bound to; for an agent, the token family (the connection). */
  sessionId: string;
  role: Role;
  /** Scopes granted to this token. */
  scope: string[];
  /** Issued-at, unix seconds. */
  iat: number;
  /** Expiry, unix seconds. */
  exp: number;
  /** Agent tokens only: the account the assistant acts for. */
  uid?: string;
  /** Agent tokens only: the registered OAuth client. */
  clientId?: string;
}

/** Tokens are short-lived; clients re-pair (or later, refresh) when they lapse. */
export const TOKEN_TTL_SECONDS = 12 * 60 * 60; // 12h

export const AGENT_SCOPES = ['calendar:read', 'calendar:propose', 'contacts:read', 'contacts:propose', 'notes:read'] as const;

export const SCOPES: Record<Role, string[]> = {
  // Desktop connects outbound only: receives commands, posts results.
  desktop: ['relay:receive', 'relay:result'],
  // Phone sends commands and reads results.
  phone: ['relay:send', 'relay:read'],
  // A connected assistant: read the week, propose changes. Nothing relay-side.
  agent: [...AGENT_SCOPES],
};

export function scopesForRole(role: Role): string[] {
  return [...SCOPES[role]];
}

export function buildTokenPayload(
  sessionId: string,
  role: Role,
  nowMs: number,
  ttlSeconds: number = TOKEN_TTL_SECONDS,
  extra: { uid?: string; clientId?: string; scope?: string[] } = {},
): TokenPayload {
  const iat = Math.floor(nowMs / 1000);
  // A caller may narrow the role's scopes, never widen them.
  const allowed = scopesForRole(role);
  const scope = extra.scope ? extra.scope.filter((s) => allowed.includes(s)) : allowed;
  return {
    sessionId,
    role,
    scope,
    iat,
    exp: iat + ttlSeconds,
    ...(extra.uid ? { uid: extra.uid } : {}),
    ...(extra.clientId ? { clientId: extra.clientId } : {}),
  };
}

export function hasScope(payload: TokenPayload, scope: string): boolean {
  return payload.scope.includes(scope);
}

export function isExpired(payload: TokenPayload, nowMs: number): boolean {
  return Math.floor(nowMs / 1000) >= payload.exp;
}

// --- signing ---------------------------------------------------------------

const encoder = new TextEncoder();

function base64urlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64urlDecode(text: string): Uint8Array | null {
  try {
    const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function signToken(payload: TokenPayload, secret: string): Promise<string> {
  const body = base64urlEncode(encoder.encode(JSON.stringify(payload)));
  const key = await hmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(body));
  return `${body}.${base64urlEncode(new Uint8Array(sig))}`;
}

/**
 * Verify signature + expiry. Returns the payload when valid, null otherwise.
 * Uses crypto.subtle.verify for constant-time signature comparison.
 */
export async function verifyToken(
  token: string,
  secret: string,
  nowMs: number,
): Promise<TokenPayload | null> {
  const dot = token.indexOf('.');
  if (dot <= 0 || dot === token.length - 1) return null;
  const body = token.slice(0, dot);
  const sigBytes = base64urlDecode(token.slice(dot + 1));
  if (!sigBytes) return null;

  const key = await hmacKey(secret);
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes as unknown as ArrayBuffer & Uint8Array,
    encoder.encode(body),
  );
  if (!valid) return null;

  const payloadBytes = base64urlDecode(body);
  if (!payloadBytes) return null;
  let payload: TokenPayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as TokenPayload;
  } catch {
    return null;
  }
  if (
    typeof payload.sessionId !== 'string' ||
    !ROLES.includes(payload.role as Role) ||
    !Array.isArray(payload.scope) ||
    typeof payload.exp !== 'number'
  ) {
    return null;
  }
  if (isExpired(payload, nowMs)) return null;
  return payload;
}
