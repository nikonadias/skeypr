import { afterEach, describe, expect, it, vi } from 'vitest';

import worker from '../src/index';
import { CONNECT_REQUEST_TTL_MS } from '../src/connect/types';
import { idToken } from './helpers';
import { app, approve, beginConnect, callTool, connectAssistant, installFakeAg9, ISSUER, makeAgentKey, makeEnv, phoneFor, pollPending, registerDevice, SNAPSHOT, usePhone, type Phone, bindStart } from './controlHelpers';

/**
 * The connect gate: an assistant that signed in on the consent page waits
 * for the person's phone. What is pinned: no code exists until the phone's
 * signed yes; the page learns the decision only with the same sign-in; a
 * code is handed over exactly once; deny and expiry leave through the
 * assistant's redirect as access_denied; the gate off is the only way to
 * skip the wait, and switching it off is itself a signed decision. And the
 * delete gate: an assistant's deletion is applied only on a signed yes.
 */

afterEach(() => vi.useRealTimers());

async function deviceProof(phone: Phone, purpose: string, uid: string, ts = Date.now()) {
  return { deviceId: phone.deviceId, ts, signature: await phone.sign(`skeypr-device:v1:${purpose}:${uid}:${phone.deviceId}:${ts}`) };
}

describe('an assistant waiting to connect', () => {
  it('gets no code until the phone says yes; then exactly one, which still needs PKCE', async () => {
    installFakeAg9();
    const env = makeEnv();
    const phone = await phoneFor(env, 'g1');
    const begun = await beginConnect(env, 'g1', 'Claude');
    expect(begun.status).toBe(200);
    expect(begun.complete.pending).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(begun.complete.redirect).toBeUndefined();

    // The app sees the request, with the vendor from the redirect host and nothing secret.
    const state = await app(env, 'g1', 'GET', '/me/connect');
    expect(state.body.requests).toHaveLength(1);
    expect(state.body.requests[0]).toMatchObject({ id: begun.complete.pending, clientName: 'Claude', vendor: { name: 'Claude', known: true }, scope: ['calendar:read', 'calendar:propose'], status: 'pending' });
    expect(state.body.requests[0].challenge).toBeUndefined();
    expect(state.body.requests[0].redirectUri).toBeUndefined();

    // Still waiting.
    expect(await pollPending(env, 'g1', begun.complete.pending!)).toMatchObject({ http: 200, status: 'pending' });
    expect((await app(env, 'g1', 'GET', '/me/connect')).body.connections).toHaveLength(0);

    // The phone: Face ID → signature → approve the request with that step-up.
    const { id, start } = await approve(env, 'g1', phone, 'connect', { subject: begun.complete.pending });
    expect(start.body.description).toBe('Connect a new assistant to your Skeypr calendar');
    expect((await app(env, 'g1', 'POST', `/me/connect-requests/${begun.complete.pending}/approve`, {})).status).toBe(428);
    const approved = await app(env, 'g1', 'POST', `/me/connect-requests/${begun.complete.pending}/approve`, { stepUpId: id });
    expect(approved.status).toBe(200);
    expect(approved.body.request.status).toBe('approved');

    const first = await pollPending(env, 'g1', begun.complete.pending!);
    expect(first.status).toBe('approved');
    expect(new URL(first.redirect!).searchParams.get('state')).toBe('st-1');
    // Exactly once: the next poll finds nothing to hand over.
    const second = await pollPending(env, 'g1', begun.complete.pending!);
    expect(second.status).toBe('expired');
    expect(second.redirect).toContain('error=access_denied');

    const tok = await begun.exchange(first.redirect!);
    expect(tok.status).toBe(200);
    expect(typeof tok.body.access_token).toBe('string');
    // The code was single-use: a second exchange, even with the right verifier, is refused.
    expect((await begun.exchange(first.redirect!)).status).toBe(400);
    expect((await app(env, 'g1', 'GET', '/me/connect')).body.connections[0]).toMatchObject({ clientName: 'Claude', vendor: { name: 'Claude' } });
    expect((await app(env, 'g1', 'GET', '/me/connect')).body.requests).toHaveLength(0);
  });

  it('the poll is tied to the sign-in: another account learns nothing from the id', async () => {
    installFakeAg9();
    const env = makeEnv();
    await phoneFor(env, 'g2');
    const begun = await beginConnect(env, 'g2');
    const stranger = await pollPending(env, 'someone-else', begun.complete.pending!);
    expect(stranger.status).toBe('expired');
    expect(stranger.redirect).toBe('');
    expect((await app(env, 'someone-else', 'GET', '/me/connect')).body.requests).toHaveLength(0);
    // And a made-up id for the right account is simply expired, not an error.
    expect((await pollPending(env, 'g2', 'nope-nope-nope')).status).toBe('expired');
  });

  it('deny needs only a device proof, and sends the assistant away with access_denied', async () => {
    installFakeAg9();
    const env = makeEnv();
    const phone = await phoneFor(env, 'g3');
    const begun = await beginConnect(env, 'g3');
    // A bare sign-in cannot deny.
    expect((await app(env, 'g3', 'POST', `/me/connect-requests/${begun.complete.pending}/deny`, {})).status).toBe(400);
    const denied = await app(env, 'g3', 'POST', `/me/connect-requests/${begun.complete.pending}/deny`, { proof: await deviceProof(phone, 'deny-connect', 'g3') });
    expect(denied.status).toBe(200);
    const polled = await pollPending(env, 'g3', begun.complete.pending!);
    expect(polled.status).toBe('denied');
    expect(polled.redirect).toContain('error=access_denied');
    expect(polled.redirect).toContain('state=st-1');
    // Too late to approve.
    const { id } = await approve(env, 'g3', phone, 'connect', { subject: begun.complete.pending });
    expect((await app(env, 'g3', 'POST', `/me/connect-requests/${begun.complete.pending}/approve`, { stepUpId: id })).status).toBe(409);
    const log = (await app(env, 'g3', 'GET', '/me/connect')).body.activity.find((a: any) => a.tool === 'connect_denied');
    expect(log.ok).toBe(false);
  });

  it('expires after ten minutes; a late approval is refused', async () => {
    installFakeAg9();
    const env = makeEnv();
    const phone = await phoneFor(env, 'g4');
    vi.useFakeTimers();
    vi.setSystemTime(Date.now());
    const begun = await beginConnect(env, 'g4');
    vi.setSystemTime(Date.now() + CONNECT_REQUEST_TTL_MS + 1000);
    expect((await pollPending(env, 'g4', begun.complete.pending!)).status).toBe('expired');
    const { id } = await approve(env, 'g4', phone, 'connect', { subject: begun.complete.pending });
    expect((await app(env, 'g4', 'POST', `/me/connect-requests/${begun.complete.pending}/approve`, { stepUpId: id })).status).toBe(410);
    expect((await app(env, 'g4', 'GET', '/me/connect')).body.requests).toHaveLength(0);
  });

  it('an account with no phone cannot be connected to at all; three requests may wait at once', async () => {
    installFakeAg9();
    const env = makeEnv();
    const none = await beginConnect(env, 'g5');
    expect(none.status).toBe(409);
    expect(none.complete.error).toBe('no_device');
    expect(none.complete.error_description).toContain('Open Skeypr on your iPhone');
    await phoneFor(env, 'g5');
    for (let i = 0; i < 3; i++) expect((await beginConnect(env, 'g5', `Bot ${i}`)).complete.pending).toBeTruthy();
    const fourth = await beginConnect(env, 'g5', 'Bot 3');
    expect(fourth.status).toBe(409);
    expect(fourth.complete.error).toBe('too_many_pending');
  });

  it('a signature for a different request is refused, and a phone in cooling-off cannot approve', async () => {
    installFakeAg9();
    const env = makeEnv();
    const phone = await phoneFor(env, 'g6');
    const a = await beginConnect(env, 'g6', 'A');
    const b = await beginConnect(env, 'g6', 'B');
    const forA = await approve(env, 'g6', phone, 'connect', { subject: a.complete.pending });
    expect((await app(env, 'g6', 'POST', `/me/connect-requests/${b.complete.pending}/approve`, { stepUpId: forA.id })).status).toBe(428);
    const newPhone = await makeAgentKey();
    await registerDevice(env, 'g6', newPhone, 'New');
    const fromNew = await approve(env, 'g6', newPhone, 'connect', { subject: b.complete.pending });
    expect(fromNew.signed.status).toBe(403);
    expect((await pollPending(env, 'g6', b.complete.pending!)).status).toBe('pending');
  });

  it('with the palm on for connecting, the request waits for both the signature and the scan', async () => {
    installFakeAg9();
    const env = makeEnv();
    const own = await makeAgentKey();
    await bindStart(env, 'g7', own);
    const { ag9 } = await import('./controlHelpers');
    ag9.known.set(own.deviceId, { registered: true, verified: true, humanId: 'human-eli' });
    expect((await app(env, 'g7', 'GET', '/me/identity')).body.identity.status).toBe('verified');
    usePhone(env, 'g7', own);
    const begun = await beginConnect(env, 'g7');
    const { id, start, signed } = await approve(env, 'g7', own, 'connect', { subject: begun.complete.pending });
    expect(start.body.palmRequired).toBe(true);
    expect(signed.body.stepUp.status).toBe('pending');
    expect((await app(env, 'g7', 'POST', `/me/connect-requests/${begun.complete.pending}/approve`, { stepUpId: id })).status).toBe(428);
    const { scan } = await import('./controlHelpers');
    expect((await scan(env, 'g7', own, id, start.body.actionHash)).body.stepUp.status).toBe('approved');
    expect((await app(env, 'g7', 'POST', `/me/connect-requests/${begun.complete.pending}/approve`, { stepUpId: id })).status).toBe(200);
    expect((await pollPending(env, 'g7', begun.complete.pending!)).status).toBe('approved');
  });

  it('with the gate switched off (a signed decision), the code is minted as before', async () => {
    installFakeAg9();
    const env = makeEnv();
    const phone = await phoneFor(env, 'g8');
    const { id } = await approve(env, 'g8', phone, 'policy', { subject: 'gates.connect=off' });
    expect((await app(env, 'g8', 'POST', '/me/gates', { connect: false, stepUpId: id })).body.gates.connect).toBe(false);
    const begun = await beginConnect(env, 'g8');
    expect(begun.complete.pending).toBeUndefined();
    expect(begun.complete.redirect).toContain('code=');
    expect((await begun.exchange(begun.complete.redirect!)).status).toBe(200);
  });

  it('client_name is a label: control characters and markup never reach the request', async () => {
    installFakeAg9();
    const env = makeEnv();
    await phoneFor(env, 'g9');
    const begun = await beginConnect(env, 'g9', 'Claude<script>alert(1)</script>\u0007 and more words than would fit in sixty four characters of name');
    const req = (await app(env, 'g9', 'GET', '/me/connect')).body.requests[0];
    expect(req.clientName).not.toContain('<');
    expect(req.clientName).not.toContain('\u0007');
    expect(req.clientName.length).toBeLessThanOrEqual(64);
    expect(req.vendor.name).toBe('Claude');
    void begun;
  });
});

describe('a deletion an assistant asked for', () => {
  async function proposedDelete(uid: string) {
    const env = makeEnv();
    const phone = await phoneFor(env, uid);
    const { token } = await connectAssistant(env, uid);
    await app(env, uid, 'PUT', '/me/snapshot', { snapshot: SNAPSHOT });
    const asked = await callTool(env, token, 'propose_delete', { handle: 'e1' });
    expect(asked.isError).toBe(false);
    const proposal = (await app(env, uid, 'GET', '/me/connect')).body.proposals[0];
    expect(proposal.kind).toBe('delete');
    const family = (await app(env, uid, 'GET', '/me/connect')).body.connections[0].family as string;
    return { env, phone, token, proposal, family };
  }

  it('is applied only on a signed yes naming that proposal; dismissing needs nothing', async () => {
    installFakeAg9();
    const { env, phone, proposal, family } = await proposedDelete('x1');
    const bare = await app(env, 'x1', 'POST', `/me/proposals/${proposal.id}`, { outcome: 'applied' });
    expect(bare.status).toBe(428);
    expect(bare.body).toMatchObject({ error: 'approval_required', kind: 'delete', family, subject: proposal.id });
    // An approval for a different proposal does not do.
    const other = await approve(env, 'x1', phone, 'delete', { family, subject: 'p_other' });
    expect((await app(env, 'x1', 'POST', `/me/proposals/${proposal.id}`, { outcome: 'applied', stepUpId: other.id })).status).toBe(428);
    const { id, start } = await approve(env, 'x1', phone, 'delete', { family, subject: proposal.id });
    // Named by the vendor the redirect host proves, not by what the client called itself.
    expect(start.body.description).toBe("Let Claude's deletion go through in Skeypr");
    const applied = await app(env, 'x1', 'POST', `/me/proposals/${proposal.id}`, { outcome: 'applied', stepUpId: id, objectId: 'local-1' });
    expect(applied.status).toBe(200);
    expect(applied.body.proposal.status).toBe('applied');
    // Spent.
    expect((await app(env, 'x1', 'POST', `/me/proposals/${proposal.id}`, { outcome: 'applied', stepUpId: id })).body.proposal.status).toBe('applied');
  });

  it('dismissing, and non-deletions, need no approval', async () => {
    installFakeAg9();
    const { env, token, proposal } = await proposedDelete('x2');
    expect((await app(env, 'x2', 'POST', `/me/proposals/${proposal.id}`, { outcome: 'dismissed' })).status).toBe(200);
    await callTool(env, token, 'propose_move', { handle: 'e1', date: '2026-09-24', time: '10:30' });
    const move = (await app(env, 'x2', 'GET', '/me/connect')).body.proposals[0];
    expect((await app(env, 'x2', 'POST', `/me/proposals/${move.id}`, { outcome: 'applied' })).status).toBe(200);
  });

  it('with the delete gate switched off (signed), a deletion applies like any other change', async () => {
    installFakeAg9();
    const { env, phone, proposal } = await proposedDelete('x3');
    const { id } = await approve(env, 'x3', phone, 'policy', { subject: 'gates.delete=off' });
    expect((await app(env, 'x3', 'POST', '/me/gates', { delete: false, stepUpId: id })).status).toBe(200);
    expect((await app(env, 'x3', 'POST', `/me/proposals/${proposal.id}`, { outcome: 'applied' })).status).toBe(200);
  });
});

describe('the consent page', () => {
  it('carries the waiting state, the poll, and the Open Skeypr link', async () => {
    const env = makeEnv();
    const reg = (await (
      await worker.fetch(new Request(`${ISSUER}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }) }), env)
    ).json()) as { client_id: string };
    const page = await worker.fetch(
      new Request(`${ISSUER}/oauth/authorize?response_type=code&client_id=${reg.client_id}&redirect_uri=${encodeURIComponent('https://claude.ai/api/mcp/auth_callback')}&code_challenge=${'a'.repeat(43)}&code_challenge_method=S256&scope=calendar:read`),
      env,
    );
    const html = await page.text();
    expect(html).toContain('Approve in Skeypr on your iPhone');
    expect(html).toContain('/oauth/authorize/pending');
    expect(html).toContain('skeyprapp://approve/');
    expect(html).toContain('You said no in Skeypr. Nothing was connected.');
    void idToken;
  });
});
