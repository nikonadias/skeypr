/**
 * Routes for the authorization server and its discovery documents. Called
 * from the Worker's fetch before the other routes; returns null when the
 * path is not one of ours.
 *
 * CORS is open on these routes on purpose: browser-based MCP clients
 * (claude.ai, cursor.com) fetch the metadata and the token endpoint
 * cross-origin, and nothing here is authenticated by cookie.
 */
import type { KVStore } from '../kv';
import { authorizePage, completeAuthorize, errorPage, parseAuthorizeRequest, pollAuthorize, type ConnectGate } from './authorize';
import { registerClient, registrationResponse } from './clients';
import { authorizationServerMetadata, protectedResourceMetadata } from './metadata';
import { overLimit } from './store';
import { exchangeCode, refreshGrant, revokeToken } from './token';

export interface OAuthEnv {
  PAIRINGS: KVStore;
  TOKEN_SECRET: string;
  FIREBASE_PROJECT_ID?: string;
  /** JSON of the Firebase web config (public values). */
  FIREBASE_WEB_CONFIG?: string;
  /** "true" once the Apple provider is enabled in Firebase; the button is hidden until then. */
  FIREBASE_APPLE_ENABLED?: string;
  /** Overrides the issuer derived from the request origin (tests, custom domain). */
  OAUTH_ISSUER?: string;
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version',
  'access-control-max-age': '86400',
};

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS, ...headers },
  });

const html = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      // The consent screen is the one page a human looks at, and the one place a
      // clickjacked Allow or a TLS downgrade would actually cost something. Both
      // are shut: framing is refused two ways (the header and the CSP), and HSTS
      // forbids a downgrade to http on this host.
      'x-frame-options': 'DENY',
      'strict-transport-security': 'max-age=31536000; includeSubDomains',
      'content-security-policy':
        "default-src 'none'; script-src 'unsafe-inline' https://www.gstatic.com; connect-src 'self' https://*.googleapis.com https://*.firebaseapp.com https://*.firebaseio.com https://*.google.com; frame-src https://*.firebaseapp.com https://*.google.com; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    },
  });

export interface OAuthHooks {
  /** Called once, when an authorization code becomes a connection. */
  onConnection?(connection: {
    family: string;
    uid: string;
    clientId: string;
    clientName: string;
    scope: string[];
    createdAt: number;
    /** Where the code was delivered — the only thing about the client that cannot be faked. */
    redirectUri: string;
  }): Promise<void>;
  /** Called when a connection's tokens die on their own (RFC 7009 revoke, or reuse detection), so the app's list can drop it. */
  onRevoke?(revoked: { family: string; uid: string }): Promise<void>;
  /** The source of truth for whether a family is still connected. */
  familyLive?(family: string, uid: string): Promise<boolean>;
  /** The account's connect gate: whether a signed-in assistant may connect now or must wait for the phone. */
  gate?: ConnectGate;
}

/** Recording a connection change must never turn a token response into an error. */
async function runHook(label: string, fn: (() => Promise<void>) | undefined): Promise<void> {
  if (!fn) return;
  try {
    await fn();
  } catch (e) {
    console.log(`[oauth] ${label} hook failed: ${String(e)}`);
  }
}

export function issuerFor(request: Request, env: OAuthEnv): string {
  if (env.OAUTH_ISSUER) return env.OAUTH_ISSUER.replace(/\/$/, '');
  const url = new URL(request.url);
  return `${url.protocol}//${url.host}`;
}

function clientIp(request: Request): string {
  return request.headers.get('cf-connecting-ip') ?? request.headers.get('x-forwarded-for') ?? 'unknown';
}

/** Form-encoded or JSON body → flat string map. */
async function readForm(request: Request): Promise<Record<string, string>> {
  const type = request.headers.get('content-type') ?? '';
  const out: Record<string, string> = {};
  try {
    if (type.includes('application/json')) {
      const body = (await request.json()) as Record<string, unknown>;
      for (const [k, v] of Object.entries(body ?? {})) if (typeof v === 'string') out[k] = v;
    } else {
      const text = await request.text();
      for (const [k, v] of new URLSearchParams(text)) out[k] = v;
    }
  } catch {
    // an unreadable body is just an empty form; the handlers say what is missing
  }
  return out;
}

function firebaseConfig(env: OAuthEnv): Record<string, string> | null {
  if (!env.FIREBASE_WEB_CONFIG) return null;
  try {
    const parsed = JSON.parse(env.FIREBASE_WEB_CONFIG) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) if (typeof v === 'string') out[k] = v;
    return out.apiKey && out.projectId && out.appId ? out : null;
  } catch {
    return null;
  }
}

export const OAUTH_PATHS = new Set([
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-authorization-server',
  '/oauth/register',
  '/oauth/authorize',
  '/oauth/authorize/complete',
  '/oauth/authorize/pending',
  '/oauth/token',
  '/oauth/revoke',
]);

export async function handleOAuth(
  request: Request,
  env: OAuthEnv,
  nowMs: number,
  hooks: OAuthHooks = {},
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!OAUTH_PATHS.has(path)) return null;
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const issuer = issuerFor(request, env);
  const kv = env.PAIRINGS;

  if (path.startsWith('/.well-known/oauth-protected-resource')) return json(protectedResourceMetadata(issuer));
  if (path === '/.well-known/oauth-authorization-server') return json(authorizationServerMetadata(issuer));

  if (path === '/oauth/register') {
    if (request.method !== 'POST') return json({ error: 'invalid_request' }, 405);
    if (await overLimit(kv, clientIp(request), nowMs, 20)) return json({ error: 'rate_limited' }, 429, { 'retry-after': '60' });
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return json({ error: 'invalid_client_metadata', error_description: 'body must be JSON' }, 400);
    }
    // The client record is a KV write. When KV refuses it (the daily write
    // quota, an outage) the Worker used to throw: Cloudflare answered 1101 and
    // Claude said "Couldn't register with the sign-in service". Log the real
    // error so it can be read in Workers Logs, and answer a 503 the client
    // can retry.
    let outcome: Awaited<ReturnType<typeof registerClient>>;
    try {
      outcome = await registerClient(kv, body, nowMs);
    } catch (e) {
      console.log(`[oauth] register: client store write failed: ${String(e)}`);
      return json({ error: 'temporarily_unavailable', error_description: 'Registration storage is unavailable. Try again shortly.' }, 503, { 'retry-after': '60' });
    }
    if (!outcome.ok) return json({ error: outcome.error, error_description: outcome.description }, 400);
    return json(registrationResponse(outcome.client, outcome.clientSecret), 201);
  }

  if (path === '/oauth/authorize') {
    if (request.method !== 'GET') return html(errorPage('Not allowed', 'The authorize endpoint takes a GET.'), 405);
    const config = firebaseConfig(env);
    if (!config) return html(errorPage('Connecting is not set up', 'This Skeypr server has no sign-in configuration yet.'), 503);
    const parsed = await parseAuthorizeRequest(url.searchParams, kv, issuer);
    if (!parsed.ok) {
      console.log(`[oauth] authorize refused: ${parsed.error} client=${(url.searchParams.get('client_id') ?? '').slice(0, 6)}… redirect=${(() => { try { return new URL(url.searchParams.get('redirect_uri') ?? '').host; } catch { return 'none'; } })()} ua=${(request.headers.get('user-agent') ?? '').slice(0, 60)}`);
      return html(errorPage('This connection request is not valid', parsed.description), 400);
    }
    return html(authorizePage(parsed, { firebaseConfig: config, appleEnabled: env.FIREBASE_APPLE_ENABLED === 'true' }));
  }

  if (path === '/oauth/authorize/complete') {
    if (request.method !== 'POST') return json({ error: 'invalid_request' }, 405);
    if (await overLimit(kv, clientIp(request), nowMs, 30)) return json({ error: 'rate_limited' }, 429, { 'retry-after': '60' });
    let body: { idToken?: unknown; request?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return json({ error: 'invalid_request', error_description: 'body must be JSON' }, 400);
    }
    const outcome = await completeAuthorize(body, kv, env.FIREBASE_PROJECT_ID, issuer, nowMs, hooks.gate);
    if (!outcome.ok) return json({ error: outcome.error, error_description: outcome.description }, outcome.status);
    if ('pending' in outcome) return json({ pending: outcome.pending, expiresAt: outcome.expiresAt });
    return json({ redirect: outcome.redirect });
  }

  if (path === '/oauth/authorize/pending') {
    if (request.method !== 'POST') return json({ error: 'invalid_request' }, 405);
    if (!hooks.gate) return json({ error: 'not_found' }, 404);
    if (await overLimit(kv, clientIp(request), nowMs, 60)) return json({ error: 'rate_limited' }, 429, { 'retry-after': '60' });
    let body: { idToken?: unknown; id?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return json({ error: 'invalid_request', error_description: 'body must be JSON' }, 400);
    }
    const outcome = await pollAuthorize(body, kv, env.FIREBASE_PROJECT_ID, nowMs, hooks.gate);
    if (!outcome.ok) return json({ error: outcome.error, error_description: outcome.description }, outcome.status);
    return json(outcome.status === 'pending' ? { status: 'pending', expiresAt: outcome.expiresAt } : { status: outcome.status, redirect: outcome.redirect });
  }

  if (path === '/oauth/token') {
    if (request.method !== 'POST') return json({ error: 'invalid_request' }, 405);
    if (await overLimit(kv, clientIp(request), nowMs, 60)) return json({ error: 'rate_limited' }, 429, { 'retry-after': '60' });
    const form = await readForm(request);
    // client_secret_basic: the credentials ride in the Authorization header.
    const basic = request.headers.get('authorization') ?? '';
    if (/^basic /i.test(basic)) {
      try {
        const [id, ...rest] = atob(basic.slice(6).trim()).split(':');
        if (id && !form.client_id) form.client_id = decodeURIComponent(id);
        if (rest.length && !form.client_secret) form.client_secret = decodeURIComponent(rest.join(':'));
      } catch {
        // malformed header: the handlers say what is missing
      }
    }
    const outcome =
      form.grant_type === 'authorization_code'
        ? await exchangeCode(form, kv, env.TOKEN_SECRET, nowMs)
        : form.grant_type === 'refresh_token'
          ? await refreshGrant(form, kv, env.TOKEN_SECRET, nowMs, hooks.familyLive)
          : { ok: false as const, status: 400 as const, error: 'unsupported_grant_type', description: 'authorization_code or refresh_token' };
    if (!outcome.ok) {
      // Reuse detection burned the connection: drop it from the app's list too.
      const revoked = 'revoked' in outcome ? outcome.revoked : undefined;
      if (revoked) await runHook('onRevoke', () => hooks.onRevoke!(revoked));
      return json({ error: outcome.error, error_description: outcome.description }, outcome.status);
    }
    // The connection is what the person sees in Settings; recording it must
    // never cost them the token they just earned, so a failure here is logged
    // and swallowed rather than surfaced as a token error.
    if (outcome.connection) await runHook('onConnection', () => hooks.onConnection!(outcome.connection!));
    return json(outcome.body);
  }

  if (path === '/oauth/revoke') {
    if (request.method !== 'POST') return json({ error: 'invalid_request' }, 405);
    const form = await readForm(request);
    const revoked = await revokeToken(form.token ?? '', kv, env.TOKEN_SECRET, nowMs);
    // The assistant asked to disconnect itself; honor it fully by clearing the
    // connection from the person's list, not just killing the token.
    if (revoked) await runHook('onRevoke', () => hooks.onRevoke!(revoked));
    return new Response(null, { status: 200, headers: CORS });
  }

  return null;
}
