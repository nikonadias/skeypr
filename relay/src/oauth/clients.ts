/**
 * Dynamic client registration (RFC 7591) for MCP clients. Claude and Grok Bot
 * register themselves before the first authorization; there is no client
 * secret (public clients, PKCE), so registration is open but narrow: a name
 * and a list of exact redirect URIs, https or loopback only, and never an
 * OpenAI host (src/connect/vendors.ts, isBlockedRedirect).
 */
import { isBlockedRedirect } from '../connect/vendors';
import type { KVStore } from '../kv';
import { randomToken, sha256url, store, type ClientAuthMethod, type OAuthClient } from './store';

export const MAX_REDIRECTS = 10;
export const MAX_NAME = 64;

/**
 * A client's name is a label it chose for itself. It is shown to the person
 * on the consent page, in the app and in the log, so it is kept to plain
 * printable text: no control characters, no markup, one line, 64 characters.
 */
export function cleanClientName(raw: unknown): string {
  if (typeof raw !== 'string') return 'An assistant';
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f-\u009f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME)
    .trim();
  return cleaned || 'An assistant';
}

/** https anywhere; plain http only on the loopback host (desktop MCP clients). */
export function redirectUriAllowed(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.hash) return false;
  if (isBlockedRedirect(uri)) return false;
  if (url.protocol === 'https:') return url.hostname.length > 0;
  if (url.protocol === 'http:') return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  return false;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const isLoopback = (url: URL): boolean => url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);

/**
 * Does this redirect URI match one the client registered?
 *
 * Exact, except on the loopback interface, where RFC 8252 §7.3 says to ignore
 * the port: a desktop client binds an ephemeral port at the moment it needs
 * one, so the port it registered with is rarely the port it comes back on.
 * Claude Code is exactly this case, and exact matching turns it away. The
 * host and path still have to match, the target is still a server on the
 * person's own machine, and PKCE still protects the code.
 */
export function redirectMatches(registered: string[], candidate: string): boolean {
  if (registered.includes(candidate)) return true;
  let want: URL;
  try {
    want = new URL(candidate);
  } catch {
    return false;
  }
  if (!isLoopback(want)) return false;
  return registered.some((uri) => {
    try {
      const have = new URL(uri);
      return isLoopback(have) && have.pathname === want.pathname && have.search === want.search;
    } catch {
      return false;
    }
  });
}

export interface RegistrationInput {
  client_name?: unknown;
  redirect_uris?: unknown;
  token_endpoint_auth_method?: unknown;
  grant_types?: unknown;
}

export type RegistrationOutcome =
  | { ok: true; client: OAuthClient; clientSecret?: string }
  | { ok: false; error: 'invalid_redirect_uri' | 'invalid_client_metadata'; description: string };

export function validateRegistration(input: RegistrationInput, nowMs: number): RegistrationOutcome {
  const uris = Array.isArray(input.redirect_uris) ? input.redirect_uris : [];
  if (uris.length === 0 || uris.length > MAX_REDIRECTS || !uris.every((u) => typeof u === 'string')) {
    return { ok: false, error: 'invalid_redirect_uri', description: 'redirect_uris must list 1 to 10 URIs' };
  }
  const blocked = (uris as string[]).find((u) => isBlockedRedirect(u));
  if (blocked) return { ok: false, error: 'invalid_redirect_uri', description: 'OpenAI services cannot connect to Skeypr' };
  const bad = (uris as string[]).find((u) => !redirectUriAllowed(u));
  if (bad) return { ok: false, error: 'invalid_redirect_uri', description: `redirect URI not allowed: ${bad}` };
  // Public clients with PKCE are the happy path (Claude, Cursor). Some
  // connector UIs only know how to hold a client secret (2026-11-01, Eli
  // trying Grok and others); those get one. PKCE is still required either way.
  const method = input.token_endpoint_auth_method === undefined ? 'none' : input.token_endpoint_auth_method;
  if (method !== 'none' && method !== 'client_secret_post' && method !== 'client_secret_basic') {
    return { ok: false, error: 'invalid_client_metadata', description: 'token_endpoint_auth_method must be none, client_secret_post or client_secret_basic' };
  }
  const name = cleanClientName(input.client_name);
  return {
    ok: true,
    client: { client_id: randomToken(16), client_name: name, redirect_uris: uris as string[], created_at: nowMs, ...(method === 'none' ? {} : { auth_method: method as ClientAuthMethod }) },
  };
}

/** RFC 7591 response body for a freshly registered client. */
export function registrationResponse(client: OAuthClient, clientSecret?: string): Record<string, unknown> {
  return {
    client_id: client.client_id,
    client_name: client.client_name,
    redirect_uris: client.redirect_uris,
    token_endpoint_auth_method: client.auth_method ?? 'none',
    // Shown once, at registration; the relay keeps only its hash. 0 = never expires.
    ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    client_id_issued_at: Math.floor(client.created_at / 1000),
  };
}

export async function registerClient(kv: KVStore, input: RegistrationInput, nowMs: number): Promise<RegistrationOutcome> {
  const outcome = validateRegistration(input, nowMs);
  if (!outcome.ok) return outcome;
  if (outcome.client.auth_method) {
    const clientSecret = randomToken(32);
    const client = { ...outcome.client, secret_hash: await sha256url(clientSecret) };
    await store.putClient(kv, client);
    return { ok: true, client, clientSecret };
  }
  await store.putClient(kv, outcome.client);
  return outcome;
}
