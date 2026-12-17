import { afterEach, describe, expect, it, vi } from 'vitest';

import { handleWhoop, WHOOP_REDIRECT } from '../src/integrations';

const env = { WHOOP_CLIENT_ID: 'id', WHOOP_CLIENT_SECRET: 'sshh' };
const post = (body: unknown) => new Request('https://mcp.skeypr.com/integrations/whoop/token', { method: 'POST', body: JSON.stringify(body) });
const token = '/integrations/whoop/token';

afterEach(() => vi.unstubAllGlobals());

function upstream(res: Response) {
  const f = vi.fn(async (_url: string, _init: RequestInit) => res);
  vi.stubGlobal('fetch', f);
  return f;
}

describe('whoop callback', () => {
  it('hands only code, state and error to the app', async () => {
    const res = await handleWhoop(new Request('https://mcp.skeypr.com/integrations/whoop/callback?code=c&state=abcd1234&extra=x'), env, '/integrations/whoop/callback');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('skeyprapp://whoop?code=c&state=abcd1234');
  });
});

describe('whoop token', () => {
  it('says so when the secret is not set', async () => {
    expect((await handleWhoop(post({ grant_type: 'refresh_token', refresh_token: 'r' }), {}, token)).status).toBe(503);
  });

  it('refuses anything but the two grants', async () => {
    const f = upstream(new Response('{}'));
    expect((await handleWhoop(post({ grant_type: 'client_credentials' }), env, token)).status).toBe(400);
    expect((await handleWhoop(post({ grant_type: 'refresh_token' }), env, token)).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it('sends a form body with the secret and the fixed redirect', async () => {
    const f = upstream(Response.json({ access_token: 'a', refresh_token: 'r2', expires_in: 3600, scope: 'x', user_id: 7 }));
    const res = await handleWhoop(post({ grant_type: 'authorization_code', code: 'c', redirect_uri: 'https://evil.example/cb' }), env, token);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe('https://api.prod.whoop.com/oauth/oauth2/token');
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/x-www-form-urlencoded');
    const sent = new URLSearchParams(init.body as string);
    expect(sent.get('client_secret')).toBe('sshh');
    expect(sent.get('redirect_uri')).toBe(WHOOP_REDIRECT);
    // Only the token fields come back.
    expect(await res.json()).toEqual({ access_token: 'a', refresh_token: 'r2', expires_in: 3600 });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('asks for offline on a refresh', async () => {
    const f = upstream(Response.json({ access_token: 'a', refresh_token: 'r2', expires_in: 3600 }));
    await handleWhoop(post({ grant_type: 'refresh_token', refresh_token: 'r1' }), env, token);
    const sent = new URLSearchParams(f.mock.calls[0]![1].body as string);
    expect(sent.get('scope')).toBe('offline');
    expect(sent.get('refresh_token')).toBe('r1');
  });

  it('passes a failure on without the body', async () => {
    upstream(new Response('{"error":"invalid_grant","hint":"secret detail"}', { status: 400 }));
    const res = await handleWhoop(post({ grant_type: 'refresh_token', refresh_token: 'r1' }), env, token);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'token_failed' });
  });
});
