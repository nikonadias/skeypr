import { describe, expect, it, vi } from 'vitest';

import { UpstreamError } from '../src/ai';
import { LIVE_SESSION_SECONDS, LIVE_START_SECONDS, LIVE_UPSTREAM, liveTokenBody, mintLiveTicket } from '../src/live';

const NOW = Date.parse('2026-11-14T18:00:00Z');

describe('the Skeypr Voice token', () => {
  it('is one use, one model, and dies after one session', () => {
    const body = liveTokenBody(NOW) as { uses: number; expireTime: string; newSessionExpireTime: string; liveConnectConstraints: { model: string } };
    expect(body.uses).toBe(1);
    expect(Date.parse(body.expireTime) - NOW).toBe(LIVE_SESSION_SECONDS * 1000);
    expect(Date.parse(body.newSessionExpireTime) - NOW).toBe(LIVE_START_SECONDS * 1000);
    expect(body.liveConnectConstraints.model).toBe(`models/${LIVE_UPSTREAM}`);
  });

  it('sends the key in a header, never the URL, and hands back the ticket', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ name: 'auth_tokens/abc' }), { status: 200 })) as unknown as typeof fetch;
    const t = await mintLiveTicket('gk-secret', NOW, fetchImpl);
    const [url, init] = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]!;
    expect(url).not.toContain('gk-secret');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('gk-secret');
    expect(t.token).toBe('auth_tokens/abc');
    expect(t.wsUrl).toMatch(/^wss:.*BidiGenerateContentConstrained$/);
    expect(t.maxSeconds).toBe(LIVE_SESSION_SECONDS);
  });

  it('a refusal is an UpstreamError with the key scrubbed, an empty reply too', async () => {
    const bad = vi.fn(async () => new Response('denied gk-secret', { status: 403 })) as unknown as typeof fetch;
    await expect(mintLiveTicket('gk-secret', NOW, bad)).rejects.toBeInstanceOf(UpstreamError);
    await expect(mintLiveTicket('gk-secret', NOW, bad)).rejects.toThrow(/\[redacted\]/);
    const empty = vi.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;
    await expect(mintLiveTicket('gk-secret', NOW, empty)).rejects.toMatchObject({ status: 502 });
  });
});
