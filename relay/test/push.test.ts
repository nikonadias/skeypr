import { afterEach, describe, expect, it, vi } from 'vitest';

import { EXPO_PUSH_URL } from '../src/push';
import { MemoryConnectNamespace } from './helpers';
import { app, beginConnect, callTool, connectAssistant, installFakeAg9, makeAgentKey, makeEnv, phoneFor, registerDevice, SNAPSHOT, type Phone } from './controlHelpers';

/**
 * Push: the phones are told, never trusted. What is pinned: a token is
 * registered only with a device proof; a connection request pushes once;
 * suggestions are one push when quiet and one batch per two minutes
 * otherwise; an assistant refused while paused is reported at most daily;
 * a dead token is forgotten; no token means no call to Expo at all; and
 * client_name never appears in a push.
 */

interface Sent {
  to: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
}
let sent: Sent[] = [];
let dead = new Set<string>();
const realFetch = globalThis.fetch;

function installFakeExpo() {
  sent = [];
  dead = new Set();
  const previous = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url !== EXPO_PUSH_URL) return (previous === globalThis.fetch ? realFetch : previous)(input as string, init);
    const messages = JSON.parse(String(init?.body)) as Sent[];
    sent.push(...messages);
    return new Response(JSON.stringify({ data: messages.map((m) => (dead.has(m.to) ? { status: 'error', details: { error: 'DeviceNotRegistered' } } : { status: 'ok', id: 'x' })) }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
}
afterEach(() => vi.unstubAllGlobals());

async function registerPush(env: ReturnType<typeof makeEnv>, uid: string, phone: Phone, token: string) {
  const ts = Date.now();
  return app(env, uid, 'POST', '/me/push', { token, proof: { deviceId: phone.deviceId, ts, signature: await phone.sign(`skeypr-device:v1:push:${uid}:${phone.deviceId}:${ts}`) } });
}

const TOKEN_A = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';
const TOKEN_B = 'ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]';

describe('a phone’s push token', () => {
  it('is stored only with a device proof from that phone, and removed the same way', async () => {
    installFakeAg9();
    installFakeExpo();
    const env = makeEnv();
    const phone = await phoneFor(env, 'p1');
    expect((await app(env, 'p1', 'POST', '/me/push', { token: TOKEN_A })).status).toBe(400);
    expect((await app(env, 'p1', 'POST', '/me/push', { token: 'not-a-token', proof: {} })).status).toBe(400);
    const other = await makeAgentKey();
    const ts = Date.now();
    const forged = await app(env, 'p1', 'POST', '/me/push', { token: TOKEN_A, proof: { deviceId: phone.deviceId, ts, signature: await other.sign(`skeypr-device:v1:push:p1:${phone.deviceId}:${ts}`) } });
    expect(forged.status).toBe(400);
    expect((await registerPush(env, 'p1', phone, TOKEN_A)).status).toBe(200);
    expect((await app(env, 'p1', 'GET', '/me/connect')).body.devices[0].hasPush).toBe(true);
    const ts2 = Date.now();
    expect((await app(env, 'p1', 'DELETE', '/me/push', { proof: { deviceId: phone.deviceId, ts: ts2, signature: await phone.sign(`skeypr-device:v1:push-remove:p1:${phone.deviceId}:${ts2}`) } })).status).toBe(200);
    expect((await app(env, 'p1', 'GET', '/me/connect')).body.devices[0].hasPush).toBe(false);
  });
});

describe('what the phones are told', () => {
  it('a connection request pushes once, naming the vendor and never the client’s own name', async () => {
    installFakeAg9();
    installFakeExpo();
    const env = makeEnv();
    const phone = await phoneFor(env, 'q1');
    await registerPush(env, 'q1', phone, TOKEN_A);
    const begun = await beginConnect(env, 'q1', 'Totally<Evil> Name');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: TOKEN_A, title: 'Claude wants to connect', data: { type: 'connect_request', id: begun.complete.pending } });
    expect(JSON.stringify(sent[0])).not.toContain('Evil');
    expect(sent[0]!.body).toContain('Approve or deny in Skeypr');
  });

  it('with no token registered, Expo is never called', async () => {
    installFakeAg9();
    installFakeExpo();
    const env = makeEnv();
    await phoneFor(env, 'q2');
    await beginConnect(env, 'q2');
    expect(sent).toEqual([]);
  });

  it('suggestions: one push when it has been quiet, then one batch per two minutes', async () => {
    installFakeAg9();
    installFakeExpo();
    const env = makeEnv();
    const phone = await phoneFor(env, 'q3');
    await registerPush(env, 'q3', phone, TOKEN_A);
    const { token } = await connectAssistant(env, 'q3');
    await app(env, 'q3', 'PUT', '/me/snapshot', { snapshot: SNAPSHOT });
    sent = [];
    await callTool(env, token, 'propose_event', { title: 'One', date: '2026-09-24', time: '12:00' });
    expect(sent.map((m) => m.title)).toEqual(['Claude suggests a change']);
    await callTool(env, token, 'propose_event', { title: 'Two', date: '2026-09-24', time: '13:00' });
    await callTool(env, token, 'propose_event', { title: 'Three', date: '2026-09-24', time: '14:00' });
    await callTool(env, token, 'propose_move', { handle: 'e1', date: '2026-09-24', time: '10:30' });
    expect(sent).toHaveLength(1); // folded into the batch
    const ns = env.CONNECT as unknown as MemoryConnectNamespace;
    expect(await ns.fireAlarm('c:q3')).toBe(true);
    expect(sent.map((m) => m.title)).toEqual(['Claude suggests a change', 'Claude suggests 3 changes']);
    expect(sent[1]!.data).toMatchObject({ type: 'proposals' });
    expect(await ns.fireAlarm('c:q3')).toBe(false);
  });

  it('an assistant refused while paused is reported at most once a day', async () => {
    installFakeAg9();
    installFakeExpo();
    const env = makeEnv();
    const phone = await phoneFor(env, 'q4');
    await registerPush(env, 'q4', phone, TOKEN_A);
    const { token } = await connectAssistant(env, 'q4');
    const family = (await app(env, 'q4', 'GET', '/me/connect')).body.connections[0].family as string;
    await app(env, 'q4', 'PATCH', `/me/connections/${family}`, { paused: true });
    sent = [];
    await callTool(env, token, 'get_week');
    await callTool(env, token, 'get_week');
    await callTool(env, token, 'get_week');
    expect(sent.map((m) => m.title)).toEqual(['Claude tried while paused']);
  });

  it('a token Expo no longer knows is forgotten; a waiting phone is announced to the active ones', async () => {
    installFakeAg9();
    installFakeExpo();
    const env = makeEnv();
    const phone = await phoneFor(env, 'q5');
    await registerPush(env, 'q5', phone, TOKEN_A);
    const second = await makeAgentKey();
    await registerDevice(env, 'q5', second, 'Second');
    expect(sent.map((m) => m.title)).toEqual(['A new iPhone wants to approve for your account']);
    dead.add(TOKEN_A);
    await beginConnect(env, 'q5');
    expect((await app(env, 'q5', 'GET', '/me/connect')).body.devices.find((d: any) => d.deviceId === phone.deviceId).hasPush).toBe(false);
    sent = [];
    await beginConnect(env, 'q5');
    expect(sent).toEqual([]);
  });

  it('a reset tells every phone before they are forgotten', async () => {
    installFakeAg9();
    installFakeExpo();
    const env = makeEnv();
    const phone = await phoneFor(env, 'q6');
    await registerPush(env, 'q6', phone, TOKEN_B);
    const { idToken } = await import('./helpers');
    const fresh = await idToken('q6', { claims: { auth_time: Math.floor(Date.now() / 1000) - 10 } });
    sent = [];
    expect((await app(env, 'q6', 'POST', '/me/devices/reset', {}, fresh)).status).toBe(200);
    expect(sent.map((m) => [m.to, m.title])).toEqual([[TOKEN_B, 'All iPhones were removed from your account']]);
  });
});
