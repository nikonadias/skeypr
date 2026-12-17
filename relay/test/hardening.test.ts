import { afterEach, describe, expect, it, vi } from 'vitest';

import worker, { type Env } from '../src/index';
import { activeDevices, ensureDevices } from '../src/connect/approvals';
import { emptyState as emptyConnect, type ConnectState } from '../src/connect/types';
import { vendorFor } from '../src/connect/vendors';
import { connect } from '../src/connectClient';
import { meter } from '../src/meterClient';
import { emptyState, purgedState, reserve, DEFAULT_CAPS } from '../src/metering';
import { overLimit } from '../src/oauth/store';
import { reserveMicroUsd, RESERVE_MICROUSD } from '../src/pricing';
import { AGENT_MAX_OUTPUT, AGENT_MODEL } from '../src/agent';
import { ag9, app, approve, bindStart, callTool, connectAssistant, CLAUDE, installFakeAg9, ISSUER, makeAgentKey, makeEnv, registerDevice, usePhone, type Phone } from './controlHelpers';
import { idToken, MemoryConnectNamespace, MemoryKV, MemoryMeterNamespace } from './helpers';

/**
 * The findings from the relay audit, each pinned where it was proven:
 *   - a palm key is a phone like any other, never a shortcut to an active one;
 *   - a removed phone stays removed;
 *   - a disconnected assistant has no way back, and no row means no tools;
 *   - DELETE /me is not a reset button for phones or for the meter;
 *   - the pre-charge is as big as the call;
 *   - a vendor name comes from an exact host.
 */

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const NOW = 1_790_000_000_000;

async function startPalm(env: Env, uid: string, key: Phone) {
  return bindStart(env, uid, key);
}

async function withPush(env: Env, uid: string, phone: Phone) {
  const ts = Date.now();
  const signature = await phone.sign(`skeypr-device:v1:push:${uid}:${phone.deviceId}:${ts}`);
  const res = await app(env, uid, 'POST', '/me/push', { token: 'ExponentPushToken[abcdefghijklmnop]', proof: { deviceId: phone.deviceId, ts, signature } });
  expect(res.status).toBe(200);
}

const fresh = (uid: string) => idToken(uid, { claims: { auth_time: Math.floor(Date.now() / 1000) - 30 } });
const stale = (uid: string) => idToken(uid, { claims: { auth_time: Math.floor(Date.now() / 1000) - 3600 } });
const deleteMe = (env: Env, token: string, body: unknown = {}) =>
  worker.fetch(new Request(`${ISSUER}/me`, { method: 'DELETE', headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), env);

function refresh(env: Env, clientId: string, refreshToken: string) {
  return worker.fetch(
    new Request(`${ISSUER}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId }).toString(),
    }),
    env,
  );
}

describe('a palm binding is not a phone', () => {
  it('a pending identity on an account with a phone never becomes an approver, and the phone is told', async () => {
    installFakeAg9();
    const env = makeEnv();
    const owner = await makeAgentKey();
    await registerDevice(env, 'p1', owner);
    await withPush(env, 'p1', owner);
    const attacker = await makeAgentKey();
    expect((await startPalm(env, 'p1', attacker)).status).toBe(200);

    const devices = (await app(env, 'p1', 'GET', '/me/connect')).body.devices;
    expect(devices.find((d: any) => d.deviceId === attacker.deviceId).status).toBe('pending');
    expect(ag9.pushes.some((p) => p.data.type === 'device_request')).toBe(true);

    const tried = await approve(env, 'p1', attacker, 'policy', { subject: 'gates.connect=off' });
    expect(tried.signed.status).toBe(403);
    expect(tried.signed.body.error).toBe('device_not_active');
    expect((await app(env, 'p1', 'POST', '/me/gates', { connect: false, stepUpId: tried.id })).status).toBe(428);
  });

  it('the migration is one shot and only for a verified identity from before phones', () => {
    const verified = { deviceId: 'legacy', publicKey: 'k', status: 'verified', createdAt: 1, palmFor: {} } as unknown as NonNullable<ConnectState['identity']>;
    const legacy: ConnectState = { ...emptyConnect(), identity: verified };
    ensureDevices(legacy, NOW);
    expect(activeDevices(legacy, NOW).map((d) => d.deviceId)).toEqual(['legacy']);

    // Gone is gone: the migration does not run a second time.
    delete legacy.devices!.legacy;
    delete legacy.firstDeviceRegisteredAt;
    ensureDevices(legacy, NOW);
    expect(activeDevices(legacy, NOW)).toEqual([]);

    const pending: ConnectState = { ...emptyConnect(), identity: { ...verified, status: 'pending' } };
    ensureDevices(pending, NOW);
    expect(activeDevices(pending, NOW)).toEqual([]);

    const afterPhones: ConnectState = { ...emptyConnect(), identity: verified, firstDeviceRegisteredAt: 5 };
    ensureDevices(afterPhones, NOW);
    expect(activeDevices(afterPhones, NOW)).toEqual([]);
  });

  it('removing the palm key sticks, and takes an unfinished binding with it', async () => {
    installFakeAg9();
    const env = makeEnv();
    const key = await makeAgentKey();
    await startPalm(env, 'p2', key);
    usePhone(env, 'p2', key);
    expect((await app(env, 'p2', 'GET', '/me/connect')).body.devices.map((d: any) => d.status)).toEqual(['active']);
    const removal = await approve(env, 'p2', key, 'device', { subject: `remove:${key.deviceId}` });
    expect((await app(env, 'p2', 'DELETE', `/me/devices/${key.deviceId}`, { stepUpId: removal.id })).body.remaining).toBe(0);

    expect((await app(env, 'p2', 'GET', '/me/connect')).body.devices).toEqual([]);
    expect((await app(env, 'p2', 'GET', '/me/identity')).body.identity).toBeNull();
    expect((await app(env, 'p2', 'POST', '/me/stepup', { kind: 'policy', subject: 'gates.connect=off' })).body.error).toBe('no_device');
  });

  it('a reset leaves the palm key with no standing, and the replacement phone is first in line', async () => {
    installFakeAg9();
    const env = makeEnv();
    const key = await makeAgentKey();
    await startPalm(env, 'p3', key);
    ag9.known.set(key.deviceId, { registered: true, verified: true, humanId: 'human-eli' });
    expect((await app(env, 'p3', 'GET', '/me/identity')).body.identity.status).toBe('verified');

    expect((await app(env, 'p3', 'POST', '/me/devices/reset', {}, await fresh('p3'))).status).toBe(200);
    expect((await app(env, 'p3', 'GET', '/me/connect')).body.devices).toEqual([]);
    // The palm itself survives a reset: it needs the hand, not the key.
    expect((await app(env, 'p3', 'GET', '/me/identity')).body.identity.status).toBe('verified');
    const replacement = await makeAgentKey();
    expect((await registerDevice(env, 'p3', replacement)).body.device.status).toBe('active');
  });

  it('scheduling a palm removal tells every phone', async () => {
    installFakeAg9();
    const env = makeEnv();
    const key = await makeAgentKey();
    await startPalm(env, 'p4', key);
    ag9.known.set(key.deviceId, { registered: true, verified: true, humanId: 'human-eli' });
    await app(env, 'p4', 'GET', '/me/identity');
    await withPush(env, 'p4', key);
    expect((await app(env, 'p4', 'DELETE', '/me/identity', { schedule: true })).status).toBe(202);
    expect(ag9.pushes.some((p) => p.data.type === 'palm_removal')).toBe(true);
  });
});

describe('disconnect stays disconnected', () => {
  it('/tool refuses a family with no connection row', async () => {
    installFakeAg9();
    const env = makeEnv();
    const reply = await connect.tool(env.CONNECT as never, 'd1', 'get_week', {}, { family: 'ghost', clientName: 'Ghost' });
    expect(reply.body).toMatchObject({ ok: false });
    expect(String((reply.body as { error?: string }).error)).toContain('no longer connected');
  });

  it('a family KV still calls live is dead once its row is gone: no MCP call, no refresh', async () => {
    installFakeAg9();
    const env = makeEnv();
    const { token, refreshToken, clientId } = await connectAssistant(env, 'd2');
    const family = (await app(env, 'd2', 'GET', '/me/connect')).body.connections[0].family as string;
    // The row is removed, and KV has not caught up.
    await connect.removeConnection(env.CONNECT as never, 'd2', family);

    expect((await callTool(env, token, 'get_week')).status).toBe(401);
    const res = await refresh(env, clientId, refreshToken);
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_grant');
    const stored = JSON.parse((await env.PAIRINGS.get(`oauth:family:${family}`))!) as { revokedAt?: number };
    expect(stored.revokedAt).toBeGreaterThan(0);
  });

  it('a live connection still refreshes', async () => {
    installFakeAg9();
    const env = makeEnv();
    const { refreshToken, clientId } = await connectAssistant(env, 'd3');
    expect((await refresh(env, clientId, refreshToken)).status).toBe(200);
  });
});

describe('DELETE /me', () => {
  it('takes a sign-in from the last five minutes, like a phone reset', async () => {
    installFakeAg9();
    const env = makeEnv();
    const res = await deleteMe(env, await stale('m1'));
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe('fresh_sign_in_required');
    expect((await deleteMe(env, await idToken('m1'))).status).toBe(403);
    expect((await deleteMe(env, await fresh('m1'))).status).toBe(204);
  });

  it('does not make the next phone the trusted first phone', async () => {
    installFakeAg9();
    const env = makeEnv();
    await registerDevice(env, 'm2', await makeAgentKey());
    expect((await deleteMe(env, await fresh('m2'))).status).toBe(204);
    const next = await makeAgentKey();
    expect((await registerDevice(env, 'm2', next)).body.device.status).toBe('pending');
  });

  it('keeps nothing else, and lets the mark go on its own', async () => {
    installFakeAg9();
    const env = makeEnv();
    const ns = env.CONNECT as unknown as MemoryConnectNamespace;
    await registerDevice(env, 'm3', await makeAgentKey());
    await deleteMe(env, await fresh('m3'));
    const state = (await app(env, 'm3', 'GET', '/me/connect')).body;
    expect(state.devices).toEqual([]);
    expect(state.activity).toEqual([]);

    const later = Date.now() + 31 * 24 * 60 * 60 * 1000;
    vi.useFakeTimers();
    vi.setSystemTime(later);
    expect(await ns.fireAlarm('c:m3')).toBe(true);
    vi.useRealTimers();
    expect((await registerDevice(env, 'm3', await makeAgentKey())).body.device.status).toBe('active');
  });

  it('an account that never had a phone leaves no mark', async () => {
    installFakeAg9();
    const env = makeEnv();
    await deleteMe(env, await fresh('m4'));
    expect(await (env.CONNECT as unknown as MemoryConnectNamespace).fireAlarm('c:m4')).toBe(false);
  });

  it('forgets the connect index, so the crons stop visiting', async () => {
    installFakeAg9();
    const env = makeEnv();
    await connectAssistant(env, 'm5');
    expect(await env.PAIRINGS.get('connect:idx:m5')).toBe('1');
    await deleteMe(env, await fresh('m5'));
    expect(await env.PAIRINGS.get('connect:idx:m5')).toBeNull();
  });

  it('with ACCOUNT_DELETE_STEPUP on, an active phone must sign; a lost phone resets first', async () => {
    installFakeAg9();
    const env = { ...makeEnv(), ACCOUNT_DELETE_STEPUP: 'true' };
    const phone = await makeAgentKey();
    await registerDevice(env, 'm6', phone);
    expect((await deleteMe(env, await fresh('m6'))).status).toBe(428);

    const got = await approve(env, 'm6', phone, 'policy', { subject: 'account=delete' });
    expect(got.start.body.description).toBe('Delete your Skeypr account');
    expect((await deleteMe(env, await fresh('m6'), { stepUpId: got.id })).status).toBe(204);

    await registerDevice(env, 'm7', await makeAgentKey());
    expect((await deleteMe(env, await fresh('m7'))).status).toBe(428);
    expect((await app(env, 'm7', 'POST', '/me/devices/reset', {}, await fresh('m7'))).status).toBe(200);
    expect((await deleteMe(env, await fresh('m7'))).status).toBe(204);
  });
});

describe('the meter through a delete', () => {
  const caps = { ...DEFAULT_CAPS, plusDailyMicroUsd: 1_000 };

  it('keeps the day and the minute, and nothing else', () => {
    const spent = { ...emptyState(NOW), tier: 'plus' as const, tierUntil: NOW + 1, dayCount: 3, dayMicroUsd: 900, totalMicroUsd: 5_000, minute: [NOW - 1] };
    const kept = purgedState(spent, NOW)!;
    expect(kept).toMatchObject({ tier: 'free', tierUntil: null, dayCount: 3, dayMicroUsd: 900, totalMicroUsd: 0, purgedAt: NOW });
    expect(reserve(kept, caps, NOW, 200).ok).toBe(false);
    expect(purgedState(emptyState(NOW), NOW)).toBeNull();
    expect(purgedState(null, NOW)).toBeNull();
  });

  it('spend survives DELETE /me and is gone after midnight', async () => {
    installFakeAg9();
    const env = { ...makeEnv(), METER: new MemoryMeterNamespace({ RATE_PER_MINUTE: '1' }) as unknown as DurableObjectNamespace };
    const ns = env.METER as never;
    const name = 'u:s1';
    const held = await meter.reserve(ns, name, 100);
    expect(held.ok).toBe(true);
    if (held.ok) await meter.settle(ns, name, held.reservationId, 100);
    expect((await deleteMe(env, await fresh('s1'))).status).toBe(204);

    // The rate window and the day are both still there.
    expect((await meter.reserve(ns, name, 100)).ok).toBe(false);
    const after = await meter.status(ns, name);
    expect(after.allowance.used).toBe(1);
    expect(after.allowance.microUsd).toBe(100);

    const entry = (env.METER as unknown as { objects: Map<string, { obj: { alarm(): Promise<void> } }> }).objects.get(name)!;
    await entry.obj.alarm(); // still today: nothing moves
    expect((await meter.status(ns, name)).allowance.used).toBe(1);
    const tomorrow = Date.now() + 25 * 60 * 60 * 1000;
    vi.useFakeTimers();
    vi.setSystemTime(tomorrow);
    await entry.obj.alarm();
    expect((await meter.status(ns, name)).allowance.used).toBe(0);
  });
});

describe('the agent pre-charge', () => {
  it('is the prompt plus every output token, and never below the floor', () => {
    expect(reserveMicroUsd(AGENT_MODEL, 8, 1)).toBe(RESERVE_MICROUSD);
    // 200,000 chars is 50,000 tokens at $3, plus 16,000 at $15.
    expect(reserveMicroUsd(AGENT_MODEL, 200_000, AGENT_MAX_OUTPUT)).toBe(150_000 + 240_000);
  });

  it('a call that could overshoot the cap is refused before the model is called', async () => {
    const env = { ...makeEnv(), ANTHROPIC_API_KEY: 'k', METER: new MemoryMeterNamespace({ PLUS_DAILY_MICROUSD: '100000' }) as unknown as DurableObjectNamespace };
    const token = await idToken('r1');
    const stub = vi.fn(async () => new Response('{}', { status: 500 }));
    vi.stubGlobal('fetch', stub);
    const res = await worker.fetch(
      new Request(`${ISSUER}/ai/agent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'x'.repeat(190_000) }], maxOutputTokens: 2048 }),
      }),
      env,
    );
    expect(res.status).toBe(429);
    expect(((await res.json()) as { reason: string }).reason).toBe('spend_cap');
    expect(stub).not.toHaveBeenCalled();
  });
});

describe('vendors are exact hosts', () => {
  it('does not hand a real name to a host a stranger can publish on', () => {
    for (const uri of ['https://script.google.com/macros/s/abc/exec', 'https://sites.google.com/view/x', 'https://evil.claude.ai/cb', 'https://x.openai.com/cb', 'https://gemini.google.com.evil.test/cb']) {
      expect(vendorFor(uri).known, uri).toBe(false);
    }
  });

  it('still names the real ones', () => {
    expect(vendorFor(CLAUDE)).toMatchObject({ name: 'Claude', known: true });
    expect(vendorFor('https://gemini.google.com/cb')).toMatchObject({ name: 'Gemini', known: true });
    expect(vendorFor('https://chatgpt.com/connector_platform_oauth_redirect')).toMatchObject({ known: false });
    expect(vendorFor('http://localhost:3000/cb')).toMatchObject({ local: true, known: false });
  });
});

describe('the sign-in limiter', () => {
  it('a failed KV write never reaches the caller', async () => {
    const kv = new MemoryKV();
    kv.put = async () => {
      throw new Error('429 too many writes');
    };
    await expect(overLimit(kv as never, '1.2.3.4', NOW, 60)).resolves.toBe(false);
  });
});
