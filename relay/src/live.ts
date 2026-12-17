import { scrubKey, UpstreamError } from './ai';

/**
 * Skeypr Voice: a full spoken conversation (Eli, 2026-11-14: "i want to be
 * able to talk to my skeypr like full blown convo"). He chose live cloud
 * voice over the on-phone loop, knowing it costs per minute.
 *
 * The relay never carries the audio. It checks the account, charges one
 * session to the meter, and mints a Gemini Live ephemeral token: one use,
 * one model, a hard end time. The phone opens the WebSocket to Google with
 * that token, sends its own setup (system text, the calendar tools), and
 * runs every tool call against its own stores exactly as the Add sheet's
 * agent does. The key itself never leaves this worker.
 */

/** Pinned upstream; the phone is told which model to name in its setup, never hard-codes one. */
export const LIVE_UPSTREAM = 'gemini-3.8-live';
/** One session ends here whatever happens: the token's own expiry. */
export const LIVE_SESSION_SECONDS = 10 * 60;
/** The window the phone has to open the socket after it gets the token. */
export const LIVE_START_SECONDS = 60;
/**
 * What one full session is charged. Audio in is $0.005/min and out $0.018/min
 * on the paid tier (2026-11-14), and the Live API also re-reads the running
 * context each turn; $0.05 a minute is the ceiling we plan on, so ten
 * minutes is $0.50. Charged up front, because the phone talks to Google
 * directly and the relay never sees the real usage.
 */
export const LIVE_SESSION_MICROUSD = 500_000;
/** A natural voice from Gemini's prebuilt set. Changing it here changes every phone. */
export const LIVE_VOICE = 'Aoede';
const WS_BASE = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
const TOKENS_URL = 'https://generativelanguage.googleapis.com/v1beta/auth_tokens';

export interface LiveTicket {
  token: string;
  wsUrl: string;
  model: string;
  voice: string;
  expiresAt: string;
  maxSeconds: number;
}

/** The token body: one use, this model only, dead after one session's length. */
export function liveTokenBody(nowMs: number): Record<string, unknown> {
  return {
    uses: 1,
    expireTime: new Date(nowMs + LIVE_SESSION_SECONDS * 1000).toISOString(),
    newSessionExpireTime: new Date(nowMs + LIVE_START_SECONDS * 1000).toISOString(),
    liveConnectConstraints: { model: `models/${LIVE_UPSTREAM}` },
  };
}

export async function mintLiveTicket(apiKey: string, nowMs: number, fetchImpl: typeof fetch = fetch): Promise<LiveTicket> {
  const response = await fetchImpl(TOKENS_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(liveTokenBody(nowMs)),
  });
  if (!response.ok) {
    const detail = scrubKey(await response.text().catch(() => ''), apiKey).slice(0, 300);
    throw new UpstreamError(response.status, `live token: ${detail}`);
  }
  const body = (await response.json().catch(() => null)) as { name?: unknown } | null;
  const token = typeof body?.name === 'string' ? body.name : '';
  if (!token) throw new UpstreamError(502, 'live token: no name in the reply');
  return {
    token,
    wsUrl: WS_BASE,
    model: `models/${LIVE_UPSTREAM}`,
    voice: LIVE_VOICE,
    expiresAt: new Date(nowMs + LIVE_SESSION_SECONDS * 1000).toISOString(),
    maxSeconds: LIVE_SESSION_SECONDS,
  };
}
