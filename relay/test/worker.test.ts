import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import worker, { type Env } from '../src/index';
import { idToken, installTestJwks, MemoryConnectNamespace, MemoryKV, MemoryMeterNamespace, TEST_PROJECT } from './helpers';

/**
 * Worker-level routing/auth tests. /pair/new is the only route that mints a
 * session out of nothing, so it is the one an attacker would reach for; the
 * AI routes are the ones that spend the owner's money.
 */

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    PAIRINGS: new MemoryKV() as unknown as KVNamespace,
    SESSION: {} as DurableObjectNamespace,
    METER: new MemoryMeterNamespace({
      FREE_DAILY_CAPTURES: overrides.FREE_DAILY_CAPTURES,
      PLUS_DAILY_CAPTURES: overrides.PLUS_DAILY_CAPTURES,
      PLUS_DAILY_MICROUSD: overrides.PLUS_DAILY_MICROUSD,
      GLOBAL_DAILY_MICROUSD: overrides.GLOBAL_DAILY_MICROUSD,
      RATE_PER_MINUTE: overrides.RATE_PER_MINUTE,
    }) as unknown as DurableObjectNamespace,
    CONNECT: new MemoryConnectNamespace() as unknown as DurableObjectNamespace,
    DRY_RUN: 'true',
    TOKEN_SECRET: 'test-token-secret',
    PAIR_SECRET: 'test-pair-secret',
    FIREBASE_PROJECT_ID: TEST_PROJECT,
    GEMINI_API_KEY: 'AIzaTESTKEY',
    OPENROUTER_API_KEY: 'sk-or-TESTKEY',
    ...overrides,
  };
}

beforeAll(installTestJwks);

const pairNew = (init: RequestInit = {}) =>
  new Request('https://relay.test/pair/new', { method: 'POST', ...init });

describe('POST /pair/new is owner-only', () => {
  it('rejects an unauthenticated request', async () => {
    const response = await worker.fetch(pairNew(), makeEnv());
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: 'unauthorized' });
  });

  it('rejects a wrong secret', async () => {
    const response = await worker.fetch(
      pairNew({ headers: { Authorization: 'Bearer nope' } }),
      makeEnv(),
    );
    expect(response.status).toBe(401);
  });

  it('rejects a secret that is merely a prefix of the real one', async () => {
    const response = await worker.fetch(
      pairNew({ headers: { Authorization: 'Bearer test-pair' } }),
      makeEnv(),
    );
    expect(response.status).toBe(401);
  });

  it('issues a code and desktop token for the right secret', async () => {
    const response = await worker.fetch(
      pairNew({ headers: { Authorization: 'Bearer test-pair-secret' } }),
      makeEnv(),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.code).toMatch(/^[A-Z2-9]{8}$/);
    expect(typeof body.sessionId).toBe('string');
    expect(typeof body.desktopToken).toBe('string');
  });

  it('fails CLOSED when PAIR_SECRET is not configured', async () => {
    const response = await worker.fetch(
      pairNew({ headers: { Authorization: 'Bearer anything' } }),
      makeEnv({ PAIR_SECRET: '' }),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: 'pairing_disabled' });
  });
});

describe('routing basics', () => {
  it('/health is open and identifies the service', async () => {
    const response = await worker.fetch(new Request('https://relay.test/health'), makeEnv());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, service: 'skeypr-relay' });
  });

  it('session routes reject an unauthenticated caller', async () => {
    const response = await worker.fetch(
      new Request('https://relay.test/session/11111111-2222-3333-4444-555555555555/commands'),
      makeEnv(),
    );
    expect(response.status).toBe(401);
  });

  it('unknown paths 404', async () => {
    const response = await worker.fetch(new Request('https://relay.test/nope'), makeEnv());
    expect(response.status).toBe(404);
  });
});

describe('pair → claim round trip', () => {
  it('a claimed code yields a phone token bound to the same session', async () => {
    const env = makeEnv();
    const created = (await (
      await worker.fetch(
        pairNew({ headers: { Authorization: 'Bearer test-pair-secret' } }),
        env,
      )
    ).json()) as { code: string; sessionId: string };

    const claimed = await worker.fetch(
      new Request('https://relay.test/pair/claim', {
        method: 'POST',
        body: JSON.stringify({ code: created.code }),
      }),
      env,
    );
    expect(claimed.status).toBe(200);
    const body = (await claimed.json()) as { sessionId: string; phoneToken: string };
    expect(body.sessionId).toBe(created.sessionId);
    expect(typeof body.phoneToken).toBe('string');

    // Single use: the same code cannot be claimed twice.
    const replay = await worker.fetch(
      new Request('https://relay.test/pair/claim', {
        method: 'POST',
        body: JSON.stringify({ code: created.code }),
      }),
      env,
    );
    expect(replay.status).toBe(404);
  });
});


// ---------------------------------------------------------------------------
// Managed model proxy — the routes that spend the owner's money
// ---------------------------------------------------------------------------

const OWNER = { Authorization: 'Bearer test-pair-secret' };

/** A Gemini-shaped reply. */
function geminiBody(text: string): string {
  return JSON.stringify({
    candidates: [{ content: { parts: [{ text }] } }],
    usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 },
  });
}

/** An OpenAI-compatible reply, which is what OpenRouter returns. */
function openRouterBody(text: string): string {
  return JSON.stringify({
    choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 3, completion_tokens: 2 },
  });
}

/**
 * Stub whichever upstream the Worker reaches for, keyed off the URL, so a test
 * does not have to know which provider a route resolves to.
 */
function stubModel(text = 'hi', status = 200): void {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (status !== 200) return new Response('upstream boom', { status });
    return new Response(
      url.includes('openrouter.ai') ? openRouterBody(text) : geminiBody(text),
      { status: 200 },
    );
  });
}

const generate = (token: string, body: unknown = { messages: [{ role: 'user', content: 'hi' }] }) =>
  new Request('https://relay.test/ai/generate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });

const me = (token: string, method = 'GET') =>
  new Request('https://relay.test/me', { method, headers: { Authorization: `Bearer ${token}` } });

type Allowance = { tier: string; used: number; limit: number; remaining: number; resetsAt: number };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('POST /ai/generate authorization', () => {
  it('rejects a request with no token', async () => {
    const response = await worker.fetch(generate(''), makeEnv());
    expect(response.status).toBe(401);
  });

  it('rejects a RELAY PHONE token — pairing must not buy inference', async () => {
    const env = makeEnv();
    const created = (await (
      await worker.fetch(
        new Request('https://relay.test/pair/new', { method: 'POST', headers: OWNER }),
        env,
      )
    ).json()) as { code: string };
    const claimed = (await (
      await worker.fetch(
        new Request('https://relay.test/pair/claim', {
          method: 'POST',
          body: JSON.stringify({ code: created.code }),
        }),
        env,
      )
    ).json()) as { phoneToken: string };

    const response = await worker.fetch(generate(claimed.phoneToken), env);
    expect(response.status).toBe(401);
  });

  it('rejects a Firebase token for another project', async () => {
    const response = await worker.fetch(
      generate(await idToken('user-one', { audience: 'someone-elses-app', issuer: 'https://securetoken.google.com/someone-elses-app' })),
      makeEnv(),
    );
    expect(response.status).toBe(401);
  });

  it('rejects an expired Firebase token', async () => {
    const response = await worker.fetch(generate(await idToken('user-one', { expiresIn: '-1s' })), makeEnv());
    expect(response.status).toBe(401);
  });

  it('fails closed when no model key is configured', async () => {
    const env = makeEnv({ GEMINI_API_KEY: undefined, OPENROUTER_API_KEY: undefined });
    const response = await worker.fetch(generate(await idToken()), env);
    expect(response.status).toBe(503);
    expect((await response.json()) as { error: string }).toMatchObject({ error: 'ai_disabled' });
  });
});

describe('POST /ai/generate behaviour', () => {
  it('answers, costs the call, and reports the allowance', async () => {
    const env = makeEnv({ FREE_DAILY_CAPTURES: '5' });
    stubModel('managed answer');

    const response = await worker.fetch(generate(await idToken()), env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      text: string;
      usage: Record<string, number>;
      allowance: Allowance;
    };
    expect(body.text).toBe('managed answer');
    expect(body.usage.microUsd).toBeGreaterThan(0);
    expect(body.allowance).toMatchObject({ tier: 'free', used: 1, limit: 5, remaining: 4 });
    expect(body.allowance.resetsAt).toBeGreaterThan(Date.now());
  });

  it('rejects a body that fails validation before spending anything', async () => {
    const env = makeEnv();
    let called = false;
    vi.stubGlobal('fetch', async () => {
      called = true;
      return new Response('{}', { status: 200 });
    });

    const response = await worker.fetch(generate(await idToken(), { messages: [] }), env);
    expect(response.status).toBe(400);
    expect(called).toBe(false);
  });

  it('enforces the free daily cap and says how to lift it', async () => {
    const env = makeEnv({ FREE_DAILY_CAPTURES: '1' });
    const token = await idToken();
    stubModel();

    expect((await worker.fetch(generate(token), env)).status).toBe(200);
    const second = await worker.fetch(generate(token), env);
    expect(second.status).toBe(429);
    expect((await second.json()) as Record<string, unknown>).toMatchObject({
      error: 'daily_cap',
      tier: 'free',
      used: 1,
      limit: 1,
      upgradeable: true,
    });
  });

  it('meters accounts separately', async () => {
    const env = makeEnv({ FREE_DAILY_CAPTURES: '1' });
    stubModel();
    expect((await worker.fetch(generate(await idToken('alice')), env)).status).toBe(200);
    expect((await worker.fetch(generate(await idToken('alice')), env)).status).toBe(429);
    expect((await worker.fetch(generate(await idToken('bob')), env)).status).toBe(200);
  });

  it('rate-limits a burst inside the daily cap', async () => {
    const env = makeEnv({ FREE_DAILY_CAPTURES: '100', RATE_PER_MINUTE: '2' });
    const token = await idToken();
    stubModel();
    expect((await worker.fetch(generate(token), env)).status).toBe(200);
    expect((await worker.fetch(generate(token), env)).status).toBe(200);
    const third = await worker.fetch(generate(token), env);
    expect(third.status).toBe(429);
    expect((await third.json()) as { error: string }).toMatchObject({ error: 'rate_limited' });
    expect(third.headers.get('retry-after')).toMatch(/^\d+$/);
  });

  it('pauses everyone when the global daily spend trips, without charging the caller', async () => {
    // Below one reservation's pre-charge, so the very first call trips it.
    const env = makeEnv({ GLOBAL_DAILY_MICROUSD: '1' });
    const token = await idToken();
    stubModel();
    const response = await worker.fetch(generate(token), env);
    expect(response.status).toBe(503);
    expect((await response.json()) as { error: string }).toMatchObject({ error: 'ai_paused' });
    const status = (await (await worker.fetch(me(token), env)).json()) as { usage: Allowance };
    expect(status.usage.used).toBe(0);
  });

  it('does not charge the allowance for a provider failure', async () => {
    const env = makeEnv({ FREE_DAILY_CAPTURES: '2' });
    const token = await idToken();
    stubModel('', 500);
    expect((await worker.fetch(generate(token), env)).status).toBe(502);

    stubModel('recovered');
    const ok = await worker.fetch(generate(token), env);
    const body = (await ok.json()) as { allowance: Allowance };
    // The failed call must not have consumed one of the two included captures.
    expect(body.allowance).toMatchObject({ used: 1, remaining: 1 });
  });

  it('never leaks the model key to the client', async () => {
    const env = makeEnv();
    stubModel('', 403);
    const response = await worker.fetch(generate(await idToken()), env);
    expect(await response.text()).not.toContain('AIzaTESTKEY');
  });
});

describe('GET /me and the tier', () => {
  it('describes a fresh account as free with the full allowance', async () => {
    const env = makeEnv({ FREE_DAILY_CAPTURES: '3' });
    const response = await worker.fetch(me(await idToken('fresh')), env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { uid: string; tier: string; appAccountToken: string; usage: Allowance };
    expect(body.uid).toBe('fresh');
    expect(body.tier).toBe('free');
    expect(body.usage).toMatchObject({ used: 0, limit: 3, remaining: 3 });
    expect(body.appAccountToken).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('the owner can grant plus, which raises the daily cap', async () => {
    const env = makeEnv({ FREE_DAILY_CAPTURES: '1', PLUS_DAILY_CAPTURES: '300' });
    const grant = await worker.fetch(
      new Request('https://relay.test/admin/tier', {
        method: 'POST',
        headers: OWNER,
        body: JSON.stringify({ uid: 'reviewer', tier: 'plus' }),
      }),
      env,
    );
    expect(grant.status).toBe(200);
    const body = (await (await worker.fetch(me(await idToken('reviewer')), env)).json()) as { tier: string; usage: Allowance };
    expect(body.tier).toBe('plus');
    expect(body.usage.limit).toBe(300);
  });

  it('/admin/tier is owner-only', async () => {
    const response = await worker.fetch(
      new Request('https://relay.test/admin/tier', { method: 'POST', body: JSON.stringify({ uid: 'x', tier: 'plus' }) }),
      makeEnv(),
    );
    expect(response.status).toBe(401);
  });

  it('DELETE /me purges the meter but not the day it counted', async () => {
    const env = makeEnv({ FREE_DAILY_CAPTURES: '3' });
    const token = await idToken('leaving');
    stubModel();
    expect((await worker.fetch(generate(token), env)).status).toBe(200);
    expect((await worker.fetch(me(await idToken('leaving', { claims: { auth_time: Math.floor(Date.now() / 1000) - 30 } }), 'DELETE'), env)).status).toBe(204);
    const after = (await (await worker.fetch(me(token), env)).json()) as { usage: Allowance };
    expect(after.usage.used).toBe(1);
  });
});
