import { beforeAll, describe, expect, it, vi } from 'vitest';

import { UpstreamError } from '../src/ai';
import { handleAiLive, handleAiLiveEnd, type Env } from '../src/index';
import { closeVoice, emptyState, openVoice } from '../src/metering';
import { meter, meterNameFor } from '../src/meterClient';
import { ELEVEN_SESSION_MICROUSD, elevenConversationCost, mintElevenTicket } from '../src/voiceEleven';
import { idToken, installTestJwks, MemoryConnectNamespace, MemoryKV, MemoryMeterNamespace, TEST_PROJECT } from './helpers';

const NOW = Date.parse('2026-11-14T18:00:00Z');
type Call = [string, RequestInit | undefined];
const calls = (f: unknown) => (f as { mock: { calls: Call[] } }).mock.calls;

describe('the ElevenLabs ticket', () => {
  it('keeps the key in a header and binds the conversation id', async () => {
    const f = vi.fn(async () =>
      new Response(JSON.stringify({ signed_url: 'wss://api.elevenlabs.io/v1/convai/conversation?agent_id=a1&conversation_signature=s&conversation_id=conv_1' })),
    ) as unknown as typeof fetch;
    const t = await mintElevenTicket('xi-secret', 'a1', NOW, f);
    const [url, init] = calls(f)[0]!;
    expect(url).not.toContain('xi-secret');
    expect(url).toContain('include_conversation_id=true');
    expect((init!.headers as Record<string, string>)['xi-api-key']).toBe('xi-secret');
    expect(t.conversationId).toBe('conv_1');
    expect(t.engine).toBe('elevenlabs');
  });

  it('a refusal is an UpstreamError with the key scrubbed', async () => {
    const f = vi.fn(async () => new Response('bad key xi-secret', { status: 401 })) as unknown as typeof fetch;
    const err = await mintElevenTicket('xi-secret', 'a1', NOW, f).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expect(String((err as Error).message)).not.toContain('xi-secret');
  });
});

describe('what a conversation cost', () => {
  const reply = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  const done = (meta: Record<string, unknown>) => ({ agent_id: 'a1', status: 'done', metadata: { start_time_unix_secs: NOW / 1000, ...meta } });

  it('uses the real cost when there is one', async () => {
    expect(await elevenConversationCost('k', 'a1', 'c', NOW, reply(done({ cost_fiat: 0.234, call_duration_secs: 120 })))).toEqual({ state: 'final', microUsd: 234_000 });
  });
  it('falls back to the minutes', async () => {
    expect(await elevenConversationCost('k', 'a1', 'c', NOW, reply(done({ call_duration_secs: 30 })))).toEqual({ state: 'final', microUsd: 60_000 });
  });
  it('waits while the call is still processing', async () => {
    expect((await elevenConversationCost('k', 'a1', 'c', NOW, reply({ agent_id: 'a1', status: 'processing' }))).state).toBe('pending');
  });
  it('refuses another agent, a stale call, or a missing one', async () => {
    expect((await elevenConversationCost('k', 'a1', 'c', NOW, reply({ ...done({ cost_fiat: 0 }), agent_id: 'other' }))).state).toBe('invalid');
    expect((await elevenConversationCost('k', 'a1', 'c', NOW + 60 * 60_000, reply(done({ cost_fiat: 0 })))).state).toBe('invalid');
    expect((await elevenConversationCost('k', 'a1', 'c', NOW, reply({}, 404))).state).toBe('invalid');
  });
});

describe('the voice refund ledger', () => {
  it('refunds the unused part once, never below zero', () => {
    let s = { ...emptyState(NOW), dayMicroUsd: 1_200_000, monthMicroUsd: 1_200_000, totalMicroUsd: 1_200_000 };
    s = openVoice(s, { id: 'v1', charged: 1_200_000, at: NOW }, NOW);
    const first = closeVoice(s, 'v1', 300_000, NOW + 1000);
    expect(first.refunded).toBe(900_000);
    expect(first.state.dayMicroUsd).toBe(300_000);
    const again = closeVoice(first.state, 'v1', 0, NOW + 2000);
    expect(again.refunded).toBe(0);
    expect(again.state.dayMicroUsd).toBe(300_000);
  });
  it('a call that cost more than the ceiling refunds nothing', () => {
    const s = openVoice(emptyState(NOW), { id: 'v1', charged: 100, at: NOW }, NOW);
    expect(closeVoice(s, 'v1', 5_000, NOW).refunded).toBe(0);
  });
});

describe('POST /ai/live with ElevenLabs', () => {
  beforeAll(installTestJwks);
  const env = (over: Partial<Env> = {}): Env =>
    ({
      PAIRINGS: new MemoryKV() as unknown as KVNamespace,
      SESSION: {} as DurableObjectNamespace,
      METER: new MemoryMeterNamespace({ EVERYONE_PLUS: 'true', PLUS_DAILY_MICROUSD: '2000000' }) as unknown as DurableObjectNamespace,
      CONNECT: new MemoryConnectNamespace() as unknown as DurableObjectNamespace,
      DRY_RUN: 'true',
      TOKEN_SECRET: 't',
      PAIR_SECRET: 'p',
      FIREBASE_PROJECT_ID: TEST_PROJECT,
      GEMINI_API_KEY: 'AIzaTEST',
      ELEVENLABS_API_KEY: 'xi-test',
      ELEVENLABS_AGENT_ID: 'a1',
      ...over,
    }) as Env;
  const post = (path: string, token: string, body: unknown) =>
    new Request(`https://relay.test${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });

  it('charges the ceiling, then gives back what the call did not use', async () => {
    const e = env();
    const now = Date.now();
    const upstream = vi.fn(async (url: string) => {
      if (url.includes('get-signed-url')) return new Response(JSON.stringify({ signed_url: 'wss://x.test/c?conversation_id=conv_9' }));
      return new Response(JSON.stringify({ agent_id: 'a1', status: 'done', metadata: { start_time_unix_secs: Math.floor(now / 1000), cost_fiat: 0.2 } }));
    }) as unknown as typeof fetch;
    const token = await idToken('voice-user');
    const started = await handleAiLive(post('/ai/live', token, { engine: 'elevenlabs' }), e, now, upstream);
    expect(started.status).toBe(200);
    const t = (await started.json()) as { engine: string; wsUrl: string; sessionId: string; usage: { microUsd: number } };
    expect(t.engine).toBe('elevenlabs');
    expect(t.usage.microUsd).toBe(ELEVEN_SESSION_MICROUSD);
    const ns = e.METER as unknown as Parameters<typeof meter.status>[0];
    expect((await meter.status(ns, meterNameFor('voice-user'))).allowance.microUsd).toBe(ELEVEN_SESSION_MICROUSD);

    const ended = await handleAiLiveEnd(post('/ai/live/end', token, { sessionId: t.sessionId }), e, now, upstream);
    expect(await ended.json()).toMatchObject({ ok: true, closed: 1, pending: 0 });
    expect((await meter.status(ns, meterNameFor('voice-user'))).allowance.microUsd).toBe(200_000);
  });

  it('says so when the asked engine is not set up, and Gemini stays the default', async () => {
    const token = await idToken('voice-user-2');
    const none = await handleAiLive(post('/ai/live', token, { engine: 'elevenlabs' }), env({ ELEVENLABS_API_KEY: undefined }), Date.now());
    expect(none.status).toBe(503);
    const gem = vi.fn(async () => new Response(JSON.stringify({ name: 'auth_tokens/g' }))) as unknown as typeof fetch;
    const res = await handleAiLive(post('/ai/live', token, {}), env(), Date.now(), gem);
    expect(((await res.json()) as { engine: string }).engine).toBe('gemini');
  });
});
