import { describe, expect, it } from 'vitest';

import worker from '../src/index';
import { clientLookup } from '../src/oauth/authorize';
import { ISSUER, makeEnv } from './controlHelpers';

/**
 * Two hardenings of the connect flow, 2026-11-01.
 *
 * A confidential client: a connector UI that insists on holding a client
 * secret registers with client_secret_post or _basic, gets a secret once, and
 * must present it at the token endpoint before anything else is looked at.
 * A public client is never asked for one.
 *
 * The patient client read: a registration written in one region can be
 * unreadable in another for a few seconds; the authorize page retries before
 * it says "unknown client".
 */

const REDIRECT = 'https://grok.com/connectors/callback';
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${ISSUER}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const form = (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request(`${ISSUER}${path}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields).toString() });

describe('a confidential client', () => {
  it('gets a secret once and must present it at the token endpoint, post or basic', async () => {
    const env = makeEnv();
    const reg = await worker.fetch(post('/oauth/register', { client_name: 'Grok', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_post' }), env);
    expect(reg.status).toBe(201);
    const body = (await reg.json()) as { client_id: string; client_secret: string; token_endpoint_auth_method: string };
    expect(body.token_endpoint_auth_method).toBe('client_secret_post');
    expect(body.client_secret.length).toBeGreaterThan(20);

    const base = { grant_type: 'authorization_code', code: 'bogus', client_id: body.client_id, code_verifier: 'v'.repeat(43), redirect_uri: REDIRECT };
    const none = await worker.fetch(form('/oauth/token', base), env);
    expect(none.status).toBe(401);
    expect(((await none.json()) as { error: string }).error).toBe('invalid_client');

    const wrong = await worker.fetch(form('/oauth/token', { ...base, client_secret: 'nope' }), env);
    expect(wrong.status).toBe(401);

    // The right secret gets past the client check; the bogus code is then what fails.
    const right = await worker.fetch(form('/oauth/token', { ...base, client_secret: body.client_secret }), env);
    expect(right.status).toBe(400);
    expect(((await right.json()) as { error: string }).error).toBe('invalid_grant');

    const basic = await worker.fetch(form('/oauth/token', { grant_type: 'authorization_code', code: 'bogus', code_verifier: 'v'.repeat(43), redirect_uri: REDIRECT }, { authorization: `Basic ${btoa(`${body.client_id}:${body.client_secret}`)}` }), env);
    expect(basic.status).toBe(400);
    expect(((await basic.json()) as { error: string }).error).toBe('invalid_grant');

    const refresh = await worker.fetch(form('/oauth/token', { grant_type: 'refresh_token', refresh_token: 'bogus', client_id: body.client_id }), env);
    expect(refresh.status).toBe(401);
  });

  it('never asks a public client for a secret, even when one is sent', async () => {
    const env = makeEnv();
    const reg = await worker.fetch(post('/oauth/register', { client_name: 'Claude', redirect_uris: [REDIRECT] }), env);
    const body = (await reg.json()) as { client_id: string; client_secret?: string };
    expect(body.client_secret).toBeUndefined();
    const res = await worker.fetch(form('/oauth/token', { grant_type: 'authorization_code', code: 'bogus', client_id: body.client_id, code_verifier: 'v'.repeat(43), client_secret: 'ignored' }), env);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_grant');
  });
});

describe('the patient client read on authorize', () => {
  it('retries a miss and finds a client that appears a moment later', async () => {
    const env = makeEnv();
    const reg = await worker.fetch(post('/oauth/register', { client_name: 'Late Claude', redirect_uris: [REDIRECT] }), env);
    const { client_id } = (await reg.json()) as { client_id: string };
    // Hide the record for the first two reads, as a lagging edge would.
    const kv = env.PAIRINGS as unknown as { get: (k: string) => Promise<string | null> };
    const realGet = kv.get.bind(kv);
    let misses = 2;
    kv.get = async (k: string) => (k === `oauth:client:${client_id}` && misses-- > 0 ? null : realGet(k));
    const saved = clientLookup.delaysMs;
    clientLookup.delaysMs = [5, 5, 5];
    try {
      const page = await worker.fetch(
        new Request(`${ISSUER}/oauth/authorize?response_type=code&client_id=${client_id}&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${'a'.repeat(43)}&code_challenge_method=S256&scope=calendar%3Aread`),
        env,
      );
      expect(page.status).toBe(200);
      expect(await page.text()).toContain('Late Claude');

      const gone = await worker.fetch(
        new Request(`${ISSUER}/oauth/authorize?response_type=code&client_id=never&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${'a'.repeat(43)}&code_challenge_method=S256`),
        env,
      );
      expect(gone.status).toBe(400);
      expect(await gone.text()).toContain('remove the Skeypr connector in the assistant and add it again');
    } finally {
      clientLookup.delaysMs = saved;
    }
  });
});
