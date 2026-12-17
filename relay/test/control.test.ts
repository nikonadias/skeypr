import { describe, expect, it } from 'vitest';

import { type Env } from '../src/index';
import { actionHash } from '../src/connect/ag9';
import { identityMessage } from '../src/connect/tools';
import { vendorFor } from '../src/connect/vendors';
import { ag9, ag9Attestation, app, approve, callTool, CLAUDE, connectAssistant, installFakeAg9, makeAgentKey, makeEnv, phoneFor, SNAPSHOT, usePhone, type Phone, bindStart, registrationFor } from './controlHelpers';

/**
 * The control panel: who an assistant really is, what the person can do to
 * it, and the palm. What is pinned:
 *   - the vendor on a passport comes from the redirect host, never the name;
 *   - a paused assistant gets nothing and a narrowed one keeps its reads,
 *     both in words it can act on, both logged;
 *   - prove_identity records only what the relay checked itself and what
 *     AG9 said, spends its nonce either way, and fails closed when AG9 is down;
 *   - the person's own palm binding and the step-up: widening an assistant
 *     needs a fresh, exact-action AG9 attestation, verified against the key
 *     set, and spent on use.
 */

describe('the passport', () => {
  it('names the vendor from the redirect host, never from what the client called itself', async () => {
    expect(vendorFor('https://claude.ai/api/mcp/auth_callback')).toMatchObject({ name: 'Claude', known: true, local: false });
    expect(vendorFor('https://www.cursor.com/agents/mcp/oauth/callback')).toMatchObject({ name: 'Grok Bot (Cursor)', known: true });
    expect(vendorFor('https://chatgpt.com/connector_platform_oauth_redirect')).toMatchObject({ known: false });
    expect(vendorFor('http://localhost:8787/callback')).toMatchObject({ name: 'An agent on your computer', known: false, local: true });
    expect(vendorFor('https://totally-claude.example/cb')).toMatchObject({ name: 'totally-claude.example', known: false, local: false });

    const env = makeEnv();
    await connectAssistant(env, 'p1', 'Claude', undefined, 'https://totally-claude.example/cb');
    await connectAssistant(env, 'p1', 'whatever', undefined, CLAUDE);
    const state = await app(env, 'p1', 'GET', '/me/connect');
    const byName = Object.fromEntries(state.body.connections.map((c: any) => [c.clientName, c]));
    expect(byName.Claude.vendor).toMatchObject({ host: 'totally-claude.example', known: false });
    expect(byName.whatever.vendor).toMatchObject({ host: 'claude.ai', name: 'Claude', known: true });
    expect(byName.whatever.identityNonce).toBeUndefined();
    const connected = state.body.activity.filter((a: any) => a.tool === 'connected');
    expect(connected.map((a: any) => a.detail).sort()).toEqual(['via Claude', 'via totally-claude.example (unverified)']);
  });
});

describe('pause and narrow', () => {
  it('a paused assistant is refused everything, in words, and resumes without reconnecting', async () => {
    const env = makeEnv();
    const { token } = await connectAssistant(env, 'u1');
    await app(env, 'u1', 'PUT', '/me/snapshot', { snapshot: SNAPSHOT });
    const family = (await app(env, 'u1', 'GET', '/me/connect')).body.connections[0].family as string;

    const paused = await app(env, 'u1', 'PATCH', `/me/connections/${family}`, { paused: true });
    expect(paused.status).toBe(200);
    expect(paused.body.connection.paused).toBe(true);

    const read = await callTool(env, token, 'get_week');
    expect(read.isError).toBe(true);
    expect(read.text).toContain('paused this assistant');
    const write = await callTool(env, token, 'propose_event', { title: 'Lunch', date: '2026-09-24', time: '12:00' });
    expect(write.isError).toBe(true);
    expect(write.text).toContain('paused');

    const log = await app(env, 'u1', 'GET', `/me/connections/${family}/activity`);
    expect(log.status).toBe(200);
    expect(log.body.activity.filter((a: any) => a.detail === 'refused — paused')).toHaveLength(2);
    expect(log.body.activity.find((a: any) => a.tool === 'control').detail).toBe('paused');

    const resumed = await app(env, 'u1', 'PATCH', `/me/connections/${family}`, { paused: false });
    expect(resumed.body.connection.paused).toBeUndefined();
    const again = await callTool(env, token, 'get_week');
    expect(again.isError).toBe(false);
    expect(again.text).toContain('Stats lecture');
    expect((await app(env, 'u1', 'GET', '/me/connect')).body.proposals).toHaveLength(0);
  });

  it('narrowed to reading keeps its reads and loses its suggestions; widening restores them', async () => {
    const env = makeEnv();
    const { token } = await connectAssistant(env, 'u2');
    await app(env, 'u2', 'PUT', '/me/snapshot', { snapshot: SNAPSHOT });
    const family = (await app(env, 'u2', 'GET', '/me/connect')).body.connections[0].family as string;

    const narrowed = await app(env, 'u2', 'PATCH', `/me/connections/${family}`, { allowed: 'read' });
    expect(narrowed.body.connection.allowed).toEqual({ calendar: 'read' });
    expect(narrowed.body.connection.levels).toEqual({ calendar: { ceiling: 'suggest', level: 'read' }, contacts: { ceiling: 'off', level: 'off' }, notes: { ceiling: 'off', level: 'off' } });
    expect((await callTool(env, token, 'get_week')).isError).toBe(false);
    const refused = await callTool(env, token, 'propose_move', { handle: 'e1', date: '2026-09-24', time: '10:30' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('limited this assistant to reading');
    // Proving identity is not a suggestion: still allowed while narrowed.
    expect((await callTool(env, token, 'identity_challenge')).isError).toBe(false);

    // Handing it more than it had is the person's own signed decision, always.
    const blocked = await app(env, 'u2', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest' });
    expect(blocked.status).toBe(428);
    expect(blocked.body).toMatchObject({ error: 'approval_required', kind: 'widen', family });
    const phone = await phoneFor(env, 'u2');
    const { id, start, signed } = await approve(env, 'u2', phone, 'widen', { family });
    expect(start.body.palmRequired).toBe(false);
    expect(signed.body.stepUp.status).toBe('approved');
    const widened = await app(env, 'u2', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest', stepUpId: id });
    expect(widened.status).toBe(200);
    expect(widened.body.connection.allowed).toBeUndefined();
    expect((await callTool(env, token, 'propose_move', { handle: 'e1', date: '2026-09-24', time: '10:30' })).isError).toBe(false);
    // Spent: the same approval cannot widen twice.
    await app(env, 'u2', 'PATCH', `/me/connections/${family}`, { allowed: 'read' });
    expect((await app(env, 'u2', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest', stepUpId: id })).status).toBe(428);
  });

  it('cannot be widened past what was granted at connection', async () => {
    const env = makeEnv();
    await connectAssistant(env, 'u3', 'Reader', 'calendar:read');
    const family = (await app(env, 'u3', 'GET', '/me/connect')).body.connections[0].family as string;
    const beyond = await app(env, 'u3', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest' });
    expect(beyond.status).toBe(409);
    expect(beyond.body.error).toBe('beyond_grant');
  });

  it('refuses a control request with nothing in it, and for a connection that is not there', async () => {
    const env = makeEnv();
    await connectAssistant(env, 'u4');
    const family = (await app(env, 'u4', 'GET', '/me/connect')).body.connections[0].family as string;
    expect((await app(env, 'u4', 'PATCH', `/me/connections/${family}`, {})).status).toBe(400);
    expect((await app(env, 'u4', 'PATCH', `/me/connections/nope`, { paused: true })).status).toBe(404);
    // Another account cannot touch it.
    expect((await app(env, 'someone-else', 'PATCH', `/me/connections/${family}`, { paused: true })).status).toBe(404);
  });
});

describe('Know Your Agent — prove_identity', () => {
  it('a key AG9 knows under a verified human earns the badge, with AG9’s word on it', async () => {
    installFakeAg9();
    const env = makeEnv();
    const agent = await makeAgentKey();
    ag9.known.set(agent.deviceId, { registered: true, verified: true, humanId: 'human-uuid-1' });
    const { token } = await connectAssistant(env, 'k1');

    const challenge = await callTool(env, token, 'identity_challenge');
    expect(challenge.isError).toBe(false);
    const message = /skeypr-kya-[A-Za-z0-9_]+/.exec(challenge.text)![0];
    const proof = await callTool(env, token, 'prove_identity', {
      deviceId: agent.deviceId,
      publicKey: agent.publicKey,
      message,
      signature: await agent.sign(message),
      timestamp: Date.now(),
    });
    expect(proof.isError).toBe(false);
    expect(proof.text).toContain('Verified');
    expect(ag9.calls).toEqual(['POST /v1/signatures/verify']);

    const connection = (await app(env, 'k1', 'GET', '/me/connect')).body.connections[0];
    expect(connection.identity).toMatchObject({ deviceId: agent.deviceId, signatureValid: true, registered: true, verified: true, humanId: 'human-uuid-1' });
    expect(connection.identityNonce).toBeUndefined();
    const log = (await app(env, 'k1', 'GET', '/me/connect')).body.activity.find((a: any) => a.tool === 'identity');
    expect(log.detail).toContain('verified — owned by a palm-verified human');
  });

  it('a key AG9 does not know is shown as holding a key, not verified', async () => {
    installFakeAg9();
    const env = makeEnv();
    const agent = await makeAgentKey();
    const { token } = await connectAssistant(env, 'k2');
    const message = /skeypr-kya-[A-Za-z0-9_]+/.exec((await callTool(env, token, 'identity_challenge')).text)![0];
    const proof = await callTool(env, token, 'prove_identity', { deviceId: agent.deviceId, publicKey: agent.publicKey, message, signature: await agent.sign(message), timestamp: Date.now() });
    expect(proof.isError).toBe(false);
    expect(proof.text).toContain('does not know it');
    expect((await app(env, 'k2', 'GET', '/me/connect')).body.connections[0].identity).toMatchObject({ signatureValid: true, registered: false, verified: false });
  });

  it('a forged signature never reaches AG9 and leaves no badge; the nonce is spent regardless', async () => {
    installFakeAg9();
    const env = makeEnv();
    const agent = await makeAgentKey();
    const other = await makeAgentKey();
    ag9.known.set(agent.deviceId, { registered: true, verified: true, humanId: 'h' });
    const { token } = await connectAssistant(env, 'k3');
    const message = /skeypr-kya-[A-Za-z0-9_]+/.exec((await callTool(env, token, 'identity_challenge')).text)![0];
    const forged = await callTool(env, token, 'prove_identity', { deviceId: agent.deviceId, publicKey: agent.publicKey, message, signature: await other.sign(message), timestamp: Date.now() });
    expect(forged.isError).toBe(true);
    expect(forged.text).toContain('does not verify');
    expect(ag9.calls).toEqual([]);
    expect((await app(env, 'k3', 'GET', '/me/connect')).body.connections[0].identity).toMatchObject({ signatureValid: false, verified: false });
    // The same (now genuinely signed) challenge cannot be replayed: the nonce went with the failure.
    const replay = await callTool(env, token, 'prove_identity', { deviceId: agent.deviceId, publicKey: agent.publicKey, message, signature: await agent.sign(message), timestamp: Date.now() });
    expect(replay.isError).toBe(true);
    expect(replay.text).toContain('Call identity_challenge first');
  });

  it('refuses a message that is not the challenge, and a proof with no challenge', async () => {
    installFakeAg9();
    const env = makeEnv();
    const agent = await makeAgentKey();
    const { token } = await connectAssistant(env, 'k4');
    const cold = await callTool(env, token, 'prove_identity', { deviceId: agent.deviceId, publicKey: agent.publicKey, message: 'ag9-register-1', signature: await agent.sign('ag9-register-1'), timestamp: Date.now() });
    expect(cold.isError).toBe(true);
    expect(cold.text).toContain('identity_challenge first');
    await callTool(env, token, 'identity_challenge');
    const wrong = await callTool(env, token, 'prove_identity', { deviceId: agent.deviceId, publicKey: agent.publicKey, message: identityMessage('not-mine'), signature: await agent.sign(identityMessage('not-mine')), timestamp: Date.now() });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toContain('exactly the string');
    const malformed = await callTool(env, token, 'prove_identity', { deviceId: 'x', publicKey: 'nope', message: 'm', signature: 's', timestamp: 1 });
    expect(malformed.isError).toBe(true);
    expect(ag9.calls).toEqual([]);
  });

  it('fails closed when AG9 cannot be reached: no badge, and a fresh challenge is needed', async () => {
    installFakeAg9();
    ag9.down = true;
    const env = makeEnv();
    const agent = await makeAgentKey();
    const { token } = await connectAssistant(env, 'k5');
    const message = /skeypr-kya-[A-Za-z0-9_]+/.exec((await callTool(env, token, 'identity_challenge')).text)![0];
    const proof = await callTool(env, token, 'prove_identity', { deviceId: agent.deviceId, publicKey: agent.publicKey, message, signature: await agent.sign(message), timestamp: Date.now() });
    expect(proof.isError).toBe(true);
    expect(proof.text).toContain('could not reach KYA');
    expect((await app(env, 'k5', 'GET', '/me/connect')).body.connections[0].identity).toBeUndefined();
  });

  it('a read-only assistant may still prove who it is', async () => {
    installFakeAg9();
    const env = makeEnv();
    const agent = await makeAgentKey();
    ag9.known.set(agent.deviceId, { registered: true, verified: false });
    const { token } = await connectAssistant(env, 'k6', 'Reader', 'calendar:read');
    const message = /skeypr-kya-[A-Za-z0-9_]+/.exec((await callTool(env, token, 'identity_challenge')).text)![0];
    const proof = await callTool(env, token, 'prove_identity', { deviceId: agent.deviceId, publicKey: agent.publicKey, message, signature: await agent.sign(message), timestamp: Date.now() });
    expect(proof.isError).toBe(false);
    expect(proof.text).toContain('not in good standing');
  });
});

describe('the person’s palm (optional, on top of Face ID)', () => {
  async function bindPalm(env: Env, uid: string) {
    const own = await makeAgentKey();
    const start = await bindStart(env, uid, own);
    expect(start.status).toBe(200);
    // KYA hands back the link that opens the Very app; no browser redirect any more.
    expect(start.body.registrationUrl).toContain('very://');
    expect((await app(env, uid, 'GET', '/me/identity')).body.identity.status).toBe('pending');
    // The person scans. AG9 now knows the key under a verified human.
    ag9.known.set(own.deviceId, { registered: true, verified: true, humanId: 'human-eli' });
    const after = await app(env, uid, 'GET', '/me/identity');
    expect(after.body.identity.status).toBe('verified');
    expect(after.body.identity.palmFor).toEqual({ widen: true, connect: true, delete: true });
    // The palm key IS the first phone: trusted on first use.
    expect((await app(env, uid, 'GET', '/me/connect')).body.devices).toMatchObject([{ deviceId: own.deviceId, status: 'active' }]);
    usePhone(env, uid, own);
    return own;
  }

  it('binds once, from a challenge the phone signed, and refuses a forged one', async () => {
    installFakeAg9();
    const env = makeEnv();
    const own = await makeAgentKey();
    const other = await makeAgentKey();
    const reg = await registrationFor(own);
    const forged = await app(env, 'o1', 'POST', '/me/identity', { deviceId: own.deviceId, publicKey: own.publicKey, message: reg.message, signature: await other.sign(reg.message), timestamp: reg.timestamp });
    expect(forged.status).toBe(400);
    expect(ag9.calls).toEqual([]);
    const bound = await bindPalm(env, 'o1');
    // Verified is final until removed — and removing it needs Face ID AND the palm.
    const again = await app(env, 'o1', 'POST', '/me/identity', { deviceId: own.deviceId, publicKey: own.publicKey, message: reg.message, signature: await own.sign(reg.message), timestamp: reg.timestamp });
    expect(again.status).toBe(409);
    expect((await app(env, 'o1', 'DELETE', '/me/identity')).status).toBe(428);
    const { id, start, signed } = await approve(env, 'o1', bound, 'policy', { subject: 'palm=remove' });
    expect(start.body.palmRequired).toBe(true);
    expect(signed.body.stepUp.status).toBe('pending');
    const sessionId = [...ag9.attestations.keys()].pop()!;
    ag9.attestations.set(sessionId, { status: 'pending', jwt: await ag9Attestation({ action_hash: start.body.actionHash, human_id: 'human-eli', device_id: bound.deviceId }) });
    expect((await app(env, 'o1', 'GET', `/me/stepup/${id}`)).body.stepUp.status).toBe('approved');
    expect((await app(env, 'o1', 'DELETE', '/me/identity', { stepUpId: id })).status).toBe(200);
    expect((await app(env, 'o1', 'GET', '/me/identity')).body.identity).toBeNull();
  });

  it('widening asks for Face ID AND the palm, binds the scan to that exact action, and spends it', async () => {
    installFakeAg9();
    const env = makeEnv();
    const own = await bindPalm(env, 'o2');
    const { token } = await connectAssistant(env, 'o2', 'Grok Bot', undefined, 'https://www.cursor.com/agents/mcp/oauth/callback');
    await app(env, 'o2', 'PUT', '/me/snapshot', { snapshot: SNAPSHOT });
    const family = (await app(env, 'o2', 'GET', '/me/connect')).body.connections[0].family as string;
    await app(env, 'o2', 'PATCH', `/me/connections/${family}`, { allowed: 'read' });

    const blocked = await app(env, 'o2', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest' });
    expect(blocked.status).toBe(428);
    expect(blocked.body).toMatchObject({ error: 'approval_required', kind: 'widen', family });

    const first = await approve(env, 'o2', own, 'widen', { family });
    expect(first.start.body.description).toBe('Allow Grok Bot (Cursor) to suggest changes to your Skeypr calendar');
    expect(first.start.body.palmRequired).toBe(true);
    // The Very app link arrives once the phone has signed: KYA opens the approval on the phone's proof.
    expect(first.start.body.verificationUrl).toBeNull();
    expect(first.signed.body.stepUp.verificationUrl).toContain('very://');
    const init = (ag9 as unknown as { lastInit: Record<string, string> }).lastInit;
    expect(init.device_id).toBe(own.deviceId);
    expect(init.audience).toBe('relay.test');
    expect(init.action_hash).toBe(await actionHash({ v: 2, uid: 'o2', kind: 'widen', family, subject: null, id: first.id }));
    // Signed on the phone, but the palm has not landed: still pending, still refused.
    expect(first.signed.body.stepUp).toMatchObject({ status: 'pending', appApproved: true, palmApproved: false });
    expect((await app(env, 'o2', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest', stepUpId: first.id })).status).toBe(428);

    // A scan for a DIFFERENT action is refused, and kills this request.
    const sessionId = [...ag9.attestations.keys()].pop()!;
    ag9.attestations.set(sessionId, { status: 'pending', jwt: await ag9Attestation({ action_hash: 'something-else', human_id: 'human-eli', device_id: own.deviceId }) });
    const wrong = await app(env, 'o2', 'GET', `/me/stepup/${first.id}`);
    expect(wrong.body.stepUp.status).toBe('failed');
    expect(wrong.body.reason).toContain('action');

    // The real one: phone signature + the right scan.
    const second = await approve(env, 'o2', own, 'widen', { family });
    const session2 = [...ag9.attestations.keys()].pop()!;
    ag9.attestations.set(session2, { status: 'pending', jwt: await ag9Attestation({ action_hash: second.start.body.actionHash, human_id: 'human-eli', device_id: own.deviceId }) });
    const approved = await app(env, 'o2', 'GET', `/me/stepup/${second.id}`);
    expect(approved.body.stepUp).toMatchObject({ status: 'approved', appApproved: true, palmApproved: true });

    const widened = await app(env, 'o2', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest', stepUpId: second.id });
    expect(widened.status).toBe(200);
    expect((await callTool(env, token, 'propose_move', { handle: 'e1', date: '2026-09-24', time: '10:30' })).isError).toBe(false);

    // Spent: narrowing and widening again needs a new approval.
    await app(env, 'o2', 'PATCH', `/me/connections/${family}`, { allowed: 'read' });
    expect((await app(env, 'o2', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest', stepUpId: second.id })).status).toBe(428);
    // Newest first: the real widen scan, the refused one, and the connect scan the harness made.
    const palmLog = (await app(env, 'o2', 'GET', '/me/connect')).body.activity.filter((a: any) => a.tool === 'palm');
    expect(palmLog.map((a: any) => a.ok)).toEqual([true, false, true]);
  });

  it('the palm alone can never approve: a scan with no phone signature stays pending', async () => {
    installFakeAg9();
    const env = makeEnv();
    const own = await bindPalm(env, 'o2b');
    await connectAssistant(env, 'o2b');
    const family = (await app(env, 'o2b', 'GET', '/me/connect')).body.connections[0].family as string;
    await app(env, 'o2b', 'PATCH', `/me/connections/${family}`, { allowed: 'read' });
    const before = ag9.attestations.size;
    const start = await app(env, 'o2b', 'POST', '/me/stepup', { kind: 'widen', family });
    expect(start.body.palmRequired).toBe(true);
    // With KYA no approval even exists until the phone signs its proof: nothing to scan.
    expect(ag9.attestations.size).toBe(before);
    const polled = await app(env, 'o2b', 'GET', `/me/stepup/${start.body.id}`);
    expect(polled.body.stepUp).toMatchObject({ status: 'pending', appApproved: false, palmApproved: false });
    expect((await app(env, 'o2b', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest', stepUpId: start.body.id })).status).toBe(428);
  });

  it('refuses an approval KYA ties to the wrong audience, human or device', async () => {
    installFakeAg9();
    const env = makeEnv();
    const own = await bindPalm(env, 'o3');
    await connectAssistant(env, 'o3');
    const family = (await app(env, 'o3', 'GET', '/me/connect')).body.connections[0].family as string;
    await app(env, 'o3', 'PATCH', `/me/connections/${family}`, { allowed: 'read' });
    // Every case carries the right action hash, so only the named claim is wrong.
    const cases: [string, (hash: string) => Promise<string>][] = [
      ['audience', (h) => ag9Attestation({ action_hash: h, human_id: 'human-eli', device_id: own.deviceId }, { audience: 'someone-else.test' })],
      ['human_id', (h) => ag9Attestation({ action_hash: h, human_id: 'another-human', device_id: own.deviceId })],
      ['device_id', (h) => ag9Attestation({ action_hash: h, human_id: 'human-eli', device_id: 'not-the-phone' })],
    ];
    for (const [label, make] of cases) {
      const { id, start } = await approve(env, 'o3', own, 'widen', { family });
      const sessionId = [...ag9.attestations.keys()].pop()!;
      ag9.attestations.set(sessionId, { status: 'pending', jwt: await make(start.body.actionHash) });
      const poll = await app(env, 'o3', 'GET', `/me/stepup/${id}`);
      expect(poll.body.stepUp.status, label).toBe('failed');
      expect((await app(env, 'o3', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest', stepUpId: id })).status, label).toBe(428);
    }
  });

  it('without a palm, Face ID alone approves; without a signed approval, nothing widens', async () => {
    installFakeAg9();
    const env = makeEnv();
    await connectAssistant(env, 'o4');
    const family = (await app(env, 'o4', 'GET', '/me/connect')).body.connections[0].family as string;
    await app(env, 'o4', 'PATCH', `/me/connections/${family}`, { allowed: 'read' });
    // Without a signed approval the gate is closed, not open.
    expect((await app(env, 'o4', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest' })).status).toBe(428);
    const phone = await phoneFor(env, 'o4');
    const { id, start, signed } = await approve(env, 'o4', phone, 'widen', { family });
    expect(start.body.palmRequired).toBe(false);
    expect(start.body.verificationUrl).toBeNull();
    expect(signed.body.stepUp.status).toBe('approved');
    expect(ag9.calls).toEqual([]);
    expect((await app(env, 'o4', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest', stepUpId: id })).status).toBe(200);
  });

  it('turning the palm off for widening is itself palm-gated, and AG9 being down holds it rather than waving it through', async () => {
    installFakeAg9();
    const env = makeEnv();
    const own = await bindPalm(env, 'o5');
    await connectAssistant(env, 'o5');
    const family = (await app(env, 'o5', 'GET', '/me/connect')).body.connections[0].family as string;
    await app(env, 'o5', 'PATCH', `/me/connections/${family}`, { allowed: 'read' });
    ag9.down = true;
    expect((await approve(env, 'o5', own, 'widen', { family })).signed.status).toBe(503);
    expect((await app(env, 'o5', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest' })).status).toBe(428);
    expect((await app(env, 'o5', 'POST', '/me/identity/policy', { palmFor: { widen: false } })).status).toBe(428);
    ag9.down = false;
    // Turning it on costs nothing; turning it off needs the phone and the palm.
    expect((await app(env, 'o5', 'POST', '/me/identity/policy', { palmFor: { delete: true } })).status).toBe(200);
    const { id, start } = await approve(env, 'o5', own, 'policy', { subject: 'palmFor.widen=off' });
    const sessionId = [...ag9.attestations.keys()].pop()!;
    ag9.attestations.set(sessionId, { status: 'pending', jwt: await ag9Attestation({ action_hash: start.body.actionHash, human_id: 'human-eli', device_id: own.deviceId }) });
    expect((await app(env, 'o5', 'GET', `/me/stepup/${id}`)).body.stepUp.status).toBe('approved');
    const policy = await app(env, 'o5', 'POST', '/me/identity/policy', { palmFor: { widen: false }, stepUpId: id });
    expect(policy.status).toBe(200);
    expect(policy.body.identity.palmFor).toEqual({ widen: false, connect: true, delete: true });
    // Now widening needs only Face ID.
    const widen = await approve(env, 'o5', own, 'widen', { family });
    expect(widen.start.body.palmRequired).toBe(false);
    expect((await app(env, 'o5', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest', stepUpId: widen.id })).status).toBe(200);
  });

  it('removing the palm while AG9 is down is scheduled a week out, visible, and cancellable from a phone', async () => {
    installFakeAg9();
    const env = makeEnv();
    const own = await bindPalm(env, 'o6');
    ag9.down = true;
    expect((await approve(env, 'o6', own, 'policy', { subject: 'palm=remove' })).signed.status).toBe(503);
    const scheduled = await app(env, 'o6', 'DELETE', '/me/identity', { schedule: true });
    expect(scheduled.status).toBe(202);
    const state = await app(env, 'o6', 'GET', '/me/connect');
    expect(state.body.identity.status).toBe('verified');
    expect(typeof state.body.identity.removalAt).toBe('number');
    const ts = Date.now();
    const cancel = await app(env, 'o6', 'POST', '/me/identity/cancel-removal', {
      proof: { deviceId: own.deviceId, ts, signature: await own.sign(`skeypr-device:v1:cancel-removal:o6:${own.deviceId}:${ts}`) },
    });
    expect(cancel.status).toBe(200);
    expect((await app(env, 'o6', 'GET', '/me/connect')).body.identity.removalAt).toBeNull();
  });
});
