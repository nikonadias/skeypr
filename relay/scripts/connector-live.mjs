#!/usr/bin/env node
/**
 * Drive the live Skeypr connector exactly as an MCP client would, end to end:
 * discover → register → sign in (the page's own call) → token → initialize →
 * tools/list → get_week → propose → confirm from the "app" side → verify.
 *
 * Nothing here is a mock: it talks to the deployed Worker and the real
 * Firebase project with the App Review demo account.
 *
 *   FB_API_KEY=... AUDIT_EMAIL=... AUDIT_PASSWORD=... node connector-live.mjs
 */
const RELAY = process.env.RELAY ?? 'https://skeypr-relay.skeypr.workers.dev';
const REDIRECT = 'http://localhost:33418/callback';

const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
const ok = (label, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!cond) process.exitCode = 1;
};

async function jsonFetch(url, init = {}) {
  const res = await fetch(url, init);
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, body };
}

const idTokenFor = async (email, password) => {
  const r = await jsonFetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${process.env.FB_API_KEY}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  if (!r.body?.idToken) throw new Error(`sign-in failed: ${JSON.stringify(r.body)}`);
  return { idToken: r.body.idToken, uid: r.body.localId };
};

let rpcId = 0;
async function rpc(token, method, params) {
  const r = await jsonFetch(`${RELAY}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, ...(params ? { params } : {}) }),
  });
  return r;
}
const callTool = async (token, name, args = {}) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args });
  return { status: r.status, isError: r.body?.result?.isError === true, text: r.body?.result?.content?.[0]?.text ?? JSON.stringify(r.body) };
};

const main = async () => {
  // 1. Discovery, the way a client that just got a 401 does it.
  const unauth = await rpc(null, 'tools/list');
  ok('unauthenticated /mcp is 401 and points at the metadata', unauth.status === 401 && (unauth.headers.get('www-authenticate') ?? '').includes('resource_metadata'));
  const pr = await jsonFetch(`${RELAY}/.well-known/oauth-protected-resource`);
  ok('protected-resource metadata names the MCP endpoint', pr.body?.resource === `${RELAY}/mcp`, pr.body?.authorization_servers?.[0]);
  const as = await jsonFetch(`${RELAY}/.well-known/oauth-authorization-server`);
  ok('authorization-server metadata requires S256', as.body?.code_challenge_methods_supported?.includes('S256'));

  // 2. Register as a brand-new client, like Claude or Grok Bot would.
  const reg = await jsonFetch(`${RELAY}/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Skeypr live check', redirect_uris: [REDIRECT] }),
  });
  ok('dynamic registration issues a client id', typeof reg.body?.client_id === 'string', reg.body?.client_name);

  // 3. The consent page must be servable (a browser would render this).
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const authorizeUrl = `${RELAY}/oauth/authorize?response_type=code&client_id=${reg.body.client_id}&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${challenge}&code_challenge_method=S256&scope=${encodeURIComponent('calendar:read calendar:propose')}&state=live`;
  const page = await fetch(authorizeUrl);
  const html = await page.text();
  ok('the sign-in page renders and names the client', page.status === 200 && html.includes('Skeypr live check'));
  ok('the page loads the real Firebase project', html.includes('your-firebase-project'));

  // 4. Sign in and complete, exactly as the page's Allow button does.
  const { idToken, uid } = await idTokenFor(process.env.AUDIT_EMAIL, process.env.AUDIT_PASSWORD);
  const complete = await jsonFetch(`${RELAY}/oauth/authorize/complete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      idToken,
      request: {
        response_type: 'code',
        client_id: reg.body.client_id,
        redirect_uri: REDIRECT,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'calendar:read calendar:propose',
        state: 'live',
      },
    }),
  });
  const code = complete.body?.redirect ? new URL(complete.body.redirect).searchParams.get('code') : null;
  ok('Allow issues an authorization code', !!code);

  // 5. Exchange, with PKCE.
  const tok = await jsonFetch(`${RELAY}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: reg.body.client_id, redirect_uri: REDIRECT, code_verifier: verifier }).toString(),
  });
  ok('the code exchanges for an agent token', typeof tok.body?.access_token === 'string', tok.body?.scope);
  const token = tok.body.access_token;
  const replay = await jsonFetch(`${RELAY}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: reg.body.client_id, redirect_uri: REDIRECT, code_verifier: verifier }).toString(),
  });
  ok('the code cannot be used twice', replay.status === 400);

  // 6. MCP handshake.
  const init = await rpc(token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'live-check', version: '1' } });
  ok('initialize answers with the protocol version', init.body?.result?.protocolVersion === '2025-06-18', init.body?.result?.serverInfo?.name);
  const list = await rpc(token, 'tools/list');
  const names = (list.body?.result?.tools ?? []).map((t) => t.name);
  ok('tools/list returns the calendar tools', names.includes('get_week') && names.includes('propose_move'), names.join(', '));

  // 7. Before the app has shared anything, the tool says so in words. The
  //    review account is kept seeded for reviewers, so if a week is already
  //    present this cold-start check does not apply — note it and move on rather
  //    than fail. (It still runs against a genuinely cold account.)
  const cold = await callTool(token, 'get_week');
  if (cold.isError) {
    ok('an unshared calendar is explained, not empty', cold.text.includes('open the Skeypr app'));
  } else {
    console.log('SKIP  cold-start check — this account already has a shared week (seeded for review)');
  }

  // 8. The app uploads a week.
  const today = new Date().toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const snapshot = {
    capturedAt: Date.now(),
    today,
    timezone: 'America/New_York',
    days: [
      {
        date: today,
        events: [
          { id: `${Date.now()}_111`, title: 'Stats lecture', time: '09:00', durationHours: 1.5 },
          { id: `${Date.now()}_222`, title: 'Dentist', time: '15:00', durationHours: 1 },
        ],
        reminders: [{ id: `${Date.now()}_333`, title: 'Call mom', time: '18:00', completed: false }],
      },
      { date: tomorrow, events: [], reminders: [] },
    ],
  };
  const put = await jsonFetch(`${RELAY}/me/snapshot`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${idToken}` },
    body: JSON.stringify(snapshot),
  });
  ok('the app uploads its week', put.status === 200 && put.body?.items === 3, JSON.stringify(put.body));

  // 9. Now the assistant can read it.
  const week = await callTool(token, 'get_week');
  ok('get_week returns the real week with handles', !week.isError && week.text.includes('Stats lecture') && week.text.includes('[e1]'));
  ok('get_week says how fresh the copy is', /As of/.test(week.text));
  console.log('\n--- what the assistant sees ---\n' + week.text + '\n-------------------------------\n');

  // 10. Suggesting is not writing.
  const move = await callTool(token, 'propose_move', { handle: 'e1', time: '10:30' });
  ok('propose_move is accepted as a suggestion', !move.isError && move.text.includes('confirms it in Skeypr'), move.text);
  const ghost = await callTool(token, 'propose_move', { handle: 'e99', time: '10:30' });
  ok('an unknown handle is refused with words', ghost.isError && ghost.text.includes('No item has the handle'));

  // 11. The app sees the suggestion and confirms it.
  const state = await jsonFetch(`${RELAY}/me/connect`, { headers: { authorization: `Bearer ${idToken}` } });
  const pending = state.body?.proposals ?? [];
  ok('the app sees exactly one pending suggestion', pending.length === 1 && pending[0].kind === 'move', JSON.stringify(pending[0]?.target));
  ok('the app knows which assistant suggested it', pending[0]?.connection?.clientName === 'Skeypr live check');
  const resolved = await jsonFetch(`${RELAY}/me/proposals/${pending[0].id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ outcome: 'applied', objectId: pending[0].target.id }),
  });
  ok('the app can confirm it', resolved.status === 200 && resolved.body?.proposal?.status === 'applied');
  const listed = await callTool(token, 'list_proposals');
  ok('the assistant is told it was confirmed', listed.text.includes('confirmed'), listed.text.split('\n')[0]);

  // 12. Disconnecting really disconnects.
  const family = state.body.connections[0].family;
  const removed = await jsonFetch(`${RELAY}/me/connections/${family}`, { method: 'DELETE', headers: { authorization: `Bearer ${idToken}` } });
  ok('the person can disconnect the assistant', removed.status === 200);
  const after = await rpc(token, 'tools/list');
  ok('the disconnected token is dead', after.status === 401);
  const refresh = await jsonFetch(`${RELAY}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tok.body.refresh_token, client_id: reg.body.client_id }).toString(),
  });
  ok('and it cannot refresh its way back in', refresh.status === 401);

  // 13. Leave the account as we found it.
  const cleanup = await jsonFetch(`${RELAY}/me/connect`, { headers: { authorization: `Bearer ${idToken}` } });
  ok('no connections remain', (cleanup.body?.connections ?? []).length === 0);
  console.log(`\nuid ${uid} · ${process.exitCode ? 'SOME CHECKS FAILED' : 'every check passed'}`);
};

main().catch((e) => {
  console.error('live check threw:', e);
  process.exit(1);
});
