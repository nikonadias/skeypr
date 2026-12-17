/**
 * Notion sign in for the app. Notion's token endpoint needs the client secret,
 * so two small stops live here: the callback hands the code to the app's own
 * scheme, and the token route adds the secret. Nothing is stored; the tokens
 * go back to the phone's Keychain.
 */
const TOKEN_URL = 'https://api.notion.com/v1/oauth/token';
const RETURN = 'skeyprapp://notion';
const VERSION = '2026-03-11';

interface NotionEnv {
  NOTION_CLIENT_ID?: string;
  NOTION_CLIENT_SECRET?: string;
}

export async function handleNotion(request: Request, env: NotionEnv, path: string): Promise<Response> {
  if (path === '/integrations/notion/callback' && request.method === 'GET') {
    const from = new URL(request.url).searchParams;
    const to = new URLSearchParams();
    for (const k of ['code', 'state', 'error']) {
      const v = from.get(k);
      if (v) to.set(k, v);
    }
    return new Response(null, { status: 302, headers: { location: `${RETURN}?${to.toString()}`, 'cache-control': 'no-store' } });
  }
  if (path === '/integrations/notion/token' && request.method === 'POST') {
    if (!env.NOTION_CLIENT_ID || !env.NOTION_CLIENT_SECRET) return Response.json({ error: 'not_configured' }, { status: 503 });
    const b = (await request.json().catch(() => null)) as { grant_type?: string; code?: string; redirect_uri?: string; refresh_token?: string } | null;
    let body: Record<string, string> | null = null;
    if (b?.grant_type === 'authorization_code' && b.code && b.redirect_uri) body = { grant_type: b.grant_type, code: b.code, redirect_uri: b.redirect_uri };
    if (b?.grant_type === 'refresh_token' && b.refresh_token) body = { grant_type: b.grant_type, refresh_token: b.refresh_token };
    if (!body) return Response.json({ error: 'invalid_request' }, { status: 400 });
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { authorization: `Basic ${btoa(`${env.NOTION_CLIENT_ID}:${env.NOTION_CLIENT_SECRET}`)}`, 'content-type': 'application/json', 'notion-version': VERSION },
      body: JSON.stringify(body),
    });
    return new Response(await res.text(), { status: res.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  }
  return Response.json({ error: 'not_found' }, { status: 404 });
}

/**
 * WHOOP sign in, the same two stops as Notion. WHOOP wants the secret in a form
 * encoded body. Only the token fields go back, nothing is stored or logged, and
 * no health data ever comes through here: the phone reads WHOOP itself.
 */
const WHOOP_TOKEN_URL = 'https://api.prod.whoop.com/oauth/oauth2/token';
const WHOOP_RETURN = 'skeyprapp://whoop';
export const WHOOP_REDIRECT = 'https://mcp.skeypr.com/integrations/whoop/callback';

interface WhoopEnv {
  WHOOP_CLIENT_ID?: string;
  WHOOP_CLIENT_SECRET?: string;
}

export async function handleWhoop(request: Request, env: WhoopEnv, path: string): Promise<Response> {
  if (path === '/integrations/whoop/callback' && request.method === 'GET') {
    const from = new URL(request.url).searchParams;
    const to = new URLSearchParams();
    for (const k of ['code', 'state', 'error']) {
      const v = from.get(k);
      if (v) to.set(k, v);
    }
    return new Response(null, { status: 302, headers: { location: `${WHOOP_RETURN}?${to.toString()}`, 'cache-control': 'no-store' } });
  }
  if (path === '/integrations/whoop/token' && request.method === 'POST') {
    if (!env.WHOOP_CLIENT_ID || !env.WHOOP_CLIENT_SECRET) return Response.json({ error: 'not_configured' }, { status: 503 });
    const b = (await request.json().catch(() => null)) as { grant_type?: string; code?: string; refresh_token?: string } | null;
    const client = { client_id: env.WHOOP_CLIENT_ID, client_secret: env.WHOOP_CLIENT_SECRET };
    let body: Record<string, string> | null = null;
    // The redirect is fixed here, so this route can only finish a Skeypr sign in.
    if (b?.grant_type === 'authorization_code' && b.code) body = { ...client, grant_type: b.grant_type, code: b.code, redirect_uri: WHOOP_REDIRECT };
    if (b?.grant_type === 'refresh_token' && b.refresh_token) body = { ...client, grant_type: b.grant_type, refresh_token: b.refresh_token, scope: 'offline' };
    if (!body) return Response.json({ error: 'invalid_request' }, { status: 400 });
    const res = await fetch(WHOOP_TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
    const noStore = { 'cache-control': 'no-store' };
    if (!res.ok) return Response.json({ error: 'token_failed' }, { status: res.status, headers: noStore });
    const got = (await res.json().catch(() => null)) as { access_token?: string; refresh_token?: string; expires_in?: number } | null;
    return Response.json({ access_token: got?.access_token, refresh_token: got?.refresh_token, expires_in: got?.expires_in }, { headers: noStore });
  }
  return Response.json({ error: 'not_found' }, { status: 404 });
}
