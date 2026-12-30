/**
 * Skeypr Relay — Worker entry point.
 *
 * Routes:
 *   POST /pair/new              desktop: issue pairing code + desktop token
 *                               (requires Bearer PAIR_SECRET — owner only)
 *   POST /pair/claim            phone:   exchange code for phone token
 *   GET  /session/:id/connect   desktop: outbound WebSocket for commands/results
 *   GET  /session/:id/commands  desktop: long-poll fallback for commands
 *   POST /session/:id/result    desktop: post a command result
 *   POST /session/:id/command   phone:   send a command
 *   GET  /session/:id/results   phone:   long-poll results (?after=<seq>)
 *   POST /snapshot              phone:   push app-state snapshot for digests
 *
 *   POST /ai/generate           account: metered completion (key stays here)
 *   POST /ai/live               account: one Skeypr Voice session (Gemini Live token or ElevenLabs signed URL)
 *   POST /ai/live/end           account: bill an ElevenLabs session at its real cost
 *   GET  /me                    account: tier + today's allowance
 *   DELETE /me                  account: purge everything the relay holds
 *   POST /me/plus-application   account: ask for Skeypr Plus (granted by hand while Skeypr is free)
 *   POST /me/goals/claim        account: may the agent plan this goal? (the free goal taste, src/goals.ts)
 *   POST /beta/apply            public:  the beta tester questionnaire from skeypr.com/beta (CORS, 20 an hour per address)
 *   GET  /admin/beta-applications  owner: the beta applications, waiting first
 *   POST /admin/beta-decide     owner:   approve or decline one by email
 *   POST /billing/verify        account: a StoreKit transaction → Apple → tier
 *   POST /billing/notify        Apple:   App Store Server Notifications V2
 *   POST /admin/tier            owner:   set an account's tier (the demo user; grants an application)
 *   GET  /admin/applications    owner:   the Plus applications, waiting first
 *   GET  /health                unauthenticated liveness check
 *   GET  /i18n/<code>.json      a language pack (public, cached an hour); PUT /admin/i18n/<code> stores one, POST /admin/i18n/translate makes one
 *
 *   /.well-known/oauth-*, /oauth/*   the connector's authorization server for
 *                               MCP clients (Grok Bot, Claude) — src/oauth/
 *   POST /mcp                   assistant: the connector's tools (src/mcp/, src/connect/)
 *
 *   The person's control panel over their assistants (all "account" routes):
 *   GET  /me/connect                        passports, suggestions, activity, shares
 *   PUT  /me/contacts · DELETE              the people an assistant may see (contacts scope)
 *   PUT  /me/notes · DELETE                 the call notes an assistant may read (notes scope)
 *   PUT  /me/directions · DELETE            the person's standing directions to every assistant (read by get_directions and get_week)
 *   POST /me/connections/pause-all · resume-all · disconnect-all   the whole set at once
 *   GET  /me/connections/export             everything, as a JSON file (never a token)
 *   PATCH  /me/connections/:family          pause/resume, narrow/widen (428 → a signed approval)
 *   GET  /me/connections/:family/activity   one assistant's own log
 *   POST /me/devices · /:id/approve · /:id/deny · DELETE /:id · /reset   the person's phones (the things that approve)
 *   POST /me/push · DELETE                  this phone's Expo push token (device proof)
 *   POST /me/gates                          approve new assistants / deletions (off = signed)
 *   POST /me/connect-requests/:id/approve|deny   an assistant waiting on the consent page
 *   POST /me/identity · GET · DELETE        the OPTIONAL palm on top (AG9); /policy, /cancel-removal
 *   POST /me/stepup · /:id/approve · GET /:id   one approval for one exact action: Face ID signature (+ palm)
 *
 * "account" routes take a Firebase ID token as the Bearer (src/auth.ts). The
 * relay session routes keep their own HMAC tokens; the two never mix — a
 * paired Mac cannot buy inference and an app account cannot drive a desktop.
 *
 * scheduled(): digest engine cron (07:00 / 19:00 UTC), Expo push behind DRY_RUN.
 */
import { createPairing, claimPairing } from './pairing';
import { buildTokenPayload, hasScope, signToken, verifyToken, type TokenPayload } from './tokens';
import {
  availableProviders,
  BadRequestError,
  callModel,
  clientStatusForUpstream,
  parseGenerateRequest,
  UpstreamError,
} from './ai';
import { verifyFirebaseIdToken, type FirebaseIdentity } from './auth';
import {
  billingConfigFromEnv,
  entitlementFrom,
  lookupSubscription,
  OTID_KEY,
  parseNotification,
  UID_KEY,
  type BillingRecord,
  type Environment,
  type NotEntitledReason,
} from './billing';
import { connect, connectNameFor, type ConnectNamespace } from './connectClient';
import {
  Ag9Unavailable,
  actionHash,
  approvalBinding,
  approvalMessage,
  attestationInit,
  attestationStatus,
  configureAg9,
  deviceStanding,
  kidOf,
  lookupAgent,
  parseChallenge,
  registerInit,
  registerStatus,
  registrationMessage,
  verifyAction,
  verifyEd25519,
  type Fetch,
} from './connect/ag9';
import { PASSPORT_RECHECK_MS } from './connect/types';
import type { Level, Resource, StepUpKind } from './connect/types';
import { handleNotion, handleWhoop } from './integrations';
import { vendorFor } from './connect/vendors';
import { ConnectDO } from './connectDO';
import { digestKindForHour, runDigests, SNAPSHOT_PREFIX, type AppSnapshot } from './digest';
import { handleMcpMessage, JSONRPC_PARSE_ERROR } from './mcp/server';
import { handleOAuth, issuerFor, type OAuthEnv } from './oauth';
import { authenticateAgent, revokeFamily } from './oauth/token';
import { capsFromEnv } from './metering';
import { originAllowed, validate as validateBeta } from './beta';
import { applications, beta, GLOBAL_METER, meter, meterNameFor, type MeterNamespace } from './meterClient';
import { cleanNote, NOTE_MAX } from './applications';
import { MeterDO } from './meterDO';
import { costMicroUsd, reserveMicroUsd, RESERVE_MICROUSD } from './pricing';
import { AGENT_MODEL, agentChars, agentPromptChars, callAnthropic, parseAgentRequest } from './agent';
import { LIVE_SESSION_MICROUSD, mintLiveTicket } from './live';
import { ELEVEN_SESSION_MICROUSD, elevenConversationCost, mintElevenTicket } from './voiceEleven';
import { landingHtml } from './landing';
import { SessionDO } from './session';
import { appAccountTokenFor } from './uuid';
import { GOAL_ID_RE } from './goals';

export { ConnectDO, MeterDO, SessionDO };

export interface Env {
  PAIRINGS: KVNamespace;
  /** Notion public connection: the token exchange needs the secret, so it lives here, never in the app. */
  NOTION_CLIENT_ID?: string;
  NOTION_CLIENT_SECRET?: string;
  /** WHOOP sign in, the same deal: the secret stays here. No health data passes through. */
  WHOOP_CLIENT_ID?: string;
  WHOOP_CLIENT_SECRET?: string;
  SESSION: DurableObjectNamespace;
  METER: DurableObjectNamespace;
  /** One ConnectDO per account: the connector's snapshot, suggestions and connections. */
  CONNECT: DurableObjectNamespace;
  DRY_RUN: string;
  TOKEN_SECRET: string;
  /**
   * Provisioning secret required to mint a pairing (POST /pair/new) and to
   * set a tier by hand (POST /admin/tier). Only the owner's machine ever
   * calls those; without this gate anyone could mint sessions or grant Plus.
   */
  PAIR_SECRET: string;
  /** Expo access token for push, when enhanced push security is on. Optional. */
  EXPO_PUSH_TOKEN?: string;
  /** The Firebase project whose ID tokens are accepted. */
  FIREBASE_PROJECT_ID: string;
  APPLE_BUNDLE_ID?: string;
  /**
   * Server-side model keys. Users never hold either. Google's Gemini API is
   * the configuration (GEMINI_API_KEY, from a billing-enabled AI Studio
   * project); OpenRouter is an optional alternate the routing can still
   * serve. Absent BOTH means /ai/generate is disabled (503), never that
   * requests fall back to an unauthenticated path.
   */
  GEMINI_API_KEY?: string;
  /** Skeypr Voice on ElevenLabs Agents: the key (secret) and the agent scripts/eleven-agent.mjs made. */
  ELEVENLABS_API_KEY?: string;
  ELEVENLABS_AGENT_ID?: string;
  /** Which voice engine a phone gets when it does not ask: gemini (default) or elevenlabs. */
  VOICE_ENGINE?: string;
  OPENROUTER_API_KEY?: string;
  /** Anthropic, for the agent behind the Add sheet (POST /ai/agent). Absent means 503 there, nothing else changes. */
  ANTHROPIC_API_KEY?: string;
  /** "true" once the app ships the signed approval: DELETE /me then needs it from an active phone. */
  ACCOUNT_DELETE_STEPUP?: string;
  /** Cost caps — see src/metering.ts. */
  FREE_DAILY_CAPTURES?: string;
  PLUS_DAILY_CAPTURES?: string;
  /** "true" while Skeypr is free: every account counts as Plus (src/metering.ts). */
  EVERYONE_PLUS?: string;
  /** Goals a free account may have the agent plan before Plus (src/goals.ts). */
  FREE_PLANNED_GOALS?: string;
  PLUS_DAILY_MICROUSD?: string;
  GLOBAL_DAILY_MICROUSD?: string;
  RATE_PER_MINUTE?: string;
  /**
   * App Store Server API (Skeypr Plus) — see src/billing.ts. Issuer and key
   * id are vars; the .p8 is a secret. Any missing → /billing/* is 503.
   */
  ASC_ISSUER_ID?: string;
  ASC_IAP_KEY_ID?: string;
  ASC_IAP_PRIVATE_KEY?: string;
  /**
   * The connector's sign-in page (src/oauth/): the Firebase web config as
   * JSON (public values), whether the Apple provider is enabled in Firebase
   * yet (the button is hidden until it is), and an optional issuer override.
   */
  FIREBASE_WEB_CONFIG?: string;
  FIREBASE_APPLE_ENABLED?: string;
  OAUTH_ISSUER?: string;
  /**
   * The audience every palm attestation is bound to. The Worker answers on
   * two hostnames (mcp.skeypr.com and workers.dev) and the app and the
   * connector do not use the same one, so the audience is pinned here
   * rather than read off whichever host a request arrived on. Unset → the
   * request's host, which is what a local `wrangler dev` wants.
   */
  AG9_AUDIENCE?: string;
  /** Point the AG9 client somewhere other than production (a staging rehearsal). */
  AG9_BASE_URL?: string;
  AG9_JWKS_URL?: string;
}

/** The one audience a palm attestation is asked for and checked against. */
export function attestationAudience(env: Pick<Env, 'AG9_AUDIENCE'>, request: Request): string {
  return env.AG9_AUDIENCE?.trim() || new URL(request.url).host;
}

function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get('Authorization') ?? '';
  return header.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
}

/**
 * Constant-time secret comparison. Both sides are hashed first so the compare
 * runs over fixed-length digests regardless of input length — a length
 * difference must not be observable through timing.
 */
async function secretMatches(presented: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(presented)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  const av = new Uint8Array(a);
  const bv = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < av.length; i++) diff |= av[i]! ^ bv[i]!;
  return diff === 0;
}

async function isOwner(request: Request, env: Env): Promise<boolean> {
  if (!env.PAIR_SECRET) return false;
  const presented = bearerToken(request);
  return !!presented && (await secretMatches(presented, env.PAIR_SECRET));
}

async function authenticate(request: Request, env: Env, nowMs: number): Promise<TokenPayload | null> {
  const token = bearerToken(request);
  if (!token) return null;
  return verifyToken(token, env.TOKEN_SECRET, nowMs);
}

/** The account behind an app request, or null. */
async function authenticateAccount(request: Request, env: Env, nowMs: number): Promise<FirebaseIdentity | null> {
  return verifyFirebaseIdToken(bearerToken(request), env.FIREBASE_PROJECT_ID, nowMs);
}

/** sessionPath -> [role required, scope required] */
const SESSION_ROUTES: Record<string, { role: 'desktop' | 'phone'; scope: string }> = {
  connect: { role: 'desktop', scope: 'relay:receive' },
  commands: { role: 'desktop', scope: 'relay:receive' },
  result: { role: 'desktop', scope: 'relay:result' },
  command: { role: 'phone', scope: 'relay:send' },
  results: { role: 'phone', scope: 'relay:read' },
};

/**
 * Mint a pairing. Gated on PAIR_SECRET: only the owner's desktop may create
 * sessions. Fails CLOSED — a missing secret disables the route rather than
 * leaving it open.
 */
async function handlePairNew(request: Request, env: Env, nowMs: number): Promise<Response> {
  if (!env.PAIR_SECRET) {
    return json({ error: 'pairing_disabled', detail: 'PAIR_SECRET is not configured' }, 503);
  }
  if (!(await isOwner(request, env))) return json({ error: 'unauthorized' }, 401);
  const { code, sessionId, expiresAt } = await createPairing(env.PAIRINGS, nowMs);
  const payload = buildTokenPayload(sessionId, 'desktop', nowMs);
  const desktopToken = await signToken(payload, env.TOKEN_SECRET);
  return json({
    code,
    sessionId,
    desktopToken,
    codeExpiresAt: expiresAt,
    tokenExpiresAt: payload.exp * 1000,
  });
}

async function handlePairClaim(request: Request, env: Env, nowMs: number): Promise<Response> {
  let body: { code?: string };
  try {
    body = (await request.json()) as { code?: string };
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }
  if (!body.code || typeof body.code !== 'string') {
    return json({ error: 'missing_code' }, 400);
  }
  const record = await claimPairing(env.PAIRINGS, body.code, nowMs);
  if (!record) return json({ error: 'invalid_or_expired_code' }, 404);

  const payload = buildTokenPayload(record.sessionId, 'phone', nowMs);
  const phoneToken = await signToken(payload, env.TOKEN_SECRET);
  return json({
    sessionId: record.sessionId,
    phoneToken,
    tokenExpiresAt: payload.exp * 1000,
  });
}

async function handleSession(
  request: Request,
  env: Env,
  sessionId: string,
  action: string,
  nowMs: number,
): Promise<Response> {
  const route = SESSION_ROUTES[action];
  if (!route) return json({ error: 'not_found' }, 404);

  const payload = await authenticate(request, env, nowMs);
  if (!payload) return json({ error: 'unauthorized' }, 401);
  if (payload.sessionId !== sessionId) return json({ error: 'wrong_session' }, 403);
  if (payload.role !== route.role || !hasScope(payload, route.scope)) {
    return json({ error: 'insufficient_scope' }, 403);
  }

  const stub = env.SESSION.get(env.SESSION.idFromName(sessionId));
  const url = new URL(request.url);
  const forwarded = new Request(`https://session.internal/${action}${url.search}`, request);
  forwarded.headers.set('X-Skeypr-Role', payload.role);
  return stub.fetch(forwarded);
}

async function handleSnapshot(request: Request, env: Env, nowMs: number): Promise<Response> {
  const payload = await authenticate(request, env, nowMs);
  if (!payload || payload.role !== 'phone') return json({ error: 'unauthorized' }, 401);

  let snapshot: Partial<AppSnapshot>;
  try {
    snapshot = (await request.json()) as Partial<AppSnapshot>;
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }
  // Snapshots are keyed by the relay session (the digest engine predates accounts).
  const account = payload.sessionId;
  const stored: AppSnapshot = {
    account,
    expoPushToken: typeof snapshot.expoPushToken === 'string' ? snapshot.expoPushToken : undefined,
    capturedAt: nowMs,
    events: Array.isArray(snapshot.events) ? snapshot.events : [],
    reminders: Array.isArray(snapshot.reminders) ? snapshot.reminders : [],
    followUps: Array.isArray(snapshot.followUps) ? snapshot.followUps : [],
  };
  await env.PAIRINGS.put(`${SNAPSHOT_PREFIX}${account}`, JSON.stringify(stored));
  return json({ ok: true, account });
}

// --- managed model proxy -----------------------------------------------------

const meterNs = (env: Env): MeterNamespace => env.METER as unknown as MeterNamespace;

/**
 * Metered completion. Order is deliberate:
 *   verify the account → refuse if no key → validate the body (before
 *   spending anything) → reserve on the account → reserve on the global
 *   switch → call the model → settle both with the real cost.
 * A provider failure releases both reservations: it is never the user's
 * quota to pay for, and a dead provider must not drain the kill switch.
 */
/**
 * One turn of the agent behind the Add sheet. Same account auth and the same
 * meter as /ai/generate; the app runs the tool loop and posts every turn here.
 */
async function handleAiAgent(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  if (!env.ANTHROPIC_API_KEY) return json({ error: 'ai_disabled', detail: 'no agent key configured' }, 503);

  let parsed;
  try {
    parsed = parseAgentRequest(await request.json());
  } catch (error) {
    const message = error instanceof BadRequestError ? error.message : 'invalid_json';
    return json({ error: 'bad_request', detail: message }, 400);
  }

  const ns = meterNs(env);
  const account = meterNameFor(who.uid);
  const estimate = reserveMicroUsd(AGENT_MODEL, agentPromptChars(parsed), parsed.maxOutputTokens);
  const mine = await meter.reserve(ns, account, estimate);
  if (!mine.ok) {
    if (mine.reason === 'rate_limited') {
      return json(
        { error: 'rate_limited', retryAfterSec: mine.retryAfterSec ?? 60, allowance: mine.allowance },
        429,
        { 'retry-after': String(mine.retryAfterSec ?? 60) },
      );
    }
    return json({ error: 'daily_cap', reason: mine.reason, allowance: mine.allowance, upgradeable: mine.allowance.tier === 'free' }, 429);
  }
  const everyone = await meter.reserve(ns, GLOBAL_METER, estimate, true);
  if (!everyone.ok) {
    await meter.release(ns, account, mine.reservationId);
    return json({ error: 'ai_paused', resetsAt: everyone.allowance.resetsAt, allowance: mine.allowance }, 503);
  }

  let result;
  try {
    result = await callAnthropic(parsed, env.ANTHROPIC_API_KEY);
  } catch (error) {
    await Promise.all([meter.release(ns, account, mine.reservationId), meter.release(ns, GLOBAL_METER, everyone.reservationId)]);
    if (error instanceof UpstreamError) return json({ error: 'model_error', detail: error.message }, clientStatusForUpstream(error.status));
    if (error instanceof BadRequestError) return json({ error: 'empty_completion', detail: error.message }, 502);
    return json({ error: 'model_error' }, 502);
  }

  const microUsd = costMicroUsd(AGENT_MODEL, { promptTokens: result.promptTokens, outputTokens: result.outputTokens }, agentChars(parsed, result));
  const [settled] = await Promise.all([
    meter.settle(ns, account, mine.reservationId, microUsd),
    meter.settle(ns, GLOBAL_METER, everyone.reservationId, microUsd),
  ]);
  return json({
    content: result.content,
    stopReason: result.stopReason,
    model: AGENT_MODEL,
    usage: { promptTokens: result.promptTokens, outputTokens: result.outputTokens, microUsd },
    allowance: settled.allowance,
  });
}

/**
 * One Skeypr Voice session (src/live.ts). Same account and the same meter as
 * the agent; a whole session is charged up front because the audio goes
 * phone to Google and never through here. A token Google refuses to mint is
 * never the person's to pay for.
 */
type VoiceEngine = 'gemini' | 'elevenlabs';

function voiceEngines(env: Env): VoiceEngine[] {
  const out: VoiceEngine[] = [];
  if (env.GEMINI_API_KEY) out.push('gemini');
  if (env.ELEVENLABS_API_KEY && env.ELEVENLABS_AGENT_ID) out.push('elevenlabs');
  return out;
}

/**
 * Hand back what ElevenLabs sessions did not use, once each. Runs at the end
 * of a call (the phone's POST /ai/live/end) and again before the next one
 * starts, so a phone that dies mid call is still billed only for real use.
 */
async function closeOpenVoice(
  env: Env,
  account: string,
  nowMs: number,
  fetchImpl: typeof fetch,
  only?: { id: string; conversationId?: string },
): Promise<{ closed: number; pending: number }> {
  if (!env.ELEVENLABS_API_KEY || !env.ELEVENLABS_AGENT_ID) return { closed: 0, pending: 0 };
  const ns = meterNs(env);
  const { voice } = await meter.voicePending(ns, account);
  let closed = 0;
  let pending = 0;
  for (const open of voice.filter((v) => !only || v.id === only.id).slice(-3)) {
    const conversationId = open.conversationId ?? only?.conversationId;
    if (!conversationId) {
      pending += 1;
      continue;
    }
    const cost = await elevenConversationCost(env.ELEVENLABS_API_KEY, env.ELEVENLABS_AGENT_ID, conversationId, open.at, fetchImpl).catch(
      () => ({ state: 'pending' }) as const,
    );
    if (cost.state === 'pending') {
      pending += 1;
      continue;
    }
    // An id that is not ours, or not this agent's, keeps the full charge.
    const actual = cost.state === 'final' ? cost.microUsd : open.charged;
    await Promise.all([meter.voiceClose(ns, account, open.id, actual), meter.voiceClose(ns, GLOBAL_METER, open.id, actual)]);
    closed += 1;
  }
  return { closed, pending };
}

export async function handleAiLive(request: Request, env: Env, nowMs: number, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = (await request.json().catch(() => ({}))) as { engine?: unknown };
  const engines = voiceEngines(env);
  if (engines.length === 0) return json({ error: 'ai_disabled', detail: 'no voice key configured' }, 503);
  const asked = body.engine === 'gemini' || body.engine === 'elevenlabs' ? body.engine : null;
  if (asked && !engines.includes(asked)) return json({ error: 'ai_disabled', detail: `${asked} voice is not configured` }, 503);
  const fallback = env.VOICE_ENGINE === 'elevenlabs' || env.VOICE_ENGINE === 'gemini' ? env.VOICE_ENGINE : 'gemini';
  const engine: VoiceEngine = asked ?? (engines.includes(fallback) ? fallback : engines[0]!);
  const charge = engine === 'elevenlabs' ? ELEVEN_SESSION_MICROUSD : LIVE_SESSION_MICROUSD;

  const ns = meterNs(env);
  const account = meterNameFor(who.uid);
  // Earlier calls refund first, so their unused time counts toward this one.
  await closeOpenVoice(env, account, nowMs, fetchImpl).catch(() => undefined);
  const mine = await meter.reserve(ns, account, charge);
  if (!mine.ok) {
    if (mine.reason === 'rate_limited') {
      return json(
        { error: 'rate_limited', retryAfterSec: mine.retryAfterSec ?? 60, allowance: mine.allowance },
        429,
        { 'retry-after': String(mine.retryAfterSec ?? 60) },
      );
    }
    return json({ error: 'daily_cap', reason: mine.reason, allowance: mine.allowance, upgradeable: mine.allowance.tier === 'free' }, 429);
  }
  const everyone = await meter.reserve(ns, GLOBAL_METER, charge, true);
  if (!everyone.ok) {
    await meter.release(ns, account, mine.reservationId);
    return json({ error: 'ai_paused', resetsAt: everyone.allowance.resetsAt, allowance: mine.allowance }, 503);
  }

  let ticket: Record<string, unknown>;
  let conversationId: string | null = null;
  try {
    if (engine === 'elevenlabs') {
      const t = await mintElevenTicket(env.ELEVENLABS_API_KEY!, env.ELEVENLABS_AGENT_ID!, nowMs, fetchImpl);
      conversationId = t.conversationId;
      ticket = { ...t };
    } else {
      ticket = { engine: 'gemini', ...(await mintLiveTicket(env.GEMINI_API_KEY!, nowMs, fetchImpl)) };
    }
  } catch (error) {
    await Promise.all([meter.release(ns, account, mine.reservationId), meter.release(ns, GLOBAL_METER, everyone.reservationId)]);
    if (error instanceof UpstreamError) return json({ error: 'model_error', detail: error.message }, clientStatusForUpstream(error.status));
    return json({ error: 'model_error' }, 502);
  }
  const sessionId = crypto.randomUUID();
  const [settled] = await Promise.all([
    meter.settle(ns, account, mine.reservationId, charge),
    meter.settle(ns, GLOBAL_METER, everyone.reservationId, charge),
  ]);
  if (engine === 'elevenlabs') {
    await Promise.all([
      meter.voiceOpen(ns, account, sessionId, charge, conversationId ?? undefined),
      meter.voiceOpen(ns, GLOBAL_METER, sessionId, charge, conversationId ?? undefined),
    ]);
  }
  return json({ ...ticket, sessionId, usage: { microUsd: charge }, allowance: settled.allowance });
}

/** The phone hung up: bill the real minutes if ElevenLabs has them yet. */
export async function handleAiLiveEnd(request: Request, env: Env, nowMs: number, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = (await request.json().catch(() => ({}))) as { sessionId?: unknown; conversationId?: unknown };
  const id = typeof body.sessionId === 'string' ? body.sessionId.slice(0, 64) : '';
  if (!id) return json({ error: 'bad_request', detail: 'sessionId' }, 400);
  const conversationId = typeof body.conversationId === 'string' && /^[A-Za-z0-9_-]{4,128}$/.test(body.conversationId) ? body.conversationId : undefined;
  const out = await closeOpenVoice(env, meterNameFor(who.uid), nowMs, fetchImpl, { id, ...(conversationId ? { conversationId } : {}) });
  return json({ ok: true, ...out });
}

async function handleAiGenerate(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);

  const providerKeys = { gemini: env.GEMINI_API_KEY, openrouter: env.OPENROUTER_API_KEY };
  if (availableProviders(providerKeys).length === 0) {
    // Fail closed and say so — never silently degrade to something unmetered.
    return json({ error: 'ai_disabled', detail: 'no model key configured' }, 503);
  }

  let parsed;
  try {
    parsed = parseGenerateRequest(await request.json());
  } catch (error) {
    const message = error instanceof BadRequestError ? error.message : 'invalid_json';
    return json({ error: 'bad_request', detail: message }, 400);
  }

  const ns = meterNs(env);
  const account = meterNameFor(who.uid);

  const mine = await meter.reserve(ns, account, RESERVE_MICROUSD);
  if (!mine.ok) {
    if (mine.reason === 'rate_limited') {
      return json(
        { error: 'rate_limited', retryAfterSec: mine.retryAfterSec ?? 60, allowance: mine.allowance },
        429,
        { 'retry-after': String(mine.retryAfterSec ?? 60) },
      );
    }
    return json(
      {
        error: 'daily_cap',
        reason: mine.reason,
        tier: mine.allowance.tier,
        used: mine.allowance.used,
        limit: mine.allowance.limit,
        resetsAt: mine.allowance.resetsAt,
        upgradeable: mine.allowance.tier === 'free',
        allowance: mine.allowance,
      },
      429,
    );
  }

  const everyone = await meter.reserve(ns, GLOBAL_METER, RESERVE_MICROUSD, true);
  if (!everyone.ok) {
    await meter.release(ns, account, mine.reservationId);
    return json({ error: 'ai_paused', resetsAt: everyone.allowance.resetsAt, allowance: mine.allowance }, 503);
  }

  let result;
  try {
    result = await callModel(parsed, providerKeys);
  } catch (error) {
    await Promise.all([
      meter.release(ns, account, mine.reservationId),
      meter.release(ns, GLOBAL_METER, everyone.reservationId),
    ]);
    if (error instanceof UpstreamError) {
      return json({ error: 'model_error', detail: error.message }, clientStatusForUpstream(error.status));
    }
    if (error instanceof BadRequestError) {
      return json({ error: 'empty_completion', detail: error.message }, 502);
    }
    return json({ error: 'model_error' }, 502);
  }

  const promptChars = (parsed.system?.length ?? 0) + parsed.messages.reduce((n, m) => n + m.content.length, 0);
  const microUsd = costMicroUsd(
    result.servedBy,
    { promptTokens: result.promptTokens, outputTokens: result.outputTokens, thoughtTokens: result.thoughtTokens },
    { promptChars, outputChars: result.text.length },
  );
  const [settled] = await Promise.all([
    meter.settle(ns, account, mine.reservationId, microUsd),
    meter.settle(ns, GLOBAL_METER, everyone.reservationId, microUsd),
  ]);

  return json({
    text: result.text,
    model: parsed.model,
    // Which route actually answered. Differs from `model` when a fallback
    // took over, so a client (and the logs) can see a silent degradation.
    servedBy: result.servedBy,
    attempts: result.attempts,
    usage: {
      promptTokens: result.promptTokens,
      outputTokens: result.outputTokens,
      thoughtTokens: result.thoughtTokens,
      microUsd,
    },
    allowance: settled.allowance,
  });
}

/** Tier, allowance and the StoreKit account token for the caller. */
async function handleMe(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const ns = meterNs(env);
  const [status, applied] = await Promise.all([
    meter.status(ns, meterNameFor(who.uid)),
    applications.get(ns, who.uid),
  ]);
  const caps = capsFromEnv(env as unknown as Record<string, string | undefined>);
  const application = applied.application
    ? { status: applied.application.status, at: applied.application.at }
    : null;
  return json({
    application,
    uid: who.uid,
    tier: status.allowance.tier,
    until: status.tierUntil,
    productId: status.productId,
    appAccountToken: await appAccountTokenFor(who.uid),
    usage: status.allowance,
    caps: { free: caps.freeDailyCaptures, plus: caps.plusDailyCaptures },
    goals: status.goals,
  });
}

/**
 * The free goal taste: before the agent saves a plan under a goal, the app
 * asks here. 200 means go ahead (Plus, a goal already claimed, or the taste
 * spent on this one now); 402 plus_required means the paywall. The count is
 * per account on the relay, so a reinstall cannot reset it.
 */
async function handleGoalClaim(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = (await readJson<{ goalId?: unknown }>(request)) ?? {};
  const goalId = typeof body.goalId === 'string' ? body.goalId : '';
  if (!GOAL_ID_RE.test(goalId)) return json({ error: 'bad_request', detail: 'goalId' }, 400);
  const reply = await meter.claimGoal(meterNs(env), meterNameFor(who.uid), goalId);
  if (reply.ok) return json({ ok: true, tier: reply.tier, goals: reply.goals });
  return json({ error: 'plus_required', tier: reply.tier, goals: reply.goals }, 402);
}

/**
 * Everything the relay holds about an account, gone: the meter (tier, counts,
 * spend), the billing mappings, the connector's snapshot and suggestions, and
 * every assistant that was connected to it. Part of in-app account deletion;
 * the app calls this first, then removes its Firestore data and the Firebase
 * user.
 *
 * The same sign-in works again afterwards until the app deletes that user, so
 * this is not a way out of anything: it takes a sign-in from the last five
 * minutes (the app re-authenticates first, for its own reasons), today's spend
 * survives, and the account stays marked as having had a phone. With
 * ACCOUNT_DELETE_STEPUP on, an account with an active phone also needs that
 * phone's signed approval (policy subject account=delete). A person who lost
 * the phone resets the phones, which takes the same fresh sign-in, then deletes.
 */
async function handleMeDelete(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  if (!who.authTime || nowMs - who.authTime > FRESH_AUTH_MS) {
    return json({ error: 'fresh_sign_in_required', detail: 'Sign in again, then retry within five minutes.' }, 403);
  }
  if (env.ACCOUNT_DELETE_STEPUP === 'true') {
    const body = (await readJson<{ stepUpId?: unknown }>(request)) ?? {};
    const allowed = await connect.authorizePurge(connectNs(env), who.uid, typeof body.stepUpId === 'string' ? body.stepUpId : undefined);
    if (allowed.status !== 200) return json(allowed.body, allowed.status);
  }
  const ns = meterNs(env);
  const [status, record] = await Promise.all([meter.status(ns, meterNameFor(who.uid)), readBillingRecord(env, who.uid)]);
  const otids = new Set([status.originalTransactionId, record?.originalTransactionId].filter((x): x is string => !!x));
  await Promise.all([...otids].map((otid) => env.PAIRINGS.delete(OTID_KEY(otid))));
  await env.PAIRINGS.delete(UID_KEY(who.uid));
  await meter.purge(ns, meterNameFor(who.uid));
  await applications.remove(ns, who.uid);
  // Purge returns the families so their tokens die with the account, not just
  // the list that displayed them.
  const purged = await connect.purge(connectNs(env), who.uid);
  await Promise.all((purged.body.families ?? []).map((family) => revokeFamily(env.PAIRINGS, family, nowMs)));
  await env.PAIRINGS.delete(`${CONNECT_INDEX_PREFIX}${who.uid}`);
  return new Response(null, { status: 204 });
}

// --- the connector: snapshots, suggestions, connected assistants -------------

const connectNs = (env: Env): ConnectNamespace => env.CONNECT as unknown as ConnectNamespace;

/** The app uploads the next two weeks so a connected assistant can read them. */
async function handleSnapshotPut(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }
  // The snapshot may be the body itself or wrapped in { snapshot }, because
  // both readings of "PUT the snapshot" are obvious and neither is wrong.
  const snapshot =
    body && typeof body === 'object' && 'snapshot' in (body as Record<string, unknown>) ? (body as Record<string, unknown>).snapshot : body;
  const reply = await connect.putSnapshot(connectNs(env), who.uid, snapshot);
  return json(reply.body, reply.status);
}

/** The app shares the people an assistant may see. Same consent as the week; refused when nothing could read them. */
async function handleContactsPut(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = await readJson<Record<string, unknown>>(request);
  if (!body) return json({ error: 'invalid_json' }, 400);
  const contacts = 'contacts' in body ? body.contacts : body;
  const reply = await connect.putContacts(connectNs(env), who.uid, contacts);
  return json(reply.body, reply.status);
}

/** The app shares the call notes an assistant may read (notes scope). Refused when nothing could read them. */
async function handleNotesPut(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = await readJson<Record<string, unknown>>(request);
  if (!body) return json({ error: 'invalid_json' }, 400);
  const notes = 'notes' in body ? body.notes : body;
  const reply = await connect.putNotes(connectNs(env), who.uid, notes);
  return json(reply.body, reply.status);
}

/**
 * The person's directions to their assistants, written by the Skeypr agent on
 * the phone. Only the account can write them; an agent token never reaches
 * this route, which is what makes "it cannot take directions from agents" true.
 */
async function handleDirectionsPut(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = await readJson<Record<string, unknown>>(request);
  if (!body || typeof body.text !== 'string') return json({ error: 'invalid_request', detail: 'text is required' }, 400);
  const reply = await connect.putDirections(connectNs(env), who.uid, body.text);
  return json(reply.body, reply.status);
}

async function handleDirectionsRemove(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const reply = await connect.putDirections(connectNs(env), who.uid, '');
  return json(reply.body, reply.status);
}

async function handleNotesRemove(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const reply = await connect.removeNotes(connectNs(env), who.uid);
  return json(reply.body, reply.status);
}

async function handleContactsRemove(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const reply = await connect.removeContacts(connectNs(env), who.uid);
  return json(reply.body, reply.status);
}

/** What the app shows: pending suggestions, connected assistants, recent activity. */
async function handleConnectState(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const reply = await connect.state(connectNs(env), who.uid);
  return json(reply.body, reply.status);
}

/** The person confirmed or dismissed a suggestion in the app. */
async function handleProposalResolve(request: Request, env: Env, id: string, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  let body: { outcome?: unknown; objectId?: unknown; stepUpId?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }
  const outcome = body.outcome === 'applied' ? 'applied' : body.outcome === 'dismissed' ? 'dismissed' : null;
  if (!outcome) return json({ error: 'invalid_outcome' }, 400);
  const reply = await connect.resolveProposal(
    connectNs(env),
    who.uid,
    id,
    outcome,
    typeof body.objectId === 'string' ? body.objectId : undefined,
    typeof body.stepUpId === 'string' ? body.stepUpId : undefined,
  );
  return json(reply.body, reply.status);
}

/** The person approved (signed) or denied (device proof) an assistant waiting to connect. */
async function handleConnectRequestDecision(request: Request, env: Env, id: string, action: 'approve' | 'deny', nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = (await readJson<{ stepUpId?: unknown; proof?: unknown }>(request)) ?? {};
  const reply =
    action === 'approve'
      ? await connect.approveConnectRequest(connectNs(env), who.uid, id, typeof body.stepUpId === 'string' ? body.stepUpId : undefined)
      : await connect.denyConnectRequest(connectNs(env), who.uid, id, body.proof);
  return json(reply.body, reply.status);
}

/** Disconnect one assistant: it disappears from the list and its tokens die. */
async function handleConnectionRemove(request: Request, env: Env, family: string, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const reply = await connect.removeConnection(connectNs(env), who.uid, family);
  if (reply.status !== 200) return json(reply.body, reply.status);
  await revokeFamily(env.PAIRINGS, family, nowMs);
  return json({ ok: true });
}

/** AG9 is reached with the platform fetch; tests stub it. */
const ag9Fetch: Fetch = (input, init) => fetch(input, init);

/**
 * The second half of prove_identity. The pure tool checked the nonce and the
 * shape; this checks the signature itself, asks AG9 what it knows about the
 * key, and writes the answer on the connection's passport. The assistant is
 * told exactly what the person will see.
 */
async function proveIdentity(
  env: Env,
  agent: { uid: string; family: string },
  challenge: ReturnType<typeof parseChallenge> extends infer R ? (R extends { ok: true; challenge: infer C } ? C : never) : never,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  if (!(await verifyEd25519(challenge.publicKey, challenge.message, challenge.signature))) {
    await connect.setAgentIdentity(connectNs(env), agent.uid, agent.family, {
      deviceId: challenge.deviceId,
      publicKey: challenge.publicKey,
      signatureValid: false,
      registered: false,
      verified: false,
    });
    return { ok: false, error: 'The signature does not verify against that public key. Sign the exact challenge string with the matching Ed25519 private key and call identity_challenge again for a fresh one.' };
  }
  let standing;
  try {
    standing = await lookupAgent(challenge, ag9Fetch);
  } catch (e) {
    // Fail closed: no badge without AG9's word. The nonce is already spent.
    console.log(`[kya] AG9 unreachable: ${e instanceof Ag9Unavailable ? e.message : String(e)}`);
    return { ok: false, error: 'Skeypr could not reach KYA (VeryAI) to check the key. Nothing was recorded; call identity_challenge again in a minute.' };
  }
  await connect.setAgentIdentity(connectNs(env), agent.uid, agent.family, {
    deviceId: challenge.deviceId,
    publicKey: challenge.publicKey,
    signatureValid: standing.signatureValid,
    registered: standing.registered,
    verified: standing.verified,
    ...(standing.humanId ? { humanId: standing.humanId } : {}),
  });
  if (standing.verified) return { ok: true, text: 'Verified. KYA (VeryAI) confirms this key is registered under a palm-verified human; Skeypr shows the person a verified badge on your passport.' };
  if (standing.registered) return { ok: true, text: 'Your key is registered with KYA but its owner is not in good standing with Very. Skeypr shows the person "registered, not verified". Have your owner sort that out in the Very app.' };
  return {
    ok: true,
    text: 'Your key checks out, but KYA (VeryAI) does not know it. Skeypr shows the person "holds a key, not registered". To be verified, register the key with KYA (POST https://api.very.org/kya/v1/registrations, spec at https://api.very.org/kya/openapi.yaml) and have your human owner complete the palm approval in the Very app, then call identity_challenge and prove_identity again.',
  };
}

const CONNECT_INDEX_PREFIX = 'connect:idx:';

async function handlePauseAll(request: Request, env: Env, on: boolean, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const reply = on ? await connect.pauseAll(connectNs(env), who.uid) : await connect.resumeAll(connectNs(env), who.uid);
  return json(reply.body, reply.status);
}

/** Every assistant goes, tokens included. The log, the phones and the palm stay. */
async function handleDisconnectAll(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = (await readJson<{ confirm?: unknown }>(request)) ?? {};
  if (body.confirm !== true) return json({ error: 'confirm_required', detail: 'Send { confirm: true }.' }, 400);
  const reply = await connect.disconnectAll(connectNs(env), who.uid);
  if (reply.status !== 200) return json(reply.body, reply.status);
  for (const family of reply.body.families ?? []) await revokeFamily(env.PAIRINGS, family, nowMs);
  await env.PAIRINGS.delete(`${CONNECT_INDEX_PREFIX}${who.uid}`);
  return json({ ok: true, disconnected: reply.body.families?.length ?? 0 });
}

/** Everything the person is entitled to carry away, as a file. */
async function handleExport(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const reply = await connect.exportAll(connectNs(env), who.uid);
  if (reply.status !== 200) return json(reply.body, reply.status);
  const day = new Date(nowMs).toISOString().slice(0, 10);
  return new Response(JSON.stringify(reply.body, null, 2), {
    status: 200,
    headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="skeypr-assistants-${day}.json"` },
  });
}

/** One assistant's own log, newest first. */
async function handleConnectionActivity(request: Request, env: Env, family: string, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const reply = await connect.state(connectNs(env), who.uid, family);
  if (reply.status !== 200) return json(reply.body, reply.status);
  const connection = reply.body.connections.find((c) => c.family === family) ?? null;
  if (!connection) return json({ error: 'not_found' }, 404);
  return json({ connection, activity: reply.body.activity });
}

/** Pause/resume or narrow/widen one assistant. Widening is a signed approval (428 approval_required until it is). */
async function handleConnectionUpdate(request: Request, env: Env, family: string, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  let body: { paused?: unknown; allowed?: unknown; stepUpId?: unknown; renew?: unknown; dailyBudget?: unknown; quietHours?: unknown; verifiedOnly?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }
  const patch: {
    paused?: boolean;
    allowed?: 'read' | 'suggest' | Partial<Record<Resource, Level>>;
    stepUpId?: string;
    renew?: true;
    dailyBudget?: number;
    quietHours?: { from: string; to: string; tz: string } | null;
    verifiedOnly?: boolean;
  } = {};
  if (typeof body.paused === 'boolean') patch.paused = body.paused;
  if (body.renew === true) patch.renew = true;
  if (typeof body.dailyBudget === 'number') patch.dailyBudget = body.dailyBudget;
  if (body.quietHours === null) patch.quietHours = null;
  else if (body.quietHours && typeof body.quietHours === 'object') patch.quietHours = body.quietHours as { from: string; to: string; tz: string };
  if (typeof body.verifiedOnly === 'boolean') patch.verifiedOnly = body.verifiedOnly;
  if (body.allowed === 'read' || body.allowed === 'suggest') patch.allowed = body.allowed;
  else if (body.allowed && typeof body.allowed === 'object') {
    const map: Partial<Record<Resource, Level>> = {};
    for (const r of ['calendar', 'contacts', 'notes'] as const) {
      const v = (body.allowed as Record<string, unknown>)[r];
      if (v === 'off' || v === 'read' || v === 'suggest') map[r] = v;
    }
    if (Object.keys(map).length) patch.allowed = map;
  }
  if (typeof body.stepUpId === 'string') patch.stepUpId = body.stepUpId;
  if (Object.keys(patch).filter((k) => k !== 'stepUpId').length === 0) {
    return json({ error: 'invalid_request', detail: 'paused, allowed ({ calendar?, contacts?, notes? }), renew, dailyBudget, quietHours or verifiedOnly' }, 400);
  }
  const reply = await connect.updateConnection(connectNs(env), who.uid, family, patch);
  return json(reply.body, reply.status);
}

/** A devices reset or an account delete needs a sign-in this recent. */
const FRESH_AUTH_MS = 5 * 60 * 1000;
const DEVICE_ID = /^[A-Za-z0-9._:-]{3,128}$/;

async function readJson<T>(request: Request): Promise<T | null> {
  try {
    return (await request.json()) as T;
  } catch {
    return null;
  }
}

/**
 * The person binds their own key to their palm. The phone made the key and
 * signed AG9's registration challenge; the relay forwards it, keeps the
 * public half and the session, and returns the URL the person opens to scan.
 */
async function handleIdentityStart(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = await readJson<unknown>(request);
  if (body === null) return json({ error: 'invalid_json' }, 400);
  const parsed = parseChallenge(body, nowMs);
  if (!parsed.ok) return json({ error: 'invalid_challenge', detail: parsed.error }, 400);
  const kid = await kidOf(parsed.challenge.publicKey);
  if (parsed.challenge.message !== registrationMessage(parsed.challenge.deviceId, kid, parsed.challenge.timestamp)) {
    return json({ error: 'invalid_challenge', detail: 'message must be kya-register:v1:<deviceId>:<kid>:<timestamp>, the kid being the RFC 7638 thumbprint of the key and the timestamp the one sent' }, 400);
  }
  if (!(await verifyEd25519(parsed.challenge.publicKey, parsed.challenge.message, parsed.challenge.signature))) {
    return json({ error: 'invalid_challenge', detail: 'signature does not verify' }, 400);
  }
  const existing = await connect.ownerIdentity(connectNs(env), who.uid);
  if (existing.body.identity?.status === 'verified') return json({ error: 'already_verified' }, 409);
  let start;
  try {
    start = await registerInit(parsed.challenge, ag9Fetch);
  } catch (e) {
    console.log(`[kya] AG9 unreachable on register: ${String(e)}`);
    return json({ error: 'ag9_unavailable' }, 503);
  }
  if (!start.ok) {
    if (start.error === 'already_registered') {
      // The key is known to AG9 already (a retry after a finished scan):
      // record it and let the status poll settle whether it is verified.
      await connect.putOwnerIdentity(connectNs(env), who.uid, { deviceId: parsed.challenge.deviceId, publicKey: parsed.challenge.publicKey });
      return json({ ok: true, status: 'pending', registrationUrl: null, alreadyRegistered: true });
    }
    return json({ error: 'ag9_rejected', detail: start.detail }, 502);
  }
  const put = await connect.putOwnerIdentity(connectNs(env), who.uid, {
    deviceId: parsed.challenge.deviceId,
    publicKey: parsed.challenge.publicKey,
    sessionId: start.start.sessionId,
  });
  if (put.status !== 200) return json(put.body, put.status);
  return json({ ok: true, status: 'pending', registrationUrl: start.start.registrationUrl, qrUrl: start.start.qrUrl, expiresAt: start.start.expiresAt });
}

/** Where the person's palm binding stands. Polls AG9 while it is pending. */
async function handleIdentityStatus(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const current = (await connect.ownerIdentity(connectNs(env), who.uid)).body.identity;
  if (!current) return json({ identity: null });
  const publicView = (id: typeof current) => ({
    deviceId: id.deviceId,
    status: id.status,
    createdAt: id.createdAt,
    verifiedAt: id.verifiedAt ?? null,
    palmFor: id.palmFor,
    removalAt: id.removalAt ?? null,
  });
  if (current.status !== 'pending') return json({ identity: publicView(current) });
  try {
    // The session says whether the scan is still possible; the device lookup
    // says whether it happened. The key's possession was proven when the
    // binding started (the phone signed AG9's registration challenge and we
    // checked it), so no signature is sent here — the lookup is a plain
    // question about a device id. It also covers a key AG9 already knew.
    let dead: 'expired' | 'failed' | null = null;
    if (current.sessionId) {
      const s = await registerStatus(current.sessionId, ag9Fetch);
      if (s.status === 'expired' || s.status === 'failed') dead = s.status;
      if (s.status === 'failed') console.log(`[kya] registration failed: ${s.failureReason ?? 'no reason given'}`);
    }
    const standing = await deviceStanding(current.deviceId, ag9Fetch);
    if (standing.verified && !standing.humanId) {
      // Verified with nobody named is not something to bind a palm to.
      console.log('[kya] AG9 says verified but named no human; leaving the binding pending');
    }
    if (standing.verified && standing.humanId) {
      const set = await connect.setOwnerIdentityStatus(connectNs(env), who.uid, 'verified', standing.humanId);
      return json({ identity: set.body.identity ? publicView(set.body.identity) : publicView({ ...current, status: 'verified' }) });
    }
    if (dead) {
      const set = await connect.setOwnerIdentityStatus(connectNs(env), who.uid, dead);
      return json({ identity: set.body.identity ? publicView(set.body.identity) : publicView({ ...current, status: dead }) });
    }
  } catch (e) {
    // Said, not swallowed: the app shows "could not reach the palm service"
    // instead of a spinner that never ends.
    console.log(`[kya] AG9 unreachable on status: ${String(e)}`);
    return json({ identity: publicView(current), ag9: 'unreachable' });
  }
  return json({ identity: publicView(current) });
}

/** Which actions ask for the palm on top of Face ID. Turning one off is a signed (and, while verified, scanned) decision. */
async function handleIdentityPolicy(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = await readJson<{ palmFor?: unknown; stepUpId?: unknown }>(request);
  if (!body) return json({ error: 'invalid_json' }, 400);
  const p = body.palmFor && typeof body.palmFor === 'object' ? (body.palmFor as Record<string, unknown>) : {};
  const reply = await connect.setPalmPolicy(
    connectNs(env),
    who.uid,
    {
      ...(typeof p.widen === 'boolean' ? { widen: p.widen } : {}),
      ...(typeof p.connect === 'boolean' ? { connect: p.connect } : {}),
      ...(typeof p.delete === 'boolean' ? { delete: p.delete } : {}),
    },
    typeof body.stepUpId === 'string' ? body.stepUpId : undefined,
  );
  return json(reply.body, reply.status);
}

/** Remove the palm. Verified → needs the signed step-up (subject palm=remove); if AG9 is down the removal is scheduled instead. */
async function handleIdentityRemove(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = (await readJson<{ stepUpId?: unknown; schedule?: unknown }>(request)) ?? {};
  if (body.schedule === true) {
    const scheduled = await connect.scheduleIdentityRemoval(connectNs(env), who.uid);
    return json(scheduled.body, scheduled.status);
  }
  const reply = await connect.removeOwnerIdentity(connectNs(env), who.uid, typeof body.stepUpId === 'string' ? body.stepUpId : undefined);
  return json(reply.body, reply.status);
}

async function handleIdentityCancelRemoval(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = await readJson<{ proof?: unknown }>(request);
  if (!body) return json({ error: 'invalid_json' }, 400);
  const reply = await connect.cancelIdentityRemoval(connectNs(env), who.uid, body.proof);
  return json(reply.body, reply.status);
}

/** The person's switches: approve new assistants / approve deletions. Off needs a signed policy step-up. */
async function handleGates(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = await readJson<{ connect?: unknown; delete?: unknown; stepUpId?: unknown }>(request);
  if (!body) return json({ error: 'invalid_json' }, 400);
  const reply = await connect.setGates(connectNs(env), who.uid, {
    ...(typeof body.connect === 'boolean' ? { connect: body.connect } : {}),
    ...(typeof body.delete === 'boolean' ? { delete: body.delete } : {}),
    ...(typeof body.stepUpId === 'string' ? { stepUpId: body.stepUpId } : {}),
  });
  return json(reply.body, reply.status);
}

/** A phone registers its key: the first is trusted now, the rest wait a day or get vouched for. */
async function handleDeviceRegister(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = await readJson<{ deviceId?: unknown; publicKey?: unknown; name?: unknown; proof?: unknown }>(request);
  if (!body) return json({ error: 'invalid_json' }, 400);
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId : '';
  const publicKey = typeof body.publicKey === 'string' ? body.publicKey : '';
  if (!DEVICE_ID.test(deviceId) || !/^[A-Za-z0-9+/]+={0,2}$/.test(publicKey) || publicKey.length !== 60) {
    return json({ error: 'invalid_request', detail: 'deviceId and an Ed25519 publicKey (base64 DER SPKI) are required' }, 400);
  }
  const reply = await connect.registerDevice(connectNs(env), who.uid, { deviceId, publicKey, name: typeof body.name === 'string' ? body.name : '' }, body.proof);
  return json(reply.body, reply.status);
}

/** This phone's push token, with a device proof so a stolen sign-in cannot point pushes elsewhere. */
async function handlePushRegister(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = await readJson<{ token?: unknown; proof?: unknown }>(request);
  if (!body) return json({ error: 'invalid_json' }, 400);
  const reply = await connect.registerPush(connectNs(env), who.uid, String(body.token ?? ''), body.proof);
  return json(reply.body, reply.status);
}

async function handlePushRemove(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = (await readJson<{ proof?: unknown }>(request)) ?? {};
  const reply = await connect.removePush(connectNs(env), who.uid, body.proof);
  return json(reply.body, reply.status);
}

async function handleDeviceAction(request: Request, env: Env, deviceId: string, action: 'approve' | 'deny', nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = (await readJson<{ stepUpId?: unknown; proof?: unknown }>(request)) ?? {};
  const reply =
    action === 'approve'
      ? await connect.approveDevice(connectNs(env), who.uid, deviceId, typeof body.stepUpId === 'string' ? body.stepUpId : undefined)
      : await connect.denyDevice(connectNs(env), who.uid, deviceId, body.proof);
  return json(reply.body, reply.status);
}

async function handleDeviceRemove(request: Request, env: Env, deviceId: string, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = (await readJson<{ stepUpId?: unknown }>(request)) ?? {};
  const reply = await connect.removeDevice(connectNs(env), who.uid, deviceId, typeof body.stepUpId === 'string' ? body.stepUpId : undefined);
  return json(reply.body, reply.status);
}

/** Total loss of every phone. Only a sign-in from the last five minutes may do this. */
async function handleDevicesReset(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  if (!who.authTime || nowMs - who.authTime > FRESH_AUTH_MS) {
    return json({ error: 'fresh_sign_in_required', detail: 'Sign in again, then retry within five minutes.' }, 403);
  }
  const reply = await connect.resetDevices(connectNs(env), who.uid);
  return json({ ok: true }, reply.status);
}

const STEP_UP_WORDS: Record<StepUpKind, (name: string, subject: string | undefined) => string> = {
  widen: (name) => `Allow ${name} to suggest changes to your Skeypr calendar`,
  connect: (name) => `Connect ${name} to your Skeypr calendar`,
  delete: (name) => `Let ${name}'s deletion go through in Skeypr`,
  device: (name, subject) => (subject?.startsWith('remove:') ? `Remove the phone ${name} from your Skeypr account` : `Let the phone ${name} approve for your Skeypr account`),
  policy: (_name, subject) =>
    ({
      'gates.connect=off': 'Stop asking you before a new assistant connects',
      'gates.delete=off': 'Stop asking you before an assistant’s deletion goes through',
      'palmFor.widen=off': 'Stop asking for your palm when an assistant is widened',
      'palmFor.connect=off': 'Stop asking for your palm when an assistant connects',
      'palmFor.delete=off': 'Stop asking for your palm before a deletion',
      'palm=remove': 'Remove palm protection from your Skeypr account',
      'account=delete': 'Delete your Skeypr account',
    })[subject ?? ''] ?? 'Change a Skeypr setting',
};

/**
 * Open one approval for one exact action. Face ID on the phone is always
 * the first requirement; when the person's palm policy covers this kind of
 * action, AG9 is asked for a palm scan as well, and the step-up is approved
 * only when both have landed. The relay computes the hash both bind to.
 */
async function handleStepUpStart(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = await readJson<{ kind?: unknown; family?: unknown; subject?: unknown }>(request);
  if (!body) return json({ error: 'invalid_json' }, 400);
  const kind = body.kind;
  if (kind !== 'widen' && kind !== 'connect' && kind !== 'delete' && kind !== 'device' && kind !== 'policy') {
    return json({ error: 'invalid_request', detail: 'kind must be widen, connect, delete, device or policy' }, 400);
  }
  const family = typeof body.family === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(body.family) ? body.family : undefined;
  const subject = typeof body.subject === 'string' && body.subject.length <= 160 ? body.subject : undefined;
  if ((kind === 'widen' || kind === 'delete') && !family) return json({ error: 'invalid_request', detail: 'family is required' }, 400);
  if ((kind === 'connect' || kind === 'device' || kind === 'policy') && !subject) return json({ error: 'invalid_request', detail: 'subject is required' }, 400);
  const plan = await connect.stepUpPlan(connectNs(env), who.uid, kind);
  if (plan.status !== 200) return json(plan.body, plan.status);
  if (plan.body.activeDevices === 0) return json({ error: 'no_device', detail: 'Open Skeypr on your iPhone and sign in first.' }, 409);

  let name = 'a new assistant';
  if (family) {
    const state = await connect.state(connectNs(env), who.uid);
    const connection = state.body.connections.find((c) => c.family === family);
    if (!connection) return json({ error: 'not_found', detail: 'No such connection.' }, 404);
    name = connection.vendor?.name ?? connection.clientName;
  } else if (kind === 'device') {
    const state = await connect.state(connectNs(env), who.uid);
    const id = (subject ?? '').replace(/^remove:/, '');
    name = state.body.devices.find((d) => d.deviceId === id)?.name ?? 'iPhone';
  }
  const description = STEP_UP_WORDS[kind](name, subject);
  const id = `s_${nowMs.toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  const hash = await actionHash({ v: 2, uid: who.uid, kind, family: family ?? null, subject: subject ?? null, id });

  // KYA (VeryAI): only the agent, here the person's phone, can open a palm
  // approval, with a proof it signed over the audience, the hash and the words.
  // The message is fixed now; the phone signs it after Face ID, and the
  // approval is opened at that moment (handleStepUpApprove).
  let palm: { message: string; timestamp: number; audience: string } | null = null;
  if (plan.body.palmRequired) {
    const identity = plan.body.identity;
    if (!identity) return json({ error: 'no_identity' }, 409);
    const audience = attestationAudience(env, request);
    const binding = await approvalBinding(audience, hash, description.slice(0, 200));
    palm = { message: approvalMessage(identity.deviceId, await kidOf(identity.publicKey), nowMs, binding), timestamp: nowMs, audience };
  }
  const put = await connect.putStepUp(connectNs(env), who.uid, {
    id,
    kind,
    ...(family ? { family } : {}),
    ...(subject ? { subject } : {}),
    description,
    actionHash: hash,
    palmRequired: !!palm,
    ...(palm ? { palmMessage: palm.message, palmTimestamp: palm.timestamp } : {}),
  });
  if (put.status !== 200) return json(put.body, put.status);
  return json({
    ok: true,
    id,
    kind,
    family: family ?? null,
    subject: subject ?? null,
    description,
    actionHash: hash,
    palmRequired: !!palm,
    palm: palm ? { message: palm.message, timestamp: palm.timestamp, audience: palm.audience } : null,
    verificationUrl: null,
    status: 'pending',
  });
}

/** The phone, after Face ID, signs the step-up. */
async function handleStepUpApprove(request: Request, env: Env, id: string, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const body = await readJson<{ deviceId?: unknown; signature?: unknown; palm?: unknown }>(request);
  if (!body) return json({ error: 'invalid_json' }, 400);
  const reply = await connect.approveStepUp(connectNs(env), who.uid, id, String(body.deviceId ?? ''), String(body.signature ?? ''));
  if (reply.status !== 200 || !reply.body.stepUp?.palmRequired || reply.body.stepUp.palmApproved) return json(reply.body, reply.status);
  // Face ID landed; now the palm. The phone signed the approval message the
  // step up carries and minted the action token KYA will judge at the end.
  const palm = body.palm && typeof body.palm === 'object' ? (body.palm as Record<string, unknown>) : null;
  const proofSignature = typeof palm?.signature === 'string' ? palm.signature : '';
  const actionToken = typeof palm?.actionToken === 'string' ? palm.actionToken : '';
  const message = reply.body.stepUp.palm?.message ?? '';
  const timestamp = reply.body.stepUp.palm?.timestamp ?? 0;
  if (!proofSignature || !actionToken || !message || !timestamp) {
    return json({ error: 'palm_proof_required', detail: 'This action needs the palm: sign the approval message and send the action token with the signature.' }, 400);
  }
  const got = await connect.getStepUp(connectNs(env), who.uid, id);
  const identity = got.body.identity;
  if (!identity || identity.status !== 'verified') return json({ error: 'no_identity' }, 409);
  if (!(await verifyEd25519(identity.publicKey, message, proofSignature))) return json({ error: 'bad_signature', detail: 'The palm proof does not verify for this phone.' }, 400);
  let start;
  try {
    start = await attestationInit(
      { deviceId: identity.deviceId, audience: attestationAudience(env, request), actionHash: reply.body.stepUp.actionHash, description: reply.body.stepUp.description, proof: { message, signature: proofSignature, timestamp } },
      ag9Fetch,
    );
  } catch (e) {
    console.log(`[kya] KYA unreachable on approval: ${String(e)}`);
    return json({ error: 'ag9_unavailable', detail: 'Palm check is unavailable right now. Try again in a bit.' }, 503);
  }
  if (!start.ok) {
    console.log(`[kya] approval refused: ${start.error} ${start.detail}`);
    return json({ error: start.error, detail: start.detail }, start.error === 'agent_unregistered' || start.error === 'owner_suspended' ? 409 : start.error === 'invalid_proof' ? 400 : 502);
  }
  const set = await connect.setStepUpPalm(connectNs(env), who.uid, id, { sessionId: start.start.sessionId, verificationUrl: start.start.verificationUrl, actionToken });
  if (set.status !== 200) return json(set.body, set.status);
  return json({ ok: true, stepUp: { ...set.body.stepUp, qrUrl: start.start.qrUrl } });
}

/** Poll one approval. The palm JWT, when there is one, is verified here and only here. */
async function handleStepUpStatus(request: Request, env: Env, id: string, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  const got = await connect.getStepUp(connectNs(env), who.uid, id);
  if (got.status !== 200 || !got.body.stepUp) return json({ error: 'not_found' }, 404);
  const stepUp = got.body.stepUp;
  const identity = got.body.identity;
  const view = (s: typeof stepUp) => ({
    id: s.id,
    kind: s.kind,
    family: s.family ?? null,
    subject: s.subject ?? null,
    description: s.description,
    status: s.status,
    palmRequired: s.palmRequired,
    appApproved: !!s.appApproval,
    palmApproved: !!s.palmApproval,
    verificationUrl: s.verificationUrl ?? null,
    palm: s.palmRequired && s.palmMessage ? { message: s.palmMessage, timestamp: s.palmTimestamp ?? null } : null,
    createdAt: s.createdAt,
    approvedAt: s.approvedAt ?? null,
  });
  if (stepUp.status !== 'pending' || !stepUp.palmRequired || stepUp.palmApproval || !stepUp.sessionId) return json({ stepUp: view(stepUp) });
  if (!identity || identity.status !== 'verified') return json({ stepUp: view(stepUp) });
  let poll;
  try {
    poll = await attestationStatus(stepUp.sessionId, ag9Fetch);
  } catch (e) {
    console.log(`[kya] AG9 unreachable on poll: ${String(e)}`);
    return json({ stepUp: view(stepUp), ag9: 'unreachable' });
  }
  if (poll.status === 'pending' || poll.status === 'unknown') return json({ stepUp: view(stepUp) });
  if (poll.status !== 'approved') {
    if (poll.reason) console.log(`[kya] approval ${poll.status}: ${poll.reason}`);
    const set = await connect.resolveStepUp(connectNs(env), who.uid, id, poll.status);
    return json({ stepUp: view(set.body.stepUp ?? { ...stepUp, status: poll.status }) });
  }
  const audience = attestationAudience(env, request);
  let verdict;
  try {
    verdict = await verifyAction({ actionToken: stepUp.actionToken ?? '', audience, actionHash: stepUp.actionHash, authorization: poll.authorization }, ag9Fetch);
  } catch (e) {
    console.log(`[kya] KYA unreachable on verdict: ${String(e)}`);
    return json({ stepUp: view(stepUp), ag9: 'unreachable' });
  }
  const ownerMismatch = verdict.valid && identity.humanId && verdict.humanId && verdict.humanId !== identity.humanId;
  if (!verdict.valid || ownerMismatch) {
    const reason = ownerMismatch ? 'owner is not the person this identity was bound to' : verdict.reasons.join(', ') || 'KYA did not vouch';
    console.log(`[kya] verdict rejected: ${reason}`);
    const set = await connect.resolveStepUp(connectNs(env), who.uid, id, 'failed');
    return json({ stepUp: view(set.body.stepUp ?? { ...stepUp, status: 'failed' }), reason });
  }
  const humanId = verdict.humanId ?? identity.humanId ?? '';
  const set = await connect.resolveStepUp(connectNs(env), who.uid, id, 'approved', humanId);
  return json({ stepUp: view(set.body.stepUp ?? { ...stepUp, palmApproval: { sessionId: stepUp.sessionId, humanId, at: nowMs } }) });
}

/**
 * The connector itself. The bearer is an agent token from the OAuth flow; a
 * missing or dead one gets 401 with the pointer an MCP client follows to
 * start that flow (RFC 9728).
 */
async function handleMcp(request: Request, env: Env, nowMs: number): Promise<Response> {
  const issuer = issuerFor(request, env as unknown as OAuthEnv);
  const unauthorized = () =>
    json({ error: 'unauthorized' }, 401, {
      'www-authenticate': `Bearer realm="Skeypr", resource_metadata="${issuer}/.well-known/oauth-protected-resource"`,
    });

  if (request.method === 'GET') return json({ error: 'method_not_allowed', detail: 'Skeypr streams nothing; POST JSON-RPC instead.' }, 405);
  if (request.method === 'DELETE') return new Response(null, { status: 204 });
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const agent = await authenticateAgent(bearerToken(request), env.PAIRINGS, env.TOKEN_SECRET, nowMs);
  if (!agent) return unauthorized();
  // KV said yes and KV lags; the account's own object says whether it is true.
  if (!(await connect.connectionLive(connectNs(env), agent.uid, agent.family)).body.live) return unauthorized();

  let message: unknown;
  try {
    message = await request.json();
  } catch {
    return json({ jsonrpc: '2.0', id: null, error: { code: JSONRPC_PARSE_ERROR, message: 'Body must be JSON-RPC 2.0.' } }, 400);
  }

  const outcome = await handleMcpMessage(message, {
    grantedScopes: agent.scope,
    directions: async () => (await connect.directions(connectNs(env), agent.uid)).body.directions?.text ?? null,
    callTool: async (name, args) => {
      const reply = await connect.tool(connectNs(env), agent.uid, name, args, { family: agent.family, clientName: agent.clientName });
      const body = reply.body as Record<string, unknown>;
      if (reply.status === 429) {
        const seconds = Number(body.retryAfterSec) || 60;
        return { ok: false, error: typeof body.detail === 'string' ? body.detail : `Skeypr is rate-limiting this connection. Wait ${seconds} seconds and try again.`, retryAfterSec: seconds };
      }
      if (reply.status === 404) return { ok: false, error: String(body.detail ?? 'That tool does not exist.') };
      if (body.ok === true && body.identityCheck) return proveIdentity(env, agent, body.identityCheck as Parameters<typeof lookupAgent>[0]);
      if (body.ok === true) return { ok: true, text: String(body.text ?? '') };
      return { ok: false, error: String(body.error ?? 'Skeypr could not carry that out.') };
    },
  });
  if (outcome.status === 202) return new Response(null, { status: 202 });
  return json(outcome.body, outcome.status, outcome.headers ?? {});
}

// --- Skeypr Plus billing -----------------------------------------------------

type RefreshOutcome =
  | {
      kind: 'entitled';
      until: number;
      productId: string;
      originalTransactionId: string;
      environment: Environment;
      status: number;
    }
  | { kind: 'not_entitled'; reason: NotEntitledReason; originalTransactionId?: string }
  | { kind: 'unavailable'; status: number }
  | { kind: 'disabled' };

async function readBillingRecord(env: Env, uid: string): Promise<BillingRecord | null> {
  const raw = await env.PAIRINGS.get(UID_KEY(uid));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<BillingRecord>;
    return typeof parsed.originalTransactionId === 'string' ? (parsed as BillingRecord) : null;
  } catch {
    return null;
  }
}

/** Ask Apple what this transaction's subscription looks like now, judged for this account. */
async function refreshEntitlement(
  env: Env,
  uid: string,
  transactionId: string,
  nowMs: number,
  preferred?: Environment,
): Promise<RefreshOutcome> {
  const config = billingConfigFromEnv(env);
  if (!config) return { kind: 'disabled' };
  const looked = await lookupSubscription(config, transactionId, nowMs, preferred);
  if (!looked.ok) {
    if (looked.kind === 'not_found') return { kind: 'not_entitled', reason: 'not_found' };
    return { kind: 'unavailable', status: looked.status };
  }
  const entitlement = entitlementFrom(looked.snapshots, {
    bundleId: config.bundleId,
    appAccountToken: await appAccountTokenFor(uid),
    nowMs,
  });
  if (entitlement.entitled) return { kind: 'entitled', ...entitlement, environment: looked.environment };
  return {
    kind: 'not_entitled',
    reason: entitlement.reason,
    ...(entitlement.originalTransactionId ? { originalTransactionId: entitlement.originalTransactionId } : {}),
  };
}

/**
 * Write Apple's answer into the account's meter and the billing mappings.
 * Only an answer about THIS account's own subscription can lapse it: a
 * wrong-account or not-found answer says nothing about what it has, and a
 * tier the owner set by hand is never touched by billing.
 */
async function applyEntitlement(env: Env, uid: string, outcome: RefreshOutcome, nowMs: number): Promise<void> {
  const ns = meterNs(env);
  const name = meterNameFor(uid);
  if (outcome.kind === 'entitled') {
    await meter.setTier(ns, name, 'plus', outcome.until, {
      productId: outcome.productId,
      originalTransactionId: outcome.originalTransactionId,
    });
    await connect.setTier(connectNs(env), uid, 'plus', outcome.until);
    const record: BillingRecord = {
      originalTransactionId: outcome.originalTransactionId,
      productId: outcome.productId,
      environment: outcome.environment,
      until: outcome.until,
      verifiedAt: nowMs,
    };
    await Promise.all([
      env.PAIRINGS.put(UID_KEY(uid), JSON.stringify(record)),
      env.PAIRINGS.put(OTID_KEY(outcome.originalTransactionId), uid),
    ]);
    return;
  }
  if (outcome.kind !== 'not_entitled') return;
  if (outcome.reason !== 'expired' && outcome.reason !== 'revoked' && outcome.reason !== 'billing_retry') return;
  const status = await meter.status(ns, name);
  if (status.tier === 'plus' && status.productId !== 'admin') {
    await meter.setTier(ns, name, 'free', null);
    await connect.setTier(connectNs(env), uid, 'free', status.tierUntil);
  }
  // The otid mapping stays: a renewal notification must still find the account.
}

const TRANSACTION_ID_RE = /^[0-9A-Za-z_-]{1,64}$/;

/**
 * The app reports a StoreKit transaction (right after a purchase, on restore,
 * and on launch for the newest one it holds). The Worker asks Apple and sets
 * the tier — the app never decides its own. 402 names why when it is not a
 * live Plus subscription for this account; 502 means Apple did not answer and
 * nothing changed.
 */
async function handleBillingVerify(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  if (!billingConfigFromEnv(env)) return json({ error: 'billing_disabled' }, 503);

  let body: { transactionId?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }
  const transactionId = typeof body.transactionId === 'string' ? body.transactionId.trim() : '';
  if (!TRANSACTION_ID_RE.test(transactionId)) return json({ error: 'missing_transaction_id' }, 400);

  const record = await readBillingRecord(env, who.uid);
  const outcome = await refreshEntitlement(env, who.uid, transactionId, nowMs, record?.environment);
  if (outcome.kind === 'disabled') return json({ error: 'billing_disabled' }, 503);
  if (outcome.kind === 'unavailable') return json({ error: 'apple_unavailable', status: outcome.status }, 502);

  await applyEntitlement(env, who.uid, outcome, nowMs);
  if (outcome.kind === 'entitled') {
    return json({
      tier: 'plus',
      until: outcome.until,
      productId: outcome.productId,
      environment: outcome.environment,
      status: outcome.status,
    });
  }
  const now = await meter.status(meterNs(env), meterNameFor(who.uid));
  return json({ error: 'not_entitled', reason: outcome.reason, tier: now.allowance.tier, until: now.tierUntil }, 402);
}

/**
 * App Store Server Notifications V2. Unauthenticated by nature, so nothing in
 * the body is believed: it only says which original transaction changed, the
 * Worker maps that to an account it has already verified and asks Apple
 * again. A forged notification can at most cause a refresh. Apple retries on
 * a non-2xx, so a temporary failure to reach Apple answers 503.
 */
async function handleBillingNotify(request: Request, env: Env, nowMs: number): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ ok: true, ignored: 'invalid_json' });
  }
  const hint = parseNotification(body);
  if (!hint) return json({ ok: true, ignored: 'unreadable' });
  if (hint.notificationType === 'TEST') return json({ ok: true, test: true });
  if (!hint.originalTransactionId) return json({ ok: true, ignored: 'no_transaction' });

  const uid = await env.PAIRINGS.get(OTID_KEY(hint.originalTransactionId));
  if (!uid) return json({ ok: true, ignored: 'unknown_account' });

  const record = await readBillingRecord(env, uid);
  const outcome = await refreshEntitlement(
    env,
    uid,
    hint.transactionId ?? hint.originalTransactionId,
    nowMs,
    record?.environment ?? hint.environment,
  );
  if (outcome.kind === 'disabled') return json({ error: 'billing_disabled' }, 503);
  if (outcome.kind === 'unavailable') return json({ error: 'apple_unavailable', status: outcome.status }, 503);
  await applyEntitlement(env, uid, outcome, nowMs);
  return json({ ok: true, refreshed: outcome.kind, ...(outcome.kind === 'not_entitled' ? { reason: outcome.reason } : {}) });
}

// --- Language packs ---------------------------------------------------------
// English and Spanish ship in the app; every other language is a pack the
// phone downloads once from here (Eli, 2026-11-01: wide, not huge). A pack is
// {code, dateLang, strings:{key:text}} under KV key i18n:<code>.

const PACK_KEY = (code: string) => `i18n:${code}`;

async function handlePackGet(env: Env, code: string): Promise<Response> {
  const raw = await env.PAIRINGS.get(PACK_KEY(code));
  if (!raw) return json({ error: 'not_found', detail: `No pack for ${code} yet.` }, 404);
  return new Response(raw, { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600', 'access-control-allow-origin': '*' } });
}

async function handlePackPut(request: Request, env: Env, code: string): Promise<Response> {
  if (!(await isOwner(request, env))) return json({ error: 'unauthorized' }, 401);
  const body = await readJson<{ strings?: Record<string, unknown>; dateLang?: unknown }>(request);
  if (!body || !body.strings || typeof body.strings !== 'object') return json({ error: 'invalid_request', detail: 'strings is required' }, 400);
  const strings: Record<string, string> = {};
  for (const [k, v] of Object.entries(body.strings)) if (typeof v === 'string' && k.length <= 80) strings[k] = v.slice(0, 2000);
  const count = Object.keys(strings).length;
  if (count < 10) return json({ error: 'invalid_request', detail: 'a pack needs at least ten strings' }, 400);
  const pack = { code, dateLang: body.dateLang === 'es' ? 'es' : 'en', strings, publishedAt: Date.now() };
  await env.PAIRINGS.put(PACK_KEY(code), JSON.stringify(pack));
  return json({ ok: true, code, count });
}

/**
 * Translate a batch of UI strings with Claude. Owner only; the build script
 * feeds it the English catalog in slices and assembles the pack. Placeholders
 * in braces and the product names stay as they are.
 */
async function handleTranslate(request: Request, env: Env): Promise<Response> {
  if (!(await isOwner(request, env))) return json({ error: 'unauthorized' }, 401);
  if (!env.ANTHROPIC_API_KEY) return json({ error: 'ai_disabled' }, 503);
  const body = await readJson<{ target?: unknown; language?: unknown; entries?: Record<string, unknown> }>(request);
  const target = typeof body?.target === 'string' ? body.target : '';
  const language = typeof body?.language === 'string' ? body.language : target;
  const entries: Record<string, string> = {};
  for (const [k, v] of Object.entries(body?.entries ?? {})) if (typeof v === 'string') entries[k] = v;
  const keys = Object.keys(entries);
  if (!target || keys.length === 0 || keys.length > 80) return json({ error: 'invalid_request', detail: 'target and 1 to 80 entries' }, 400);
  const system = [
    `You translate the user interface strings of Skeypr, a calendar app for iPhone, from English into ${language} (${target}).`,
    'Return ONLY a JSON object with exactly the same keys and the translated values. No prose, no markdown fence.',
    'Keep placeholders in braces such as {n}, {email}, {when} exactly as they are. Keep the names Skeypr, Ramble, Skeypr AI, Skeypr Plus, Canvas, Google, Apple, Face ID, Siri unchanged.',
    'Match the register of the source: short, plain, warm, second person. Keep punctuation marks and ellipses. Never use emoji.',
  ].join(' ');
  const result = await callAnthropic(
    { system, messages: [{ role: 'user', content: JSON.stringify(entries) }], tools: [], maxOutputTokens: 4096 },
    env.ANTHROPIC_API_KEY,
  );
  const text = result.content.filter((b): b is { type: 'text'; text: string } => b.type === 'text').map((b) => b.text).join('').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return json({ error: 'bad_translation', detail: text.slice(0, 200) }, 502);
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return json({ error: 'bad_translation', detail: 'not JSON' }, 502);
  }
  const out: Record<string, string> = {};
  for (const k of keys) if (typeof parsed[k] === 'string' && (parsed[k] as string).trim()) out[k] = parsed[k] as string;
  return json({ ok: true, target, translated: out, missing: keys.filter((k) => !(k in out)), usage: { promptTokens: result.promptTokens ?? null, outputTokens: result.outputTokens ?? null } });
}

/** Owner-only: set a tier by hand — the App Review demo account, a refund made right. */
async function handleAdminTier(request: Request, env: Env): Promise<Response> {
  if (!(await isOwner(request, env))) return json({ error: 'unauthorized' }, 401);
  let body: { uid?: unknown; tier?: unknown; until?: unknown; decline?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }
  const uid = typeof body.uid === 'string' ? body.uid.trim() : '';
  if (!uid || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) return json({ error: 'missing_uid' }, 400);
  const tier = body.tier === 'plus' ? 'plus' : 'free';
  const until = tier === 'plus' ? (Number(body.until) > 0 ? Number(body.until) : Date.now() + 365 * 86_400_000) : null;
  const set = await meter.setTier(meterNs(env), meterNameFor(uid), tier, until, { productId: 'admin' });
  await connect.setTier(connectNs(env), uid, set.tier, set.tierUntil);
  // Granting Plus answers a waiting application; `decline: true` turns one down.
  const decided =
    tier === 'plus'
      ? await applications.decide(meterNs(env), uid, 'approved')
      : body.decline === true
        ? await applications.decide(meterNs(env), uid, 'declined')
        : null;
  return json({ ok: true, uid, tier: set.tier, until: set.tierUntil, application: decided?.application ?? null });
}

/** Owner-only: every Plus application, waiting first. */
const BETA_PER_HOUR = 20;

function betaCors(origin: string | null): Record<string, string> {
  return originAllowed(origin)
    ? { 'access-control-allow-origin': origin as string, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600', vary: 'origin' }
    : {};
}

/**
 * The beta tester questionnaire, posted by skeypr.com/beta with nobody signed
 * in. Name and email are required, the rest is optional and never pressured
 * for. One application per email; the owner lists them on the Mac and adds
 * each person to TestFlight by hand. A small per-address count keeps a script
 * from filling the book.
 */
async function handleBetaApply(request: Request, env: Env, nowMs: number): Promise<Response> {
  const origin = request.headers.get('origin');
  const cors = betaCors(origin);
  if (request.method === 'OPTIONS') return new Response(null, { status: originAllowed(origin) ? 204 : 403, headers: cors });
  if (!originAllowed(origin)) return json({ error: 'forbidden_origin' }, 403);
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  const bucket = `beta-rl:${ip}:${Math.floor(nowMs / 3_600_000)}`;
  const used = Number((await env.PAIRINGS.get(bucket)) ?? '0');
  if (used >= BETA_PER_HOUR) return json({ error: 'too_many' }, 429, cors);
  await env.PAIRINGS.put(bucket, String(used + 1), { expirationTtl: 3600 });
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'invalid_json' }, 400, cors);
  }
  const value = validateBeta({ email: body.email, name: body.name, does: body.does, week: body.week, want: body.want, plan: body.plan, phone: body.phone });
  if (!value.ok) return json({ error: value.error }, 400, cors);
  const out = await beta.apply(meterNs(env), value);
  console.log(`[beta] application from ${value.value.email.replace(/^(.).*@/, '$1…@')} status=${out.application.status}`);
  return json({ ok: true, status: out.application.status, at: out.application.at }, 200, cors);
}

async function handleAdminBetaApplications(request: Request, env: Env): Promise<Response> {
  if (!(await isOwner(request, env))) return json({ error: 'unauthorized' }, 401);
  return json(await beta.list(meterNs(env)));
}

async function handleAdminBetaDecide(request: Request, env: Env): Promise<Response> {
  if (!(await isOwner(request, env))) return json({ error: 'unauthorized' }, 401);
  let body: { email?: unknown; status?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email) return json({ error: 'missing_email' }, 400);
  return json(await beta.decide(meterNs(env), email, body.status === 'declined' ? 'declined' : 'approved'));
}

async function handleAdminApplications(request: Request, env: Env): Promise<Response> {
  if (!(await isOwner(request, env))) return json({ error: 'unauthorized' }, 401);
  return json(await applications.list(meterNs(env)));
}

/**
 * Ask for Skeypr Plus. While Skeypr is free nothing is sold: the owner reads
 * the list and grants it by hand. Asking again updates the note on a waiting
 * application and never reopens a decided one. Someone who already has Plus
 * is told so instead of being queued.
 */
async function handlePlusApply(request: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await authenticateAccount(request, env, nowMs);
  if (!who) return json({ error: 'unauthorized' }, 401);
  let body: { note?: unknown } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    body = {};
  }
  if (typeof body.note === 'string' && body.note.length > NOTE_MAX * 4) return json({ error: 'note_too_long' }, 400);
  const ns = meterNs(env);
  const status = await meter.status(ns, meterNameFor(who.uid));
  if (status.allowance.tier === 'plus') return json({ ok: true, alreadyPlus: true, application: null });
  const out = await applications.apply(ns, who.uid, who.email ?? null, cleanNote(body.note));
  return json({ ok: true, alreadyPlus: false, application: { status: out.application.status, at: out.application.at } });
}

/** The weekly summaries, one account at a time. */
export async function runWeekly(env: Env, nowMs: number): Promise<{ accounts: number; pushed: number }> {
  let cursor: string | undefined;
  let accounts = 0;
  let pushed = 0;
  do {
    const page = await env.PAIRINGS.list({ prefix: CONNECT_INDEX_PREFIX, cursor });
    for (const key of page.keys) {
      const uid = key.name.slice(CONNECT_INDEX_PREFIX.length);
      accounts += 1;
      try {
        const reply = await connect.weekly(connectNs(env), uid, nowMs - 7 * 24 * 60 * 60 * 1000);
        if (reply.status === 200 && reply.body.quiet === false) pushed += 1;
      } catch (e) {
        console.log(`[weekly] ${uid.slice(0, 6)}… failed: ${String(e)}`);
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  console.log(`[weekly] ${accounts} account(s), ${pushed} told`);
  return { accounts, pushed };
}

/** How many AG9 lookups one cron run may spend on re-checks. */
const PASSPORT_SWEEP_BUDGET = 200;

/**
 * Ask AG9 again about every passport that was last checked more than a day
 * ago. A badge is AG9's word at one moment; a registration can lapse or be
 * revoked. If AG9 cannot be reached the sweep stops and nothing is changed —
 * and a passport nobody could re-confirm for eight days stops counting on its
 * own (policy.passportVerified), so an outage fails closed without this loop.
 */
export async function runPassportSweep(env: Env, nowMs: number): Promise<{ checked: number; changed: number; stopped: boolean }> {
  configureAg9(env);
  let cursor: string | undefined;
  let checked = 0;
  let changed = 0;
  do {
    const page = await env.PAIRINGS.list({ prefix: CONNECT_INDEX_PREFIX, cursor });
    for (const key of page.keys) {
      const uid = key.name.slice(CONNECT_INDEX_PREFIX.length);
      let due;
      try {
        due = (await connect.passports(connectNs(env), uid, PASSPORT_RECHECK_MS)).body.passports ?? [];
      } catch (e) {
        console.log(`[kya] sweep: ${uid.slice(0, 6)}… unreadable: ${String(e)}`);
        continue;
      }
      for (const p of due) {
        if (checked >= PASSPORT_SWEEP_BUDGET) {
          console.log(`[kya] sweep: budget of ${PASSPORT_SWEEP_BUDGET} spent; the rest wait for the next run`);
          return { checked, changed, stopped: true };
        }
        let standing;
        try {
          standing = await deviceStanding(p.deviceId, ag9Fetch);
        } catch (e) {
          console.log(`[kya] sweep stopped, AG9 unreachable after ${checked} check(s): ${String(e)}`);
          return { checked, changed, stopped: true };
        }
        checked += 1;
        if (standing.verified !== p.verified) changed += 1;
        await connect.refreshAgentIdentity(connectNs(env), uid, p.family, { deviceId: p.deviceId, ...standing });
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  if (checked > 0) console.log(`[kya] sweep: ${checked} passport(s) re-checked, ${changed} changed`);
  return { checked, changed, stopped: false };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    configureAg9(env);
    const nowMs = Date.now();
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/health') return json({ ok: true, service: 'skeypr-relay' });
    if (path.startsWith('/integrations/notion/')) return handleNotion(request, env, path);
    if (path.startsWith('/integrations/whoop/')) return handleWhoop(request, env, path);
    const packMatch = /^\/i18n\/([a-z]{2,3})\.json$/.exec(path);
    if (packMatch && request.method === 'GET') return handlePackGet(env, packMatch[1]!);
    const packPut = /^\/admin\/i18n\/([a-z]{2,3})$/.exec(path);
    if (packPut && request.method === 'PUT') return handlePackPut(request, env, packPut[1]!);
    if (path === '/admin/i18n/translate' && request.method === 'POST') return handleTranslate(request, env);
    // A browser at the root gets a page, not {"error":"not_found"}.
    if (path === '/' && (request.method === 'GET' || request.method === 'HEAD')) {
      return new Response(request.method === 'HEAD' ? null : landingHtml(), {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' },
      });
    }

    // The connector's authorization server (discovery, registration, sign-in
    // and consent page, tokens). Answers only its own paths.
    const oauth = await handleOAuth(request, env as unknown as OAuthEnv, nowMs, {
      onConnection: async (connection) => {
        const { redirectUri, ...record } = connection;
        await connect.addConnection(connectNs(env), connection.uid, { ...record, vendor: vendorFor(redirectUri) });
        await env.PAIRINGS.put(`${CONNECT_INDEX_PREFIX}${connection.uid}`, '1');
      },
      familyLive: async (family, uid) => {
        const reply = await connect.connectionLive(connectNs(env), uid, family);
        if (reply.status !== 200) throw new Error(`connection/live returned ${reply.status}`);
        return reply.body.live;
      },
      onRevoke: async ({ family, uid }) => {
        // The token is already dead; this drops the now-stale entry from the
        // person's Connected-assistants list so it never claims to be live.
        await connect.removeConnection(connectNs(env), uid, family);
      },
      gate: {
        ask: async (uid, req) => {
          // Connected assistants is part of Skeypr Plus: no code for an account
          // without it. The allowance's tier is the effective one, so while
          // EVERYONE_PLUS is on every account passes, with no expiry.
          const standing = await meter.status(meterNs(env), meterNameFor(uid)).catch(() => null);
          if (!standing || standing.allowance.tier !== 'plus') return { blocked: 'plus_required' };
          const everyone = standing.tier !== 'plus';
          await connect.setTier(connectNs(env), uid, 'plus', everyone ? null : standing.tierUntil);
          const reply = await connect.askConnectRequest(connectNs(env), uid, { ...req, vendor: vendorFor(req.redirectUri) });
          const b = reply.body;
          if (b.gate === false) return { gate: false };
          if (typeof b.blocked === 'string') return { blocked: b.blocked as 'no_device' | 'too_many_pending' };
          if (typeof b.pending === 'string') return { pending: b.pending, expiresAt: Number(b.expiresAt) || nowMs + 10 * 60 * 1000 };
          // The account could not be asked: fail closed — no code.
          return { blocked: 'no_device' };
        },
        poll: async (uid, id) => {
          const b = (await connect.pollConnectRequest(connectNs(env), uid, id)).body;
          if (b.status === 'issue' && b.request) return { status: 'issue', request: b.request };
          if (b.status === 'pending') return { status: 'pending', expiresAt: Number(b.expiresAt) || nowMs };
          if (b.status === 'denied' || b.status === 'failed') return { status: b.status, redirectUri: b.redirectUri, state: b.state ?? null };
          return { status: 'expired', redirectUri: b.redirectUri, state: b.state ?? null };
        },
        failed: async (uid, id) => {
          await connect.failConnectRequest(connectNs(env), uid, id);
        },
      },
    });
    if (oauth) return oauth;

    if (path === '/mcp') return handleMcp(request, env, nowMs);

    if (path === '/pair/new' && request.method === 'POST') {
      return handlePairNew(request, env, nowMs);
    }
    if (path === '/pair/claim' && request.method === 'POST') {
      return handlePairClaim(request, env, nowMs);
    }
    if (path === '/snapshot' && request.method === 'POST') {
      return handleSnapshot(request, env, nowMs);
    }

    if (path === '/ai/generate' && request.method === 'POST') {
      return handleAiGenerate(request, env, nowMs);
    }
    if (path === '/ai/agent' && request.method === 'POST') return handleAiAgent(request, env, nowMs);
    if (path === '/ai/live' && request.method === 'POST') return handleAiLive(request, env, nowMs);
    if (path === '/ai/live/end' && request.method === 'POST') return handleAiLiveEnd(request, env, nowMs);
    if (path === '/me' && request.method === 'GET') return handleMe(request, env, nowMs);
    if (path === '/me' && request.method === 'DELETE') return handleMeDelete(request, env, nowMs);
    if (path === '/me/plus-application' && request.method === 'POST') return handlePlusApply(request, env, nowMs);
    if (path === '/me/goals/claim' && request.method === 'POST') return handleGoalClaim(request, env, nowMs);
    if (path === '/beta/apply' && (request.method === 'POST' || request.method === 'OPTIONS')) return handleBetaApply(request, env, nowMs);
    if (path === '/me/snapshot' && request.method === 'PUT') return handleSnapshotPut(request, env, nowMs);
    if (path === '/me/connect' && request.method === 'GET') return handleConnectState(request, env, nowMs);
    if (path === '/me/connections/pause-all' && request.method === 'POST') return handlePauseAll(request, env, true, nowMs);
    if (path === '/me/connections/resume-all' && request.method === 'POST') return handlePauseAll(request, env, false, nowMs);
    if (path === '/me/connections/disconnect-all' && request.method === 'POST') return handleDisconnectAll(request, env, nowMs);
    if (path === '/me/connections/export' && request.method === 'GET') return handleExport(request, env, nowMs);
    if (path === '/me/contacts' && request.method === 'PUT') return handleContactsPut(request, env, nowMs);
    if (path === '/me/contacts' && request.method === 'DELETE') return handleContactsRemove(request, env, nowMs);
    if (path === '/me/notes' && request.method === 'PUT') return handleNotesPut(request, env, nowMs);
    if (path === '/me/notes' && request.method === 'DELETE') return handleNotesRemove(request, env, nowMs);
    if (path === '/me/directions' && request.method === 'PUT') return handleDirectionsPut(request, env, nowMs);
    if (path === '/me/directions' && request.method === 'DELETE') return handleDirectionsRemove(request, env, nowMs);
    const proposalMatch = /^\/me\/proposals\/([A-Za-z0-9_-]{1,64})$/.exec(path);
    if (proposalMatch && request.method === 'POST') return handleProposalResolve(request, env, proposalMatch[1]!, nowMs);
    const connectionMatch = /^\/me\/connections\/([A-Za-z0-9_-]{1,64})$/.exec(path);
    if (connectionMatch && request.method === 'DELETE') return handleConnectionRemove(request, env, connectionMatch[1]!, nowMs);
    if (connectionMatch && request.method === 'PATCH') return handleConnectionUpdate(request, env, connectionMatch[1]!, nowMs);
    const connectionLog = /^\/me\/connections\/([A-Za-z0-9_-]{1,64})\/activity$/.exec(path);
    if (connectionLog && request.method === 'GET') return handleConnectionActivity(request, env, connectionLog[1]!, nowMs);
    if (path === '/me/identity' && request.method === 'POST') return handleIdentityStart(request, env, nowMs);
    if (path === '/me/identity' && request.method === 'GET') return handleIdentityStatus(request, env, nowMs);
    if (path === '/me/identity' && request.method === 'DELETE') return handleIdentityRemove(request, env, nowMs);
    if (path === '/me/identity/policy' && request.method === 'POST') return handleIdentityPolicy(request, env, nowMs);
    if (path === '/me/identity/cancel-removal' && request.method === 'POST') return handleIdentityCancelRemoval(request, env, nowMs);
    if (path === '/me/gates' && request.method === 'POST') return handleGates(request, env, nowMs);
    const requestMatch = /^\/me\/connect-requests\/([A-Za-z0-9_-]{8,64})\/(approve|deny)$/.exec(path);
    if (requestMatch && request.method === 'POST') return handleConnectRequestDecision(request, env, requestMatch[1]!, requestMatch[2] as 'approve' | 'deny', nowMs);
    if (path === '/me/devices' && request.method === 'POST') return handleDeviceRegister(request, env, nowMs);
    if (path === '/me/push' && request.method === 'POST') return handlePushRegister(request, env, nowMs);
    if (path === '/me/push' && request.method === 'DELETE') return handlePushRemove(request, env, nowMs);
    if (path === '/me/devices/reset' && request.method === 'POST') return handleDevicesReset(request, env, nowMs);
    const deviceMatch = /^\/me\/devices\/([A-Za-z0-9._:-]{3,128})(?:\/(approve|deny))?$/.exec(path);
    if (deviceMatch && deviceMatch[2] && request.method === 'POST') return handleDeviceAction(request, env, deviceMatch[1]!, deviceMatch[2] as 'approve' | 'deny', nowMs);
    if (deviceMatch && !deviceMatch[2] && request.method === 'DELETE') return handleDeviceRemove(request, env, deviceMatch[1]!, nowMs);
    if (path === '/me/stepup' && request.method === 'POST') return handleStepUpStart(request, env, nowMs);
    const stepUpMatch = /^\/me\/stepup\/([A-Za-z0-9_-]{1,64})(?:\/(approve))?$/.exec(path);
    if (stepUpMatch && stepUpMatch[2] && request.method === 'POST') return handleStepUpApprove(request, env, stepUpMatch[1]!, nowMs);
    if (stepUpMatch && !stepUpMatch[2] && request.method === 'GET') return handleStepUpStatus(request, env, stepUpMatch[1]!, nowMs);

    if (path === '/billing/verify' && request.method === 'POST') return handleBillingVerify(request, env, nowMs);
    if (path === '/billing/notify' && request.method === 'POST') return handleBillingNotify(request, env, nowMs);
    if (path === '/admin/tier' && request.method === 'POST') return handleAdminTier(request, env);
    if (path === '/admin/applications' && request.method === 'GET') return handleAdminApplications(request, env);
    if (path === '/admin/beta-applications' && request.method === 'GET') return handleAdminBetaApplications(request, env);
    if (path === '/admin/beta-decide' && request.method === 'POST') return handleAdminBetaDecide(request, env);

    const sessionMatch = /^\/session\/([0-9a-fA-F-]{36})\/([a-z]+)$/.exec(path);
    if (sessionMatch) {
      return handleSession(request, env, sessionMatch[1]!, sessionMatch[2]!, nowMs);
    }

    return json({ error: 'not_found' }, 404);
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const when = new Date(controller.scheduledTime);
    const hourUtc = when.getUTCHours();
    const kind = digestKindForHour(hourUtc);
    const dryRun = env.DRY_RUN !== 'false';
    ctx.waitUntil(
      runDigests(env.PAIRINGS, kind, controller.scheduledTime, { dryRun }).then((result) => {
        console.log(`[digest] ${kind} run complete: sent=${result.sent} dryRun=${result.dryRun}`);
      }),
    );
    // Sunday evening: what the assistants did this week, for every account that has any.
    if (when.getUTCDay() === 0 && hourUtc === 19) ctx.waitUntil(runWeekly(env, controller.scheduledTime));
    // Twice a day: is every verified assistant still verified?
    ctx.waitUntil(runPassportSweep(env, controller.scheduledTime));
  },
};
