import { beforeAll, describe, expect, it } from 'vitest';

import worker, { type Env } from '../src/index';
import { authenticateAgent } from '../src/oauth/token';
import { verifyToken } from '../src/tokens';
import { idToken, installTestJwks, MemoryConnectNamespace, MemoryKV, MemoryMeterNamespace, TEST_PROJECT } from './helpers';
import { app, approve, phoneFor, pollPending, setPlus } from './controlHelpers';

/**
 * The connector's authorization server, driven the way an MCP client drives
 * it: discovery → register → authorize (page) → complete (sign-in) → token →
 * refresh → revoke. What is pinned: nothing redirects to an unregistered URI,
 * PKCE is mandatory and checked, codes are single-use, refresh rotates and a
 * replay burns the connection, an agent token names one account and carries
 * no relay scope, and a disconnected family is dead everywhere.
 */

const ISSUER = 'https://relay.test';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    PAIRINGS: new MemoryKV() as unknown as KVNamespace,
    SESSION: {} as DurableObjectNamespace,
    METER: new MemoryMeterNamespace({}) as unknown as DurableObjectNamespace,
    CONNECT: new MemoryConnectNamespace() as unknown as DurableObjectNamespace,
    DRY_RUN: 'true',
    TOKEN_SECRET: 'test-token-secret',
    PAIR_SECRET: 'test-pair-secret',
    FIREBASE_PROJECT_ID: TEST_PROJECT,
    FIREBASE_WEB_CONFIG: JSON.stringify({ apiKey: 'AIzaWEB', authDomain: 'x.firebaseapp.com', projectId: TEST_PROJECT, appId: '1:1:web:1' }),
    ...overrides,
  };
}

const kvOf = (env: Env) => env.PAIRINGS as unknown as MemoryKV;

beforeAll(installTestJwks);

const b64url = (bytes: Uint8Array) => {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  return { verifier, challenge };
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${ISSUER}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

const form = (path: string, fields: Record<string, string>) =>
  new Request(`${ISSUER}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });

describe('registration when KV refuses the write', () => {
  it('answers 503 temporarily_unavailable instead of throwing', async () => {
    const env = makeEnv();
    kvOf(env).put = async () => {
      throw new Error('KV put() limit exceeded for the day.');
    };
    const res = await worker.fetch(post('/oauth/register', { client_name: 'Claude', redirect_uris: [REDIRECT] }), env);
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('60');
    expect(((await res.json()) as Record<string, unknown>).error).toBe('temporarily_unavailable');
  });
});

async function register(env: Env, name = 'Claude', redirects: string[] = [REDIRECT]) {
  const res = await worker.fetch(post('/oauth/register', { client_name: name, redirect_uris: redirects }), env);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

function authorizeUrl(clientId: string, challenge: string, extra: Record<string, string> = {}) {
  const u = new URL(`${ISSUER}/oauth/authorize`);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('redirect_uri', REDIRECT);
  u.searchParams.set('code_challenge', challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  u.searchParams.set('state', 'xyz');
  for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v);
  return u.toString();
}

/** The whole happy path up to a code, as the page would do it. */
async function getCode(env: Env, uid = 'user-one') {
  const { verifier, challenge } = await pkce();
  const reg = await register(env);
  const clientId = reg.body.client_id as string;
  const request = {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'calendar:read calendar:propose',
    state: 'xyz',
  };
  // The account's phone says yes on the consent page's behalf — the gate is on by default, and Plus is needed.
  await setPlus(env, uid, 'plus');
  const phone = await phoneFor(env, uid);
  const res = await worker.fetch(post('/oauth/authorize/complete', { idToken: await idToken(uid), request }), env);
  let body = (await res.json()) as { redirect?: string; pending?: string };
  let status = res.status;
  if (body.pending) {
    const got = await approve(env, uid, phone, 'connect', { subject: body.pending });
    await app(env, uid, 'POST', `/me/connect-requests/${body.pending}/approve`, { stepUpId: got.id });
    const polled = await pollPending(env, uid, body.pending);
    body = { redirect: polled.redirect };
    status = polled.http;
  }
  const code = body.redirect ? new URL(body.redirect).searchParams.get('code') : null;
  return { clientId, verifier, challenge, code, redirect: body.redirect, status };
}

interface TokenBody {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  scope: string;
  error?: string;
  error_description?: string;
}

async function exchange(env: Env, clientId: string, code: string, verifier: string) {
  const res = await worker.fetch(
    form('/oauth/token', { grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier }),
    env,
  );
  return { status: res.status, body: (await res.json()) as TokenBody };
}

describe('discovery', () => {
  it('publishes the protected-resource and authorization-server documents with CORS', async () => {
    const env = makeEnv();
    const pr = await worker.fetch(new Request(`${ISSUER}/.well-known/oauth-protected-resource`), env);
    expect(pr.status).toBe(200);
    expect(pr.headers.get('access-control-allow-origin')).toBe('*');
    expect(await pr.json()).toMatchObject({ resource: `${ISSUER}/mcp`, authorization_servers: [ISSUER] });

    const as = await worker.fetch(new Request(`${ISSUER}/.well-known/oauth-authorization-server`), env);
    const meta = (await as.json()) as Record<string, unknown>;
    expect(meta).toMatchObject({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/oauth/authorize`,
      token_endpoint: `${ISSUER}/oauth/token`,
      registration_endpoint: `${ISSUER}/oauth/register`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    });
    const pre = await worker.fetch(new Request(`${ISSUER}/oauth/token`, { method: 'OPTIONS' }), env);
    expect(pre.status).toBe(204);
  });
});

describe('registration', () => {
  it('registers a public client with https or loopback redirects only', async () => {
    const env = makeEnv();
    const ok = await register(env, 'Grok Bot', [REDIRECT, 'http://localhost:33418/callback']);
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ client_name: 'Grok Bot', token_endpoint_auth_method: 'none' });
    expect(typeof ok.body.client_id).toBe('string');

    const http = await register(env, 'Bad', ['http://evil.example/cb']);
    expect(http.status).toBe(400);
    expect(http.body.error).toBe('invalid_redirect_uri');
    const none = await register(env, 'Bad', []);
    expect(none.status).toBe(400);
    // A client that insists on a secret gets one, once, and PKCE still applies.
    const secret = await worker.fetch(
      post('/oauth/register', { client_name: 'x', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_basic' }),
      env,
    );
    expect(secret.status).toBe(201);
    const body = (await secret.json()) as Record<string, unknown>;
    expect(body.token_endpoint_auth_method).toBe('client_secret_basic');
    expect(typeof body.client_secret).toBe('string');
    const odd = await worker.fetch(post('/oauth/register', { client_name: 'x', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'private_key_jwt' }), env);
    expect(odd.status).toBe(400);
  });
});

describe('authorize', () => {
  it('never redirects for an unknown client or an unregistered redirect', async () => {
    const env = makeEnv();
    const { challenge } = await pkce();
    const unknown = await worker.fetch(new Request(authorizeUrl('nope', challenge)), env);
    expect(unknown.status).toBe(400);
    expect(unknown.headers.get('content-type')).toContain('text/html');

    const reg = await register(env);
    const u = new URL(authorizeUrl(reg.body.client_id as string, challenge));
    u.searchParams.set('redirect_uri', 'https://attacker.example/cb');
    const bad = await worker.fetch(new Request(u.toString()), env);
    expect(bad.status).toBe(400);
    expect(bad.headers.get('location')).toBeNull();
  });

  it('lets a loopback client come back on a different port, but nothing else', async () => {
    const env = makeEnv();
    const { challenge } = await pkce();
    const reg = await register(env, 'Claude Code', ['http://127.0.0.1:33418/callback']);
    const clientId = reg.body.client_id as string;

    // A desktop client binds an ephemeral port when it needs one, so the port
    // it registered with is rarely the port it returns on (RFC 8252 §7.3).
    const moved = new URL(authorizeUrl(clientId, challenge));
    moved.searchParams.set('redirect_uri', 'http://127.0.0.1:51999/callback');
    expect((await worker.fetch(new Request(moved.toString()), env)).status).toBe(200);

    // The other loopback spelling is the same machine.
    const named = new URL(authorizeUrl(clientId, challenge));
    named.searchParams.set('redirect_uri', 'http://localhost:51999/callback');
    expect((await worker.fetch(new Request(named.toString()), env)).status).toBe(200);

    // The path is not negotiable, and neither is the host.
    for (const bad of ['http://127.0.0.1:51999/stolen', 'http://evil.example:51999/callback', 'https://127.0.0.1/callback']) {
      const u = new URL(authorizeUrl(clientId, challenge));
      u.searchParams.set('redirect_uri', bad);
      const res = await worker.fetch(new Request(u.toString()), env);
      expect(res.status, bad).toBe(400);
      expect(res.headers.get('location'), bad).toBeNull();
    }
  });

  it('refuses a request without S256 PKCE on our own page: registration is open, so a redirect would be an open redirector', async () => {
    const env = makeEnv();
    const reg = await register(env);
    const u = new URL(authorizeUrl(reg.body.client_id as string, 'x'.repeat(43)));
    u.searchParams.set('code_challenge_method', 'plain');
    const res = await worker.fetch(new Request(u.toString()), env);
    expect(res.status).toBe(400);
    expect(res.headers.get('location')).toBeNull();
    expect(await res.text()).toContain('PKCE with S256 is required');
  });

  it('serves the sign-in page naming the client, with the Firebase config and no dead Apple button', async () => {
    const env = makeEnv();
    const { challenge } = await pkce();
    const reg = await register(env, 'Grok Bot');
    const res = await worker.fetch(new Request(authorizeUrl(reg.body.client_id as string, challenge)), env);
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).toContain('Connect Grok Bot');
    expect(page).toContain('AIzaWEB');
    expect(page).toContain('class="apple hidden"');
    expect(page).toContain('/oauth/authorize/complete');
    expect(res.headers.get('content-security-policy')).toContain('www.gstatic.com');
  });

  it('says so when the server has no sign-in configuration', async () => {
    const env = makeEnv({ FIREBASE_WEB_CONFIG: undefined });
    const { challenge } = await pkce();
    const reg = await register(env);
    const res = await worker.fetch(new Request(authorizeUrl(reg.body.client_id as string, challenge)), env);
    expect(res.status).toBe(503);
  });
});

describe('complete → code → token', () => {
  it('issues a single-use code for a valid sign-in and exchanges it for an agent token', async () => {
    const env = makeEnv();
    const { clientId, verifier, code, redirect, status } = await getCode(env);
    expect(status).toBe(200);
    expect(code).toBeTruthy();
    expect(new URL(redirect!).searchParams.get('state')).toBe('xyz');

    const tok = await exchange(env, clientId, code!, verifier);
    expect(tok.status).toBe(200);
    expect(tok.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'calendar:read calendar:propose' });
    const payload = await verifyToken(tok.body.access_token, 'test-token-secret', Date.now());
    expect(payload).toMatchObject({ role: 'agent', uid: 'user-one', clientId });
    expect(payload!.scope.some((s) => s.startsWith('relay:'))).toBe(false);

    const again = await exchange(env, clientId, code!, verifier);
    expect(again.status).toBe(400);
    expect(again.body.error).toBe('invalid_grant');
  });

  it('refuses a wrong verifier, a different client, and a bad sign-in', async () => {
    const env = makeEnv();
    const a = await getCode(env);
    const wrong = await exchange(env, a.clientId, a.code!, 'not-the-verifier-not-the-verifier-not-the-verifier');
    expect(wrong.body.error).toBe('invalid_grant');

    const b = await getCode(env);
    const other = await register(env, 'Other');
    const stolen = await exchange(env, other.body.client_id as string, b.code!, b.verifier);
    expect(stolen.body.error).toBe('invalid_grant');

    const { challenge } = await pkce();
    const reg = await register(env);
    const badSignIn = await worker.fetch(
      post('/oauth/authorize/complete', {
        idToken: await idToken('user-one', { audience: 'someone-elses-app', issuer: 'https://securetoken.google.com/someone-elses-app' }),
        request: { response_type: 'code', client_id: reg.body.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256' },
      }),
      env,
    );
    expect(badSignIn.status).toBe(401);
  });

  it('a tampered echoed request cannot redirect anywhere the client did not register', async () => {
    const env = makeEnv();
    const { challenge } = await pkce();
    const reg = await register(env);
    const res = await worker.fetch(
      post('/oauth/authorize/complete', {
        idToken: await idToken(),
        request: { response_type: 'code', client_id: reg.body.client_id, redirect_uri: 'https://attacker.example/cb', code_challenge: challenge, code_challenge_method: 'S256' },
      }),
      env,
    );
    expect(res.status).toBe(400);
  });
});

describe('refresh, revoke, and the connector check', () => {
  it('rotates the refresh token; replaying an old one disconnects the family', async () => {
    const env = makeEnv();
    const { clientId, verifier, code } = await getCode(env);
    const first = (await exchange(env, clientId, code!, verifier)).body;

    const r1 = await worker.fetch(form('/oauth/token', { grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: clientId }), env);
    expect(r1.status).toBe(200);
    const second = (await r1.json()) as TokenBody;
    expect(second.refresh_token).not.toBe(first.refresh_token);

    // Replay of the rotated-out token: theft signal → the whole connection dies.
    const replay = await worker.fetch(form('/oauth/token', { grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: clientId }), env);
    expect(replay.status).toBe(401);
    const afterwards = await worker.fetch(form('/oauth/token', { grant_type: 'refresh_token', refresh_token: second.refresh_token, client_id: clientId }), env);
    expect(afterwards.status).toBe(401);
    expect(await authenticateAgent(second.access_token, kvOf(env), 'test-token-secret', Date.now())).toBeNull();
  });

  it('authenticateAgent accepts a live agent token and nothing else', async () => {
    const env = makeEnv();
    const { clientId, verifier, code } = await getCode(env, 'alice');
    const tok = (await exchange(env, clientId, code!, verifier)).body;
    const who = await authenticateAgent(tok.access_token, kvOf(env), 'test-token-secret', Date.now());
    expect(who).toMatchObject({ uid: 'alice', clientId, clientName: 'Claude', scope: ['calendar:read', 'calendar:propose'] });

    expect(await authenticateAgent(null, kvOf(env), 'test-token-secret', Date.now())).toBeNull();
    expect(await authenticateAgent('garbage', kvOf(env), 'test-token-secret', Date.now())).toBeNull();
    // Expired: an hour and a second later.
    expect(await authenticateAgent(tok.access_token, kvOf(env), 'test-token-secret', Date.now() + 3601_000)).toBeNull();
  });

  it('revoke kills the family for both the refresh token and the access token', async () => {
    const env = makeEnv();
    const { clientId, verifier, code } = await getCode(env);
    const tok = (await exchange(env, clientId, code!, verifier)).body;
    const res = await worker.fetch(form('/oauth/revoke', { token: tok.access_token }), env);
    expect(res.status).toBe(200);
    expect(await authenticateAgent(tok.access_token, kvOf(env), 'test-token-secret', Date.now())).toBeNull();
    const refresh = await worker.fetch(form('/oauth/token', { grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: clientId }), env);
    expect(refresh.status).toBe(401);
  });

  it('a relay phone token is not an agent', async () => {
    const env = makeEnv();
    const created = (await (
      await worker.fetch(new Request(`${ISSUER}/pair/new`, { method: 'POST', headers: { Authorization: 'Bearer test-pair-secret' } }), env)
    ).json()) as { code: string };
    const claimed = (await (
      await worker.fetch(new Request(`${ISSUER}/pair/claim`, { method: 'POST', body: JSON.stringify({ code: created.code }) }), env)
    ).json()) as { phoneToken: string };
    expect(await authenticateAgent(claimed.phoneToken, kvOf(env), 'test-token-secret', Date.now())).toBeNull();
  });
});
