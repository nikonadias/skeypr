import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEVICE_COOLING_OFF_MS, STEP_UP_TTL_MS } from '../src/connect/types';
import { idToken } from './helpers';
import { app, approve, connectAssistant, installFakeAg9, makeAgentKey, makeEnv, registerDevice, type Phone } from './controlHelpers';

/**
 * The phones, and the approvals they sign. What is pinned:
 *   - the first phone is trusted on first use; every later phone waits a
 *     day unless an active phone vouches, and any phone can deny it;
 *   - an approval is one signature over one step-up for one exact action,
 *     from an active phone, used once, dead after ten minutes;
 *   - a stolen sign-in (a bare Firebase token) can tighten things and ask,
 *     but can never approve, loosen, deny or reset;
 *   - loosening any gate is itself a signed decision; tightening is free.
 */

afterEach(() => vi.useRealTimers());

async function deviceProof(phone: Phone, purpose: string, uid: string, ts = Date.now()) {
  return { deviceId: phone.deviceId, ts, signature: await phone.sign(`skeypr-device:v1:${purpose}:${uid}:${phone.deviceId}:${ts}`) };
}

describe('phones', () => {
  it('the first phone is trusted on first use; the second waits a day and can be vouched for sooner', async () => {
    installFakeAg9();
    const env = makeEnv();
    const first = await makeAgentKey();
    const second = await makeAgentKey();
    const a = await registerDevice(env, 'd1', first, 'Eli’s iPhone');
    expect(a.status).toBe(200);
    expect(a.body.device).toMatchObject({ deviceId: first.deviceId, status: 'active', name: 'Eli’s iPhone' });
    expect(a.body.device.publicKey).toBeUndefined();

    const b = await registerDevice(env, 'd1', second, 'New iPhone');
    expect(b.body.device.status).toBe('pending');
    expect(b.body.device.activeAt - b.body.device.registeredAt).toBe(DEVICE_COOLING_OFF_MS);
    expect((await app(env, 'd1', 'GET', '/me/connect')).body.devices.map((d: any) => d.status)).toEqual(['active', 'pending']);

    // The pending phone cannot approve anything yet.
    await connectAssistant(env, 'd1');
    const family = (await app(env, 'd1', 'GET', '/me/connect')).body.connections[0].family as string;
    await app(env, 'd1', 'PATCH', `/me/connections/${family}`, { allowed: 'read' });
    const fromPending = await approve(env, 'd1', second, 'widen', { family });
    expect(fromPending.signed.status).toBe(403);
    expect(fromPending.signed.body.error).toBe('device_not_active');

    // The first phone vouches for it.
    const vouch = await approve(env, 'd1', first, 'device', { subject: second.deviceId });
    expect(vouch.start.body.description).toBe('Let the phone New iPhone approve for your Skeypr account');
    expect((await app(env, 'd1', 'POST', `/me/devices/${second.deviceId}/approve`, {})).status).toBe(428);
    const approved = await app(env, 'd1', 'POST', `/me/devices/${second.deviceId}/approve`, { stepUpId: vouch.id });
    expect(approved.status).toBe(200);
    expect(approved.body.device).toMatchObject({ status: 'active', approvedBy: first.deviceId });
    // And now it approves.
    const now = await approve(env, 'd1', second, 'widen', { family });
    expect(now.signed.body.stepUp.status).toBe('approved');
  });

  it('a waiting phone becomes active on its own once the day has passed', async () => {
    installFakeAg9();
    const env = makeEnv();
    const first = await makeAgentKey();
    const second = await makeAgentKey();
    await registerDevice(env, 'd2', first);
    vi.useFakeTimers();
    vi.setSystemTime(Date.now());
    await registerDevice(env, 'd2', second);
    vi.setSystemTime(Date.now() + DEVICE_COOLING_OFF_MS + 1000);
    expect((await app(env, 'd2', 'GET', '/me/connect')).body.devices.map((d: any) => d.status)).toEqual(['active', 'active']);
  });

  it('any registered phone can deny a waiting one with a device proof — no Face ID, and never itself', async () => {
    installFakeAg9();
    const env = makeEnv();
    const first = await makeAgentKey();
    const second = await makeAgentKey();
    await registerDevice(env, 'd3', first);
    await registerDevice(env, 'd3', second);
    // A bare token cannot deny.
    expect((await app(env, 'd3', 'POST', `/me/devices/${second.deviceId}/deny`, {})).status).toBe(400);
    // A phone cannot deny itself.
    expect((await app(env, 'd3', 'POST', `/me/devices/${second.deviceId}/deny`, { proof: await deviceProof(second, 'deny-device', 'd3') })).status).toBe(400);
    // A proof signed for the wrong purpose is not a denial.
    expect((await app(env, 'd3', 'POST', `/me/devices/${second.deviceId}/deny`, { proof: await deviceProof(first, 'register', 'd3') })).status).toBe(400);
    // A stale proof is refused.
    expect((await app(env, 'd3', 'POST', `/me/devices/${second.deviceId}/deny`, { proof: await deviceProof(first, 'deny-device', 'd3', Date.now() - 10 * 60 * 1000) })).status).toBe(400);
    const denied = await app(env, 'd3', 'POST', `/me/devices/${second.deviceId}/deny`, { proof: await deviceProof(first, 'deny-device', 'd3') });
    expect(denied.status).toBe(200);
    expect((await app(env, 'd3', 'GET', '/me/connect')).body.devices).toHaveLength(1);
    const log = (await app(env, 'd3', 'GET', '/me/connect')).body.activity.find((a: any) => a.tool === 'device' && a.ok === false);
    expect(log.detail).toContain('denied');
  });

  it('registering needs a proof from the key being registered, and a phone re-registering just updates its name', async () => {
    installFakeAg9();
    const env = makeEnv();
    const phone = await makeAgentKey();
    const other = await makeAgentKey();
    const ts = Date.now();
    const forged = await app(env, 'd4', 'POST', '/me/devices', {
      deviceId: phone.deviceId,
      publicKey: phone.publicKey,
      name: 'x',
      proof: { deviceId: phone.deviceId, ts, signature: await other.sign(`skeypr-device:v1:register:d4:${phone.deviceId}:${ts}`) },
    });
    expect(forged.status).toBe(400);
    // A proof for another account is not a proof for this one.
    const wrongUid = await app(env, 'd4', 'POST', '/me/devices', {
      deviceId: phone.deviceId,
      publicKey: phone.publicKey,
      name: 'x',
      proof: { deviceId: phone.deviceId, ts, signature: await phone.sign(`skeypr-device:v1:register:someone-else:${phone.deviceId}:${ts}`) },
    });
    expect(wrongUid.status).toBe(400);
    expect((await registerDevice(env, 'd4', phone, 'First name')).body.device.status).toBe('active');
    const again = await registerDevice(env, 'd4', phone, 'Renamed');
    expect(again.body.device).toMatchObject({ status: 'active', name: 'Renamed' });
    expect((await app(env, 'd4', 'GET', '/me/connect')).body.devices).toHaveLength(1);
  });

  it('removing a phone is signed; removing the last one closes every gate until a new phone clears cooling-off', async () => {
    installFakeAg9();
    const env = makeEnv();
    const phone = await makeAgentKey();
    await registerDevice(env, 'd5', phone);
    await connectAssistant(env, 'd5');
    const family = (await app(env, 'd5', 'GET', '/me/connect')).body.connections[0].family as string;
    expect((await app(env, 'd5', 'DELETE', `/me/devices/${phone.deviceId}`, {})).status).toBe(428);
    const removal = await approve(env, 'd5', phone, 'device', { subject: `remove:${phone.deviceId}` });
    expect(removal.start.body.description).toContain('Remove the phone');
    const removed = await app(env, 'd5', 'DELETE', `/me/devices/${phone.deviceId}`, { stepUpId: removal.id });
    expect(removed.status).toBe(200);
    expect(removed.body.remaining).toBe(0);
    // Nothing can be approved now — and a NEW phone is not trusted on first use any more.
    expect((await app(env, 'd5', 'POST', '/me/stepup', { kind: 'widen', family })).body.error).toBe('no_device');
    await app(env, 'd5', 'PATCH', `/me/connections/${family}`, { allowed: 'read' });
    expect((await app(env, 'd5', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest' })).status).toBe(428);
    const replacement = await makeAgentKey();
    expect((await registerDevice(env, 'd5', replacement)).body.device.status).toBe('pending');
  });

  it('a total reset needs a sign-in from the last five minutes, then the next phone is trusted on first use again', async () => {
    installFakeAg9();
    const env = makeEnv();
    const phone = await makeAgentKey();
    await registerDevice(env, 'd6', phone);
    const old = await idToken('d6', { claims: { auth_time: Math.floor(Date.now() / 1000) - 3600 } });
    const stale = await app(env, 'd6', 'POST', '/me/devices/reset', {}, old);
    expect(stale.status).toBe(403);
    expect(stale.body.error).toBe('fresh_sign_in_required');
    const fresh = await idToken('d6', { claims: { auth_time: Math.floor(Date.now() / 1000) - 30 } });
    expect((await app(env, 'd6', 'POST', '/me/devices/reset', {}, fresh)).status).toBe(200);
    expect((await app(env, 'd6', 'GET', '/me/connect')).body.devices).toEqual([]);
    const next = await makeAgentKey();
    expect((await registerDevice(env, 'd6', next)).body.device.status).toBe('active');
  });

  it('holds at most five phones', async () => {
    installFakeAg9();
    const env = makeEnv();
    for (let i = 0; i < 5; i++) expect((await registerDevice(env, 'd7', await makeAgentKey())).status).toBe(200);
    const sixth = await registerDevice(env, 'd7', await makeAgentKey());
    expect(sixth.status).toBe(409);
    expect(sixth.body.error).toBe('too_many_devices');
  });
});

describe('one approval, one action', () => {
  async function narrowed(uid: string) {
    const env = makeEnv();
    const phone = await makeAgentKey();
    await registerDevice(env, uid, phone);
    await connectAssistant(env, uid);
    const family = (await app(env, uid, 'GET', '/me/connect')).body.connections[0].family as string;
    await app(env, uid, 'PATCH', `/me/connections/${family}`, { allowed: 'read' });
    return { env, phone, family };
  }

  it('a signature for a different step-up, a different phone, or a different hash is refused', async () => {
    installFakeAg9();
    const { env, phone, family } = await narrowed('a1');
    const other = await makeAgentKey();
    const one = await app(env, 'a1', 'POST', '/me/stepup', { kind: 'widen', family });
    const two = await app(env, 'a1', 'POST', '/me/stepup', { kind: 'widen', family });
    const sigForTwo = await phone.sign(`skeypr-approve:v1:${phone.deviceId}:${two.body.id}:${two.body.actionHash}`);
    const crossed = await app(env, 'a1', 'POST', `/me/stepup/${one.body.id}/approve`, { deviceId: phone.deviceId, signature: sigForTwo });
    expect(crossed.status).toBe(400);
    expect(crossed.body.error).toBe('bad_signature');
    const foreign = await app(env, 'a1', 'POST', `/me/stepup/${one.body.id}/approve`, {
      deviceId: other.deviceId,
      signature: await other.sign(`skeypr-approve:v1:${other.deviceId}:${one.body.id}:${one.body.actionHash}`),
    });
    expect(foreign.status).toBe(400);
    expect(foreign.body.error).toBe('unknown_device');
    const wrongHash = await app(env, 'a1', 'POST', `/me/stepup/${one.body.id}/approve`, {
      deviceId: phone.deviceId,
      signature: await phone.sign(`skeypr-approve:v1:${phone.deviceId}:${one.body.id}:not-the-hash`),
    });
    expect(wrongHash.status).toBe(400);
    expect((await app(env, 'a1', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest', stepUpId: one.body.id })).status).toBe(428);
    // A device proof can never stand in for an approval: different prefix, different meaning.
    const proofAsApproval = await app(env, 'a1', 'POST', `/me/stepup/${one.body.id}/approve`, {
      deviceId: phone.deviceId,
      signature: await phone.sign(`skeypr-device:v1:register:a1:${phone.deviceId}:${Date.now()}`),
    });
    expect(proofAsApproval.status).toBe(400);
  });

  it('an approval is spent by the action it names and by nothing else', async () => {
    installFakeAg9();
    const { env, phone, family } = await narrowed('a2');
    await connectAssistant(env, 'a2', 'Second');
    const otherFamily = (await app(env, 'a2', 'GET', '/me/connect')).body.connections.find((c: any) => c.family !== family).family as string;
    await app(env, 'a2', 'PATCH', `/me/connections/${otherFamily}`, { allowed: 'read' });
    const { id } = await approve(env, 'a2', phone, 'widen', { family });
    // Not for the other assistant.
    expect((await app(env, 'a2', 'PATCH', `/me/connections/${otherFamily}`, { allowed: 'suggest', stepUpId: id })).status).toBe(428);
    // Not for a different kind of action.
    expect((await app(env, 'a2', 'POST', '/me/gates', { connect: false, stepUpId: id })).status).toBe(428);
    // Exactly for this one, once.
    expect((await app(env, 'a2', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest', stepUpId: id })).status).toBe(200);
    await app(env, 'a2', 'PATCH', `/me/connections/${family}`, { allowed: 'read' });
    expect((await app(env, 'a2', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest', stepUpId: id })).status).toBe(428);
    // Signing it again is refused: it is already decided.
    const again = await app(env, 'a2', 'POST', `/me/stepup/${id}/approve`, {
      deviceId: phone.deviceId,
      signature: await phone.sign(`skeypr-approve:v1:${phone.deviceId}:${id}:x`),
    });
    expect(again.status).toBe(409);
  });

  it('an approval dies after ten minutes, signed or not', async () => {
    installFakeAg9();
    const { env, phone, family } = await narrowed('a3');
    vi.useFakeTimers();
    vi.setSystemTime(Date.now());
    const { id, signed } = await approve(env, 'a3', phone, 'widen', { family });
    expect(signed.body.stepUp.status).toBe('approved');
    vi.setSystemTime(Date.now() + STEP_UP_TTL_MS + 1000);
    expect((await app(env, 'a3', 'GET', `/me/stepup/${id}`)).body.stepUp.status).toBe('expired');
    expect((await app(env, 'a3', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest', stepUpId: id })).status).toBe(428);
    const late = await app(env, 'a3', 'POST', '/me/stepup', { kind: 'widen', family });
    vi.setSystemTime(Date.now() + STEP_UP_TTL_MS + 1000);
    const tooLate = await app(env, 'a3', 'POST', `/me/stepup/${late.body.id}/approve`, {
      deviceId: phone.deviceId,
      signature: await phone.sign(`skeypr-approve:v1:${phone.deviceId}:${late.body.id}:${late.body.actionHash}`),
    });
    expect(tooLate.status).toBe(410);
  });

  it('a step-up names a real action: widen needs a connection, policy needs a known setting', async () => {
    installFakeAg9();
    const { env } = await narrowed('a4');
    expect((await app(env, 'a4', 'POST', '/me/stepup', { kind: 'widen', family: 'nope' })).status).toBe(404);
    expect((await app(env, 'a4', 'POST', '/me/stepup', { kind: 'widen' })).status).toBe(400);
    expect((await app(env, 'a4', 'POST', '/me/stepup', { kind: 'policy', subject: 'gates.everything=off' })).status).toBe(400);
    expect((await app(env, 'a4', 'POST', '/me/stepup', { kind: 'nonsense' })).status).toBe(400);
  });
});

describe('the gates', () => {
  it('start closed, tighten for free, and loosen only with a signed decision', async () => {
    installFakeAg9();
    const env = makeEnv();
    const phone = await makeAgentKey();
    await registerDevice(env, 'g1', phone);
    expect((await app(env, 'g1', 'GET', '/me/connect')).body.gates).toEqual({ connect: true, delete: true });
    const loosen = await app(env, 'g1', 'POST', '/me/gates', { connect: false });
    expect(loosen.status).toBe(428);
    expect(loosen.body).toMatchObject({ error: 'approval_required', kind: 'policy', subject: 'gates.connect=off' });
    const { id, start } = await approve(env, 'g1', phone, 'policy', { subject: 'gates.connect=off' });
    expect(start.body.description).toBe('Stop asking you before a new assistant connects');
    const off = await app(env, 'g1', 'POST', '/me/gates', { connect: false, stepUpId: id });
    expect(off.status).toBe(200);
    expect(off.body.gates).toEqual({ connect: false, delete: true });
    // The same approval does not also loosen deletions.
    expect((await app(env, 'g1', 'POST', '/me/gates', { delete: false, stepUpId: id })).status).toBe(428);
    // Back on costs nothing.
    expect((await app(env, 'g1', 'POST', '/me/gates', { connect: true })).body.gates).toEqual({ connect: true, delete: true });
    const log = (await app(env, 'g1', 'GET', '/me/connect')).body.activity.filter((a: any) => a.tool === 'policy').map((a: any) => a.detail);
    expect(log).toEqual(['approve new assistants: on', 'approve new assistants: off']);
  });

  it('a bare sign-in can look, pause and ask — but never approve, loosen, deny or reset', async () => {
    installFakeAg9();
    const env = makeEnv();
    const phone = await makeAgentKey();
    await registerDevice(env, 't1', phone);
    await connectAssistant(env, 't1');
    const family = (await app(env, 't1', 'GET', '/me/connect')).body.connections[0].family as string;
    await app(env, 't1', 'PATCH', `/me/connections/${family}`, { allowed: 'read' });
    // Looking and tightening work with the token alone.
    expect((await app(env, 't1', 'GET', '/me/connect')).status).toBe(200);
    expect((await app(env, 't1', 'PATCH', `/me/connections/${family}`, { paused: true })).status).toBe(200);
    // Asking works; it just sits there.
    const asked = await app(env, 't1', 'POST', '/me/stepup', { kind: 'widen', family });
    expect(asked.status).toBe(200);
    // Everything that would change what an assistant may do, or who may approve, is refused.
    expect((await app(env, 't1', 'PATCH', `/me/connections/${family}`, { allowed: 'suggest', stepUpId: asked.body.id })).status).toBe(428);
    expect((await app(env, 't1', 'POST', '/me/gates', { delete: false })).status).toBe(428);
    expect((await app(env, 't1', 'DELETE', `/me/devices/${phone.deviceId}`, {})).status).toBe(428);
    expect((await app(env, 't1', 'POST', '/me/devices/reset', {})).status).toBe(403);
    const intruder = await makeAgentKey();
    const planted = await registerDevice(env, 't1', intruder, 'Intruder');
    expect(planted.body.device.status).toBe('pending');
    expect((await app(env, 't1', 'POST', `/me/devices/${intruder.deviceId}/deny`, {})).status).toBe(400);
  });
});
