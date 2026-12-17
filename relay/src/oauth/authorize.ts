/**
 * The authorization endpoint (RFC 6749 §4.1 with PKCE, RFC 7636) and the
 * page's completion call.
 *
 * Registration is open and any https redirect is accepted, so a registered
 * redirect URI proves nothing about who owns it. A request that fails here is
 * therefore answered on OUR page and never redirected: bouncing a bad request
 * with no sign-in and no consent would make this host an open redirector.
 * Past consent, failures do go back to the client as `error=`.
 */
import { verifyFirebaseIdToken } from '../auth';
import { redirectMatches } from './clients';
import type { KVStore } from '../kv';
import { AGENT_SCOPES } from '../tokens';
import { renderAuthorizePage } from './page';
import { DEFAULT_AGENT_SCOPES, randomToken, store, type AuthCode, type OAuthClient } from './store';

export interface AuthorizeRequest {
  clientId: string;
  redirectUri: string;
  challenge: string;
  scope: string[];
  state: string | null;
}

export type AuthorizeParse =
  | { ok: true; request: AuthorizeRequest; client: OAuthClient }
  | { ok: false; fatal: true; error: string; description: string }
  | { ok: false; fatal: false; redirect: string; error: string; description: string };

const SCOPE_SET = new Set<string>(AGENT_SCOPES);

/**
 * KV is eventually consistent across regions. Claude registers the client
 * from its own region and sends the person's browser here within a second;
 * read from another edge, the record can still be missing for a few seconds
 * and the page would say "unknown client" to a client that exists (Eli,
 * 2026-11-01: "the connection request was not valid"). So a miss is retried
 * for a few seconds before it is believed. Tests shorten the waits.
 */
export const clientLookup = { delaysMs: [400, 800, 1500, 2500] };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export async function getClientPatiently(kv: KVStore, clientId: string): Promise<OAuthClient | null> {
  if (!clientId) return null;
  const first = await store.getClient(kv, clientId);
  if (first) return first;
  for (const ms of clientLookup.delaysMs) {
    await sleep(ms);
    const again = await store.getClient(kv, clientId);
    if (again) {
      console.log(`[oauth] client ${clientId.slice(0, 6)}… appeared after a ${ms} ms retry (KV propagation)`);
      return again;
    }
  }
  return null;
}

function withError(redirectUri: string, error: string, description: string, state: string | null): string {
  const url = new URL(redirectUri);
  url.searchParams.set('error', error);
  url.searchParams.set('error_description', description);
  if (state) url.searchParams.set('state', state);
  return url.toString();
}

/** Validate an authorize request against the registered client. Pure apart from the client lookup. */
export async function parseAuthorizeRequest(
  params: URLSearchParams,
  kv: KVStore,
  issuer: string,
): Promise<AuthorizeParse> {
  const clientId = params.get('client_id') ?? '';
  const redirectUri = params.get('redirect_uri') ?? '';
  const client = await getClientPatiently(kv, clientId);
  if (!client) return { ok: false, fatal: true, error: 'invalid_client', description: 'Unknown client. The assistant has to register first: remove the Skeypr connector in the assistant and add it again, which registers it anew.' };
  if (!redirectMatches(client.redirect_uris, redirectUri)) {
    return { ok: false, fatal: true, error: 'invalid_request', description: 'The redirect URI is not one this client registered.' };
  }
  const state = params.get('state');
  const bounce = (error: string, description: string): AuthorizeParse => ({
    ok: false,
    fatal: false,
    redirect: withError(redirectUri, error, description, state),
    error,
    description,
  });

  if (params.get('response_type') !== 'code') return bounce('unsupported_response_type', 'response_type must be "code"');
  const challenge = params.get('code_challenge') ?? '';
  if (params.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9\-_]{43}$/.test(challenge)) {
    return bounce('invalid_request', 'PKCE with S256 is required');
  }
  const resource = params.get('resource');
  if (resource && resource !== `${issuer}/mcp`) return bounce('invalid_target', 'resource must be the Skeypr MCP server');

  const requested = (params.get('scope') ?? '').split(/\s+/).filter(Boolean);
  const scope = requested.length === 0 ? [...DEFAULT_AGENT_SCOPES] : requested;
  if (scope.some((s) => !SCOPE_SET.has(s))) return bounce('invalid_scope', `scopes supported: ${[...AGENT_SCOPES].join(' ')}`);

  return { ok: true, request: { clientId, redirectUri, challenge, scope, state }, client };
}

/** The request as the page echoes it back — only the fields the parser reads. */
export function requestToParams(r: AuthorizeRequest): Record<string, string> {
  return {
    response_type: 'code',
    client_id: r.clientId,
    redirect_uri: r.redirectUri,
    code_challenge: r.challenge,
    code_challenge_method: 'S256',
    scope: r.scope.join(' '),
    ...(r.state ? { state: r.state } : {}),
  };
}

export function scopeSentence(scope: string[]): string {
  const calendar = scope.includes('calendar:read') || scope.includes('calendar:propose');
  const contacts = scope.includes('contacts:read') || scope.includes('contacts:propose');
  const notes = scope.includes('notes:read');
  const canPropose = scope.includes('calendar:propose') || scope.includes('contacts:propose');
  const things = [calendar || (!contacts && !notes) ? 'your Skeypr week' : '', contacts ? 'your contacts' : '', notes ? 'your call notes' : ''].filter(Boolean);
  const what = things.length > 2 ? `${things.slice(0, -1).join(', ')} and ${things[things.length - 1]}` : things.join(' and ');
  return canPropose ? `wants to see ${what} and suggest changes.` : `wants to see ${what}.`;
}

/**
 * One line per scope the assistant asked for, as a choice the person makes
 * on the page. The calendar lines start checked; the contacts and notes
 * lines start unchecked — sharing people, or what was said on a call with
 * them, is a separate yes each.
 */
export interface ScopeLine {
  scope: string;
  text: string;
  checked: boolean;
}

export const SCOPE_WORDS: Record<string, string> = {
  'calendar:read': 'See your next 14 days of events and reminders (titles and times).',
  'calendar:propose': 'Suggest events, reminders, moves, and completions. Nothing changes until you confirm in Skeypr.',
  'contacts:read': 'See the people in your Skeypr contacts: name, company, title, email, phone, and tags. Not your call notes or call logs — those are their own line — and never files.',
  'contacts:propose': 'Suggest new contacts and edits to existing ones. Nothing changes until you confirm in Skeypr. Assistants can’t delete contacts.',
  'notes:read': 'Read your call notes and the call log for each person: what you typed during calls, word for word. Read only — assistants can’t write or change your notes.',
};

export function scopeLines(scope: string[]): ScopeLine[] {
  return scope.filter((s) => s in SCOPE_WORDS).map((s) => ({ scope: s, text: SCOPE_WORDS[s]!, checked: !s.startsWith('contacts:') && !s.startsWith('notes:') }));
}

export interface PageEnv {
  firebaseConfig: Record<string, string>;
  appleEnabled: boolean;
}

export function authorizePage(parsed: Extract<AuthorizeParse, { ok: true }>, env: PageEnv): string {
  const denyUrl = withError(parsed.request.redirectUri, 'access_denied', 'The person did not allow the connection.', parsed.request.state);
  return renderAuthorizePage({
    clientName: parsed.client.client_name,
    request: requestToParams(parsed.request),
    firebaseConfig: env.firebaseConfig,
    appleEnabled: env.appleEnabled,
    scopeSentence: scopeSentence(parsed.request.scope),
    scopeLines: scopeLines(parsed.request.scope),
    denyUrl,
  });
}

export type CompleteOutcome =
  | { ok: true; redirect: string }
  | { ok: true; pending: string; expiresAt: number }
  | { ok: false; status: number; error: string; description: string };

/** What the account's gate says about a connection that just signed in. */
export type GateOutcome = { gate: false } | { pending: string; expiresAt: number } | { blocked: 'no_device' | 'too_many_pending' | 'plus_required' };

/** The Worker's side of the gate: ask the account's state, poll it later. */
export interface ConnectGate {
  ask(uid: string, request: { id: string; clientId: string; clientName: string; redirectUri: string; challenge: string; scope: string[]; state: string | null }): Promise<GateOutcome>;
  poll(uid: string, id: string): Promise<
    | { status: 'pending'; expiresAt: number }
    | { status: 'issue'; request: { clientId: string; redirectUri: string; challenge: string; scope: string[]; state: string | null } }
    | { status: 'denied' | 'expired' | 'failed'; redirectUri?: string; state?: string | null }
  >;
  failed(uid: string, id: string): Promise<void>;
}

const BLOCKED_WORDS: Record<Extract<GateOutcome, { blocked: string }>['blocked'], string> = {
  no_device: 'Open Skeypr on your iPhone and sign in first, then try again from your assistant.',
  too_many_pending: 'Too many waiting requests. Decide them in Skeypr first.',
  plus_required: 'Connected assistants is part of Skeypr Plus, and this account does not have it yet. Open the Skeypr app, then come back here.',
};

async function mintCode(kv: KVStore, uid: string, r: { clientId: string; redirectUri: string; challenge: string; scope: string[]; state: string | null }, nowMs: number): Promise<string> {
  const code = randomToken(32);
  const record: AuthCode = {
    uid,
    clientId: r.clientId,
    redirectUri: r.redirectUri,
    challenge: r.challenge,
    scope: r.scope,
    family: randomToken(16),
    createdAt: nowMs,
  };
  await store.putCode(kv, code, record);
  const url = new URL(r.redirectUri);
  url.searchParams.set('code', code);
  if (r.state) url.searchParams.set('state', r.state);
  return url.toString();
}

/**
 * The page posts the ID token and the echoed request. Everything is checked
 * again here — the page is untrusted input like any other — and only then
 * does a single-use code exist.
 */
export async function completeAuthorize(
  body: { idToken?: unknown; request?: unknown },
  kv: KVStore,
  projectId: string | undefined,
  issuer: string,
  nowMs: number,
  gate?: ConnectGate,
): Promise<CompleteOutcome> {
  if (typeof body.idToken !== 'string' || !body.request || typeof body.request !== 'object') {
    return { ok: false, status: 400, error: 'invalid_request', description: 'idToken and request are required' };
  }
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(body.request as Record<string, unknown>)) if (typeof v === 'string') params.set(k, v);
  const parsed = await parseAuthorizeRequest(params, kv, issuer);
  // The person may have unchecked lines on the page; what remains must still let the assistant see something.
  if (parsed.ok && !parsed.request.scope.some((sc) => sc.endsWith(':read'))) {
    return { ok: false, status: 400, error: 'invalid_scope', description: 'Allow at least one of the "See" lines, or choose Don’t allow.' };
  }
  if (!parsed.ok) {
    return parsed.fatal
      ? { ok: false, status: 400, error: parsed.error, description: parsed.description }
      : { ok: true, redirect: parsed.redirect };
  }
  const who = await verifyFirebaseIdToken(body.idToken, projectId, nowMs);
  if (!who) return { ok: false, status: 401, error: 'invalid_grant', description: 'Sign-in did not verify. Sign in again.' };

  // The account decides: straight through, or wait for the person's phone.
  // There is no parameter that skips this; the only way to a code is the
  // gate answering "go ahead" now or "issued" later.
  if (gate) {
    const asked = await gate.ask(who.uid, { id: randomToken(16), ...parsed.request, clientName: parsed.client.client_name });
    if ('blocked' in asked) return { ok: false, status: 409, error: asked.blocked, description: BLOCKED_WORDS[asked.blocked] };
    if ('pending' in asked) return { ok: true, pending: asked.pending, expiresAt: asked.expiresAt };
  }
  return { ok: true, redirect: await mintCode(kv, who.uid, parsed.request, nowMs) };
}

export type PendingOutcome =
  | { ok: true; status: 'pending'; expiresAt: number }
  | { ok: true; status: 'approved' | 'denied' | 'expired'; redirect: string }
  | { ok: false; status: number; error: string; description: string };

/**
 * The page polls for the person's decision. The ID token is sent again so
 * the poll is tied to the same account — the request id alone opens nothing.
 * A decided request leaves through the client's redirect URI either way
 * (RFC 6749 §4.1.2.1 for the refusals).
 */
export async function pollAuthorize(
  body: { idToken?: unknown; id?: unknown },
  kv: KVStore,
  projectId: string | undefined,
  nowMs: number,
  gate: ConnectGate,
): Promise<PendingOutcome> {
  if (typeof body.idToken !== 'string' || typeof body.id !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(body.id)) {
    return { ok: false, status: 400, error: 'invalid_request', description: 'idToken and id are required' };
  }
  const who = await verifyFirebaseIdToken(body.idToken, projectId, nowMs);
  if (!who) return { ok: false, status: 401, error: 'invalid_grant', description: 'Sign-in did not verify. Sign in again.' };
  const polled = await gate.poll(who.uid, body.id);
  if (polled.status === 'pending') return { ok: true, status: 'pending', expiresAt: polled.expiresAt };
  if (polled.status === 'issue') {
    try {
      return { ok: true, status: 'approved', redirect: await mintCode(kv, who.uid, polled.request, nowMs) };
    } catch (e) {
      await gate.failed(who.uid, body.id);
      throw e;
    }
  }
  const reason = polled.status === 'denied' ? 'denied' : 'expired';
  if (!polled.redirectUri) return { ok: true, status: reason, redirect: '' };
  return { ok: true, status: reason, redirect: withError(polled.redirectUri, 'access_denied', reason === 'denied' ? 'The person did not approve the connection.' : 'The approval request expired.', polled.state ?? null) };
}

/** Our own error page for the fatal cases — plain words, no redirect. */
export function errorPage(title: string, description: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Skeypr</title>
<style>body{margin:0;background:#000;color:#fff;font:16px/1.45 Georgia,serif;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}main{max-width:420px}h1{font-size:24px}p{color:rgba(255,255,255,.85)}</style></head>
<body><main><h1>${esc(title)}</h1><p>${esc(description)}</p><p>Go back to the assistant and try connecting again.</p></main></body></html>`;
}
