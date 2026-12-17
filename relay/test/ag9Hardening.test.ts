import { afterEach, describe, expect, it, vi } from 'vitest';

import worker, { attestationAudience, runPassportSweep, type Env } from '../src/index';
import { PASSPORT_RECHECK_MS, PASSPORT_STALE_MS } from '../src/connect/types';
import { passportVerified } from '../src/connect/policy';
import { ag9, ag9Attestation, app, approve, bindStart, callTool, connectAssistant, harness, installFakeAg9, ISSUER, makeAgentKey, makeEnv, registerDevice, scan, SNAPSHOT, usePhone } from './controlHelpers';

/**
 * The parts of the AG9 (VeryAI) layer that were found wanting on 2026-10-06:
 *
 *   - the audience a palm attestation is bound to was whichever hostname the
 *     request arrived on, and the Worker answers on two;
 *   - the binding's status poll reached "verified" only if AG9 accepted a
 *     made-up signature, and swallowed every error;
 *   - an assistant's verified badge was AG9's word at one moment, never asked
 *     about again;
 *   - the palm on a deletion and on a new phone had code and no test.
 */

afterEach(() => {
  vi.useRealTimers();
  harness.audience = 'relay.test';
});

/** An access token lives an hour; a test that moves the clock a day trades its refresh token for a new one. */
async function refreshed(env: Env, clientId: string, refreshToken: string): Promise<{ token: string; refreshToken: string }> {
  const res = await worker.fetch(
    new Request(`${ISSUER}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId }).toString(),
    }),
    env,
  );
  const tok = (await res.json()) as { access_token: string; refresh_token: string };
  return { token: tok.access_token, refreshToken: tok.refresh_token };
}

async function bindPalm(env: Env, uid: string) {
  const own = await makeAgentKey();
  const start = await bindStart(env, uid, own);
  expect(start.status).toBe(200);
  ag9.known.set(own.deviceId, { registered: true, verified: true, humanId: 'human-eli' });
  expect((await app(env, uid, 'GET', '/me/identity')).body.identity.status).toBe('verified');
  usePhone(env, uid, own);
  return own;
}

describe('the attestation audience', () => {
  it('is the configured one, whatever host the request arrived on', () => {
    const viaWorkersDev = new Request('https://skeypr-relay.skeypr.workers.dev/me/stepup');
    expect(attestationAudience({ AG9_AUDIENCE: 'mcp.skeypr.com' }, viaWorkersDev)).toBe('mcp.skeypr.com');
    expect(attestationAudience({ AG9_AUDIENCE: '  ' }, viaWorkersDev)).toBe('skeypr-relay.skeypr.workers.dev');
    expect(attestationAudience({}, new Request('http://localhost:8787/x'))).toBe('localhost:8787');
  });

  it('asks AG9 for that audience and accepts only a scan bound to it', async () => {
    installFakeAg9();
    const env = { ...makeEnv(), AG9_AUDIENCE: 'mcp.skeypr.com' };
    harness.audience = 'mcp.skeypr.com';
    const own = await bindPalm(env, 'a1');
    await connectAssistant(env, 'a1');
    const family = (await app(env, 'a1', 'GET', '/me/connect')).body.connections[0].family as string;
    await app(env, 'a1', 'PATCH', `/me/connections/${family}`, { allowed: 'read' });

    const first = await approve(env, 'a1', own, 'widen', { family });
    expect((ag9 as unknown as { lastInit: Record<string, string> }).lastInit.audience).toBe('mcp.skeypr.com');
    // A scan bound to the host the request came in on is NOT ours.
    const s1 = [...ag9.attestations.keys()].pop()!;
    ag9.attestations.set(s1, { status: 'pending', jwt: await ag9Attestation({ action_hash: first.start.body.actionHash, human_id: 'human-eli', device_id: own.deviceId }, { audience: 'relay.test' }) });
    const wrong = await app(env, 'a1', 'GET', `/me/stepup/${first.id}`);
    expect(wrong.body.stepUp.status).toBe('failed');
    expect(wrong.body.reason).toContain('aud');

    const second = await approve(env, 'a1', own, 'widen', { family });
    const s2 = [...ag9.attestations.keys()].pop()!;
    ag9.attestations.set(s2, { status: 'pending', jwt: await ag9Attestation({ action_hash: second.start.body.actionHash, human_id: 'human-eli', device_id: own.deviceId }, { audience: 'mcp.skeypr.com' }) });
    expect((await app(env, 'a1', 'GET', `/me/stepup/${second.id}`)).body.stepUp.status).toBe('approved');
  });
});

describe('the binding’s status poll', () => {
  it('asks AG9 about the device and never sends a made-up signature', async () => {
    installFakeAg9();
    const env = makeEnv();
    const own = await makeAgentKey();
    await bindStart(env, 'b1', own);
    ag9.calls.length = 0;
    expect((await app(env, 'b1', 'GET', '/me/identity')).body.identity.status).toBe('pending');
    expect(ag9.calls.some((c) => c.includes('/v1/signatures/verify'))).toBe(false);
    expect(ag9.calls.some((c) => c.startsWith('GET /v1/agents/'))).toBe(true);

    ag9.known.set(own.deviceId, { registered: true, verified: true, humanId: 'human-eli' });
    const done = await app(env, 'b1', 'GET', '/me/identity');
    expect(done.body.identity.status).toBe('verified');
    expect(ag9.calls.some((c) => c.includes('/v1/signatures/verify'))).toBe(false);
  });

  it('says so when AG9 cannot be reached, and stays pending', async () => {
    installFakeAg9();
    const env = makeEnv();
    const own = await makeAgentKey();
    await bindStart(env, 'b2', own);
    ag9.down = true;
    const poll = await app(env, 'b2', 'GET', '/me/identity');
    expect(poll.body.identity.status).toBe('pending');
    expect(poll.body.ag9).toBe('unreachable');
    ag9.down = false;
    expect((await app(env, 'b2', 'GET', '/me/identity')).body.ag9).toBeUndefined();
  });

  it('binds when AG9 names the human in snake_case (human_id)', async () => {
    installFakeAg9();
    const env = makeEnv();
    const own = await makeAgentKey();
    await bindStart(env, 'b3s', own);
    ag9.known.set(own.deviceId, { registered: true, verified: true, human_id: 'human-eli' } as never);
    const polled = await app(env, 'b3s', 'GET', '/me/identity');
    expect(polled.body.identity.status).toBe('verified');
  });

  it('does not bind a palm to "verified" with no human named', async () => {
    installFakeAg9();
    const env = makeEnv();
    const own = await makeAgentKey();
    await bindStart(env, 'b3', own);
    ag9.known.set(own.deviceId, { registered: true, verified: true });
    expect((await app(env, 'b3', 'GET', '/me/identity')).body.identity.status).toBe('pending');
  });
});

describe('the palm on a deletion and on a new phone', () => {
  it('a deletion waits for the signature AND the scan, bound to that proposal', async () => {
    installFakeAg9();
    const env = makeEnv();
    const own = await bindPalm(env, 'p1');
    const { token } = await connectAssistant(env, 'p1');
    await app(env, 'p1', 'PUT', '/me/snapshot', { snapshot: SNAPSHOT });
    expect((await callTool(env, token, 'propose_delete', { handle: 'e1' })).isError).toBe(false);
    const state = (await app(env, 'p1', 'GET', '/me/connect')).body;
    const proposal = state.proposals[0];
    const family = state.connections[0].family as string;

    const { id, start, signed } = await approve(env, 'p1', own, 'delete', { family, subject: proposal.id });
    expect(start.body.palmRequired).toBe(true);
    // Face ID alone is not enough while the palm is asked for.
    expect(signed.body.stepUp).toMatchObject({ status: 'pending', appApproved: true, palmApproved: false });
    expect((await app(env, 'p1', 'POST', `/me/proposals/${proposal.id}`, { outcome: 'applied', stepUpId: id })).status).toBe(428);
    expect((await app(env, 'p1', 'GET', '/me/connect')).body.proposals).toHaveLength(1);

    const scanned = await scan(env, 'p1', own, id, start.body.actionHash);
    expect(scanned.body.stepUp).toMatchObject({ status: 'approved', appApproved: true, palmApproved: true });
    const applied = await app(env, 'p1', 'POST', `/me/proposals/${proposal.id}`, { outcome: 'applied', stepUpId: id, objectId: 'local-1' });
    expect(applied.status).toBe(200);
    expect(applied.body.proposal.status).toBe('applied');
  });

  it('with the palm switched off for deletions (itself scanned), Face ID alone lets one through', async () => {
    installFakeAg9();
    const env = makeEnv();
    const own = await bindPalm(env, 'p2');
    const off = await approve(env, 'p2', own, 'policy', { subject: 'palmFor.delete=off' });
    expect(off.start.body.palmRequired).toBe(true);
    await scan(env, 'p2', own, off.id, off.start.body.actionHash);
    expect((await app(env, 'p2', 'POST', '/me/identity/policy', { palmFor: { delete: false }, stepUpId: off.id })).status).toBe(200);

    const { token } = await connectAssistant(env, 'p2');
    await app(env, 'p2', 'PUT', '/me/snapshot', { snapshot: SNAPSHOT });
    await callTool(env, token, 'propose_delete', { handle: 'e1' });
    const state = (await app(env, 'p2', 'GET', '/me/connect')).body;
    const { id, start, signed } = await approve(env, 'p2', own, 'delete', { family: state.connections[0].family, subject: state.proposals[0].id });
    expect(start.body.palmRequired).toBe(false);
    expect(signed.body.stepUp.status).toBe('approved');
    expect((await app(env, 'p2', 'POST', `/me/proposals/${state.proposals[0].id}`, { outcome: 'applied', stepUpId: id })).status).toBe(200);
  });

  it('vouching for a new phone waits for the scan too', async () => {
    installFakeAg9();
    const env = makeEnv();
    const own = await bindPalm(env, 'p3');
    const second = await makeAgentKey();
    expect((await registerDevice(env, 'p3', second, 'Eli’s iPad')).status).toBe(200);
    expect((await app(env, 'p3', 'GET', '/me/connect')).body.devices.find((d: any) => d.deviceId === second.deviceId).status).not.toBe('active');

    const { id, start, signed } = await approve(env, 'p3', own, 'device', { subject: second.deviceId });
    expect(start.body.palmRequired).toBe(true);
    expect(signed.body.stepUp.status).toBe('pending');
    expect((await app(env, 'p3', 'POST', `/me/devices/${second.deviceId}/approve`, { stepUpId: id })).status).toBe(428);
    await scan(env, 'p3', own, id, start.body.actionHash);
    expect((await app(env, 'p3', 'POST', `/me/devices/${second.deviceId}/approve`, { stepUpId: id })).status).toBe(200);
    expect((await app(env, 'p3', 'GET', '/me/connect')).body.devices.find((d: any) => d.deviceId === second.deviceId).status).toBe('active');
  });

  it('AG9 down means the deletion is held, never waved through', async () => {
    installFakeAg9();
    const env = makeEnv();
    const own = await bindPalm(env, 'p4');
    const { token } = await connectAssistant(env, 'p4');
    await app(env, 'p4', 'PUT', '/me/snapshot', { snapshot: SNAPSHOT });
    await callTool(env, token, 'propose_delete', { handle: 'e1' });
    const state = (await app(env, 'p4', 'GET', '/me/connect')).body;
    ag9.down = true;
    // KYA is asked when the phone signs, not when the step up opens; down then means held.
    const held = await approve(env, 'p4', own, 'delete', { family: state.connections[0].family, subject: state.proposals[0].id });
    expect(held.start.status).toBe(200);
    expect(held.signed.status).toBe(503);
    expect(held.signed.body.error).toBe('ag9_unavailable');
    expect((await app(env, 'p4', 'POST', `/me/proposals/${state.proposals[0].id}`, { outcome: 'applied' })).status).toBe(428);
    expect((await app(env, 'p4', 'POST', `/me/proposals/${state.proposals[0].id}`, { outcome: 'applied', stepUpId: held.id })).status).toBe(428);
  });
});

describe('an assistant’s passport stays true', () => {
  async function verifiedAssistant(uid: string) {
    installFakeAg9();
    const env = makeEnv();
    const agent = await makeAgentKey();
    ag9.known.set(agent.deviceId, { registered: true, verified: true, humanId: 'human-agent' });
    // An unknown redirect host: not a vendor the relay knows, so only the passport can verify it.
    const { token, clientId, refreshToken } = await connectAssistant(env, uid, 'Home Bot', undefined, 'https://bot.example.test/callback');
    const challenge = await callTool(env, token, 'identity_challenge');
    const message = /skeypr-kya-[A-Za-z0-9_]+/.exec(challenge.text)![0];
    const proof = await callTool(env, token, 'prove_identity', { deviceId: agent.deviceId, publicKey: agent.publicKey, message, signature: await agent.sign(message), timestamp: Date.now() });
    expect(proof.text).toContain('Verified.');
    await app(env, uid, 'PUT', '/me/snapshot', { snapshot: SNAPSHOT });
    const family = (await app(env, uid, 'GET', '/me/connect')).body.connections[0].family as string;
    expect((await app(env, uid, 'PATCH', `/me/connections/${family}`, { verifiedOnly: true })).status).toBe(200);
    return { env, agent, token, family, clientId, refreshToken };
  }
  const suggest = (env: Env, token: string) => callTool(env, token, 'propose_event', { title: 'Lunch', date: '2026-09-24', time: '12:00' });

  it('is not asked about again within a day', async () => {
    const { env } = await verifiedAssistant('s1');
    ag9.calls.length = 0;
    expect(await runPassportSweep(env, Date.now())).toEqual({ checked: 0, changed: 0, stopped: false });
    expect(ag9.calls).toEqual([]);
  });

  it('loses the badge when AG9 stops vouching, and says so in the log', async () => {
    const first = await verifiedAssistant('s2');
    const { env, agent, family, clientId } = first;
    let { token, refreshToken } = first;
    expect((await suggest(env, token)).isError).toBe(false);

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + PASSPORT_RECHECK_MS + 60_000);
    ({ token, refreshToken } = await refreshed(env, clientId, refreshToken));
    ag9.known.set(agent.deviceId, { registered: true, verified: false });
    expect(await runPassportSweep(env, Date.now())).toEqual({ checked: 1, changed: 1, stopped: false });

    const state = (await app(env, 's2', 'GET', '/me/connect')).body;
    const c = state.connections.find((x: any) => x.family === family);
    expect(c.identity.verified).toBe(false);
    expect(c.identity.humanId).toBeUndefined();
    expect(c.passportFresh).toBe(false);
    expect(state.activity.some((a: any) => a.tool === 'identity' && a.detail?.includes('no longer verified'))).toBe(true);
    const refused = await suggest(env, token);
    expect(refused.text).toContain('only accepts suggestions from verified assistants');

    // And earns it back the same way.
    vi.setSystemTime(Date.now() + PASSPORT_RECHECK_MS + 60_000);
    ({ token, refreshToken } = await refreshed(env, clientId, refreshToken));
    ag9.known.set(agent.deviceId, { registered: true, verified: true, humanId: 'human-agent' });
    expect((await runPassportSweep(env, Date.now())).changed).toBe(1);
    expect((await suggest(env, token)).isError).toBe(false);
  });

  it('an unreachable AG9 changes nothing today, and the badge lapses by itself after eight days', async () => {
    const first = await verifiedAssistant('s3');
    const { env, family, clientId } = first;
    let { token, refreshToken } = first;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + PASSPORT_RECHECK_MS + 60_000);
    ({ token, refreshToken } = await refreshed(env, clientId, refreshToken));
    ag9.down = true;
    expect(await runPassportSweep(env, Date.now())).toEqual({ checked: 0, changed: 0, stopped: true });
    // Still verified, still fresh: one bad day is not a revocation.
    expect((await suggest(env, token)).isError).toBe(false);

    vi.setSystemTime(Date.now() + PASSPORT_STALE_MS);
    ({ token, refreshToken } = await refreshed(env, clientId, refreshToken));
    await runPassportSweep(env, Date.now());
    const c = (await app(env, 's3', 'GET', '/me/connect')).body.connections.find((x: any) => x.family === family);
    expect(c.identity.verified).toBe(true);
    expect(c.passportFresh).toBe(false);
    expect((await suggest(env, token)).text).toContain('only accepts suggestions from verified assistants');
    // Reading was never the thing being protected.
    expect((await callTool(env, token, 'get_week')).isError).toBe(false);
  });

  it('a key that never signed cannot be given a standing by the sweep', async () => {
    installFakeAg9();
    const env = makeEnv();
    const agent = await makeAgentKey();
    const other = await makeAgentKey();
    ag9.known.set(agent.deviceId, { registered: true, verified: true, humanId: 'human-agent' });
    const { token } = await connectAssistant(env, 's4', 'Home Bot', undefined, 'https://bot.example.test/callback');
    const challenge = await callTool(env, token, 'identity_challenge');
    const message = /skeypr-kya-[A-Za-z0-9_]+/.exec(challenge.text)![0];
    // Claims the verified device, signs with a different key.
    const forged = await callTool(env, token, 'prove_identity', { deviceId: agent.deviceId, publicKey: agent.publicKey, message, signature: await other.sign(message), timestamp: Date.now() });
    expect(forged.isError).toBe(true);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + PASSPORT_RECHECK_MS + 60_000);
    expect((await runPassportSweep(env, Date.now())).checked).toBe(0);
    expect((await app(env, 's4', 'GET', '/me/connect')).body.connections[0].identity.verified).toBe(false);
  });

  it('passportVerified is the one rule', () => {
    const at = 1_000_000_000_000;
    const id = { deviceId: 'd', publicKey: 'k', signatureValid: true, registered: true, verified: true, checkedAt: at };
    expect(passportVerified({ identity: id }, at + PASSPORT_STALE_MS)).toBe(true);
    expect(passportVerified({ identity: id }, at + PASSPORT_STALE_MS + 1)).toBe(false);
    expect(passportVerified({ identity: { ...id, verified: false } }, at)).toBe(false);
    expect(passportVerified({}, at)).toBe(false);
  });
});

describe('the AG9 client can be pointed elsewhere', () => {
  it('uses AG9_BASE_URL when set, production otherwise', async () => {
    const seen: string[] = [];
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      seen.push(url);
      return new Response(JSON.stringify({ error: 'agent_not_found', message: 'no agent with this device id' }), { status: 404, headers: { 'content-type': 'application/json' } });
    });
    const env = { ...makeEnv(), AG9_BASE_URL: 'https://kya.staging.test/' };
    await env.PAIRINGS.put('connect:idx:nobody', '1');
    await runPassportSweep(env, Date.now());
    // No passports, so no call; ask directly through a route that does call.
    const own = await makeAgentKey();
    await worker.fetch(new Request('https://relay.test/health'), env);
    const { deviceStanding } = await import('../src/connect/ag9');
    await deviceStanding(own.deviceId, (i, init) => fetch(i, init));
    expect(seen.pop()).toBe(`https://kya.staging.test/v1/agents/${own.deviceId}`);
    await worker.fetch(new Request('https://relay.test/health'), makeEnv());
    await deviceStanding(own.deviceId, (i, init) => fetch(i, init));
    expect(seen.pop()).toBe(`https://api.very.org/kya/v1/agents/${own.deviceId}`);
  });
});
