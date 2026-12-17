import { afterEach, describe, expect, it, vi } from 'vitest';

import worker, { runWeekly } from '../src/index';
import { CALLS_PER_DAY, CONNECTION_TTL_MS, PLUS_GRACE_MS } from '../src/connect/types';
import { enforce, inQuietHours, plusState } from '../src/connect/policy';
import { MemoryConnectNamespace, MemoryMeterNamespace } from './helpers';
import { app, approve, beginConnect, callTool, connectAssistant, installFakeAg9, ISSUER, makeEnv, phoneFor, setPlus, SNAPSHOT } from './controlHelpers';

/**
 * The person's standing controls, and Plus. Pinned: Plus is the relay's
 * gate (no code without it; grace reads only; lapsed answers nothing but
 * keeps the connections); every control refuses in words in one fixed
 * order and is logged with its code; a refused call never spends the
 * budget; pause-all and disconnect-all do what they say; the weekly
 * summary counts what happened; the export carries no token.
 */

afterEach(() => vi.useRealTimers());

async function connected(uid: string, standing: 'plus' | 'grace' | 'lapsed' = 'plus') {
  const env = makeEnv();
  const phone = await phoneFor(env, uid);
  const { token } = await connectAssistant(env, uid);
  await app(env, uid, 'PUT', '/me/snapshot', { snapshot: SNAPSHOT });
  const family = (await app(env, uid, 'GET', '/me/connect')).body.connections[0].family as string;
  if (standing !== 'plus') await setPlus(env, uid, standing);
  return { env, phone, token, family };
}

describe('Skeypr Plus is the gate', () => {
  it('an account without Plus gets the needs-Plus words on the consent page and no code', async () => {
    installFakeAg9();
    const env = makeEnv();
    await phoneFor(env, 'pl1');
    await setPlus(env, 'pl1', 'free');
    const begun = await beginConnect(env, 'pl1');
    expect(begun.status).toBe(409);
    expect(begun.complete.error).toBe('plus_required');
    expect(begun.complete.error_description).toContain('part of Skeypr Plus');
    expect((await app(env, 'pl1', 'GET', '/me/connect')).body.requests).toEqual([]);
    expect((await app(env, 'pl1', 'GET', '/me/connect')).body.plus.state).toBe('none');
  });

  it('in grace an assistant can read but not suggest, and no new one may connect', async () => {
    installFakeAg9();
    const { env, token } = await connected('pl2', 'grace');
    expect((await app(env, 'pl2', 'GET', '/me/connect')).body.plus.state).toBe('grace');
    expect((await callTool(env, token, 'get_week')).isError).toBe(false);
    const refused = await callTool(env, token, 'propose_event', { title: 'x', date: '2026-09-24', time: '12:00' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('subscription has ended');
    expect(refused.text).toContain('can read for');
    expect((await beginConnect(env, 'pl2')).complete.error).toBe('plus_required');
  });

  it('lapsed answers nothing, in words, and keeps the connection for when Plus comes back', async () => {
    installFakeAg9();
    const { env, token } = await connected('pl3', 'lapsed');
    const read = await callTool(env, token, 'get_week');
    expect(read.isError).toBe(true);
    expect(read.text).toContain('connections are kept');
    expect((await app(env, 'pl3', 'GET', '/me/connect')).body.connections).toHaveLength(1);
    await setPlus(env, 'pl3', 'plus');
    expect((await callTool(env, token, 'get_week')).isError).toBe(false);
  });

  it('the copy is refreshed from the meter when it is stale and not active', async () => {
    installFakeAg9();
    const { env, token } = await connected('pl4', 'lapsed');
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
    // The meter says Plus again, but nobody told the connector: it asks on its own.
    const ns = env.CONNECT as unknown as MemoryConnectNamespace;
    ns.doEnv.METER = env.METER as unknown as MemoryMeterNamespace;
    await worker.fetch(
      new Request(`${ISSUER}/admin/tier`, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${env.PAIR_SECRET}` }, body: JSON.stringify({ uid: 'pl4', tier: 'plus' }) }),
      { ...env, CONNECT: new MemoryConnectNamespace() as unknown as DurableObjectNamespace }, // the tier write goes only to the meter
    );
    expect((await callTool(env, token, 'get_week')).isError).toBe(false);
  });

  it('plusState: active, grace for seven days, then lapsed; none when never Plus', () => {
    const now = 1_000_000_000_000;
    expect(plusState(undefined, now)).toBe('none');
    expect(plusState({ tier: 'free', tierUntil: null, syncedAt: now }, now)).toBe('none');
    expect(plusState({ tier: 'plus', tierUntil: null, syncedAt: now }, now)).toBe('active');
    expect(plusState({ tier: 'plus', tierUntil: now + 1, syncedAt: now }, now)).toBe('active');
    expect(plusState({ tier: 'plus', tierUntil: now - 1, syncedAt: now }, now)).toBe('grace');
    expect(plusState({ tier: 'free', tierUntil: now - 1, syncedAt: now }, now)).toBe('grace');
    expect(plusState({ tier: 'free', tierUntil: now - PLUS_GRACE_MS - 1, syncedAt: now }, now)).toBe('lapsed');
  });
});

describe('the person’s standing controls', () => {
  it('a connection expires after ninety days, says so with the date, and one tap renews it', async () => {
    installFakeAg9();
    const { env, family } = await connected('c1');
    const before = (await app(env, 'c1', 'GET', '/me/connect')).body.connections[0];
    expect(before.expiresAt - before.createdAt).toBe(CONNECTION_TTL_MS);
    // The agent's own tokens die with the connection, so the words are checked at the gate itself.
    const late = enforce({ connection: before, allPaused: false, plus: { tier: 'plus', tierUntil: null, syncedAt: 1 }, nowMs: before.expiresAt + 1000, tool: 'get_week' });
    expect(late).toMatchObject({ ok: false, code: 'expired' });
    expect((late as { words: string }).words).toContain(`expired on ${new Date(before.expiresAt).toISOString().slice(0, 10)}`);
    expect((late as { words: string }).words).toContain('renew it in Skeypr');
    vi.useFakeTimers();
    vi.setSystemTime(before.expiresAt - 60 * 60 * 1000);
    const renewed = await app(env, 'c1', 'PATCH', `/me/connections/${family}`, { renew: true });
    expect(renewed.status).toBe(200);
    expect(renewed.body.connection.expiresAt).toBe(Date.now() + CONNECTION_TTL_MS);
    expect(enforce({ connection: renewed.body.connection, allPaused: false, plus: { tier: 'plus', tierUntil: null, syncedAt: 1 }, nowMs: before.expiresAt + 1000, tool: 'get_week' })).toEqual({ ok: true });
    expect((await app(env, 'c1', 'GET', '/me/connect')).body.activity.find((a: any) => a.detail === 'renewed for 90 days')).toBeTruthy();
  });

  it('a daily budget of 100 refuses the 101st call, and refused calls do not count', async () => {
    installFakeAg9();
    const { env, token, family } = await connected('c2');
    expect((await app(env, 'c2', 'PATCH', `/me/connections/${family}`, { dailyBudget: 250 })).status).toBe(400);
    const set = await app(env, 'c2', 'PATCH', `/me/connections/${family}`, { dailyBudget: 100 });
    expect(set.body.connection.dailyBudget).toBe(100);
    // Paused calls are refused by the person's control and never spend the budget.
    await app(env, 'c2', 'PATCH', `/me/connections/${family}`, { paused: true });
    for (let i = 0; i < 5; i++) await callTool(env, token, 'get_week');
    await app(env, 'c2', 'PATCH', `/me/connections/${family}`, { paused: false });
    // The per-minute cap is 60: spread the calls over fake minutes.
    vi.useFakeTimers();
    let t = Date.now();
    let okCount = 0;
    let last = { isError: false, text: '' };
    for (let i = 0; i < 101; i++) {
      if (i % 50 === 0) {
        t += 61_000;
        vi.setSystemTime(t);
      }
      last = await callTool(env, token, 'get_week');
      if (!last.isError) okCount += 1;
    }
    expect(okCount).toBe(100);
    expect(last.isError).toBe(true);
    expect(last.text).toContain('allowance of 100 calls');
    expect((await app(env, 'c2', 'PATCH', `/me/connections/${family}`, { dailyBudget: CALLS_PER_DAY })).body.connection.dailyBudget).toBe(CALLS_PER_DAY);
  });

  it('quiet hours refuse inside a window that wraps midnight, in the person’s zone, and nothing outside it', async () => {
    installFakeAg9();
    const { env, token, family } = await connected('c3');
    expect((await app(env, 'c3', 'PATCH', `/me/connections/${family}`, { quietHours: { from: '22:00', to: '07:00', tz: 'Nowhere/Land' } })).status).toBe(400);
    expect((await app(env, 'c3', 'PATCH', `/me/connections/${family}`, { quietHours: { from: '22:00', to: '7:00', tz: 'America/New_York' } })).status).toBe(400);
    const set = await app(env, 'c3', 'PATCH', `/me/connections/${family}`, { quietHours: { from: '22:00', to: '07:00', tz: 'America/New_York' } });
    expect(set.status).toBe(200);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-25T03:30:00Z')); // 23:30 in New York (EDT)
    const refused = await callTool(env, token, 'get_week');
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('quiet hours for this assistant (22:00–07:00 America/New_York)');
    vi.setSystemTime(new Date('2026-09-25T13:30:00Z')); // 09:30 in New York
    expect((await callTool(env, token, 'get_week')).isError).toBe(false);
    expect((await app(env, 'c3', 'PATCH', `/me/connections/${family}`, { quietHours: null })).body.connection.quietHours).toBeUndefined();
    expect(inQuietHours({ from: '09:00', to: '17:00', tz: 'UTC' }, Date.parse('2026-09-25T12:00:00Z'))).toBe(true);
    expect(inQuietHours({ from: '09:00', to: '17:00', tz: 'UTC' }, Date.parse('2026-09-25T18:00:00Z'))).toBe(false);
  });

  it('verified-only refuses suggestions from an unknown vendor without a KYA badge, never reads', async () => {
    installFakeAg9();
    const env = makeEnv();
    await phoneFor(env, 'c4');
    const { token } = await connectAssistant(env, 'c4', 'Mystery', undefined, 'https://mystery.example/cb');
    await app(env, 'c4', 'PUT', '/me/snapshot', { snapshot: SNAPSHOT });
    const family = (await app(env, 'c4', 'GET', '/me/connect')).body.connections[0].family as string;
    expect((await callTool(env, token, 'propose_event', { title: 'ok', date: '2026-09-24', time: '12:00' })).isError).toBe(false);
    await app(env, 'c4', 'PATCH', `/me/connections/${family}`, { verifiedOnly: true });
    const refused = await callTool(env, token, 'propose_event', { title: 'x', date: '2026-09-24', time: '13:00' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('verified assistants');
    expect((await callTool(env, token, 'get_week')).isError).toBe(false);
    // A known vendor is verified by its host alone.
    const { token: claude } = await connectAssistant(env, 'c4', 'Claude');
    const claudeFamily = (await app(env, 'c4', 'GET', '/me/connect')).body.connections.find((c: any) => c.vendor.name === 'Claude').family;
    await app(env, 'c4', 'PATCH', `/me/connections/${claudeFamily}`, { verifiedOnly: true });
    expect((await callTool(env, claude, 'propose_event', { title: 'y', date: '2026-09-24', time: '14:00' })).isError).toBe(false);
  });

  it('refusals come in one order and are logged with their code', async () => {
    installFakeAg9();
    const { env, token, family } = await connected('c5');
    await app(env, 'c5', 'PATCH', `/me/connections/${family}`, { paused: true });
    await app(env, 'c5', 'POST', '/me/connections/pause-all', {});
    const refused = await callTool(env, token, 'get_week');
    expect(refused.text).toContain('paused all of their assistants');
    await app(env, 'c5', 'POST', '/me/connections/resume-all', {});
    expect((await callTool(env, token, 'get_week')).text).toContain('paused this assistant');
    const codes = (await app(env, 'c5', 'GET', '/me/connect')).body.activity.filter((a: any) => a.refused).map((a: any) => a.refused);
    expect(codes).toEqual(['paused', 'all_paused']);
    const c = (await app(env, 'c5', 'GET', '/me/connect')).body.connections[0];
    expect(enforce({ connection: { ...c, paused: false }, allPaused: false, plus: { tier: 'plus', tierUntil: null, syncedAt: 1 }, nowMs: Date.now(), tool: 'get_week' })).toEqual({ ok: true });
  });

  it('pause-all refuses every assistant and leaves per-assistant pauses alone; disconnect-all kills the tokens and keeps the log', async () => {
    installFakeAg9();
    const { env, token, family } = await connected('c6');
    const { token: second } = await connectAssistant(env, 'c6', 'Second');
    const paused = await app(env, 'c6', 'POST', '/me/connections/pause-all', {});
    expect(paused.body.allPaused).toBeTruthy();
    expect((await app(env, 'c6', 'GET', '/me/connect')).body.allPaused).toBeTruthy();
    expect((await callTool(env, token, 'get_week')).isError).toBe(true);
    expect((await callTool(env, second, 'get_week')).isError).toBe(true);
    await app(env, 'c6', 'PATCH', `/me/connections/${family}`, { paused: true });
    await app(env, 'c6', 'POST', '/me/connections/resume-all', {});
    expect((await callTool(env, token, 'get_week')).isError).toBe(true); // its own pause stands
    expect((await callTool(env, second, 'get_week')).isError).toBe(false);

    expect((await app(env, 'c6', 'POST', '/me/connections/disconnect-all', {})).status).toBe(400);
    const gone = await app(env, 'c6', 'POST', '/me/connections/disconnect-all', { confirm: true });
    expect(gone.body.disconnected).toBe(2);
    expect((await callTool(env, token, 'get_week')).status).toBe(401);
    expect((await callTool(env, second, 'get_week')).status).toBe(401);
    const state = await app(env, 'c6', 'GET', '/me/connect');
    expect(state.body.connections).toEqual([]);
    expect(state.body.shares.week).toBeNull();
    expect(state.body.activity.length).toBeGreaterThan(0);
    expect(state.body.devices).toHaveLength(1);
  });
});

describe('the weekly summary and the export', () => {
  it('counts what happened, pushes it on Sunday evening, and stays quiet for a quiet week', async () => {
    installFakeAg9();
    const { env, token, phone } = await connected('w1');
    const ts = Date.now();
    const reg = await app(env, 'w1', 'POST', '/me/push', { token: 'ExponentPushToken[weeklyweeklyweekly]', proof: { deviceId: phone.deviceId, ts, signature: await phone.sign(`skeypr-device:v1:push:w1:${phone.deviceId}:${ts}`) } });
    expect(reg.body).toEqual({ ok: true });
    await callTool(env, token, 'get_week');
    await callTool(env, token, 'propose_event', { title: 'A', date: '2026-09-24', time: '12:00' });
    await callTool(env, token, 'propose_event', { title: 'B', date: '2026-09-24', time: '13:00' });
    const [p1] = (await app(env, 'w1', 'GET', '/me/connect')).body.proposals;
    await app(env, 'w1', 'POST', `/me/proposals/${p1.id}`, { outcome: 'applied' });
    const family = (await app(env, 'w1', 'GET', '/me/connect')).body.connections[0].family as string;
    await app(env, 'w1', 'PATCH', `/me/connections/${family}`, { paused: true });
    await callTool(env, token, 'get_week');

    const { ag9 } = await import('./controlHelpers');
    const sent = ag9.pushes;
    sent.length = 0;
    expect((await app(env, 'w1', 'GET', '/me/connect')).body.devices[0].hasPush).toBe(true);
    const ran = await runWeekly(env, Date.now());
    expect(ran).toEqual({ accounts: 1, pushed: 1 });
    expect(sent[0]!.title).toBe('Your assistants this week');
    expect(sent[0]!.body).toContain('2 suggestions, 1 confirmed');
    expect(sent[0]!.body).toContain('1 refused');
    const weekly = (await app(env, 'w1', 'GET', '/me/connect')).body.weekly;
    expect(weekly).toMatchObject({ connections: 1, calls: 3, reads: { calendar: 1, contacts: 0 }, suggestions: { made: 2, confirmed: 1, dismissed: 0, pending: 1 }, refusals: { count: 1, byCode: { paused: 1 } }, truncated: false });
    expect(weekly.newAssistants).toEqual(['Grok Bot']);
    expect(weekly.expiringSoon).toEqual([]);

    // A quiet account is summarised but not pushed.
    const quiet = makeEnv();
    await phoneFor(quiet, 'w2');
    await connectAssistant(quiet, 'w2');
    sent.length = 0;
    const again = await runWeekly(quiet, Date.now() + 8 * 24 * 60 * 60 * 1000);
    expect(again.pushed).toBe(0);
    expect(sent).toEqual([]);
  });

  it('the export carries the connections, the log and the shares — and never a token or a key', async () => {
    installFakeAg9();
    const { env, token } = await connected('x1');
    await callTool(env, token, 'get_week');
    const res = await worker.fetch(new Request(`${ISSUER}/me/connections/export`, { headers: { Authorization: `Bearer ${await (await import('./helpers')).idToken('x1')}` } }), env);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="skeypr-assistants-\d{4}-\d{2}-\d{2}\.json"$/);
    const body = (await res.json()) as Record<string, any>;
    expect(body.v).toBe(1);
    expect(body.plus).toBe('active');
    expect(body.connections).toHaveLength(1);
    expect(body.activity.some((a: any) => a.tool === 'get_week')).toBe(true);
    expect(body.shares.week.items).toBe(1);
    expect(body.devices).toHaveLength(1);
    const text = JSON.stringify(body);
    expect(text).not.toContain(token);
    expect(text).not.toContain('publicKey');
    expect(text).not.toContain('identityNonce');
    expect(text).not.toContain('pushToken');
    expect((await worker.fetch(new Request(`${ISSUER}/me/connections/export`), env)).status).toBe(401);
  });
});
