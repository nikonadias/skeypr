import { scrubKey, UpstreamError } from './ai';

/**
 * Skeypr Voice on ElevenLabs Agents (Eli, 2026-11-14: "what if we used an
 * actual live voice agent like from eleven labs"). Built next to Gemini Live
 * so the two can be heard side by side; the relay picks the engine, the
 * phone only follows the ticket.
 *
 * The agent itself (voice, model, the calendar tools as client tools, a hard
 * ten minute ceiling) is provisioned once by scripts/eleven-agent.mjs. Per
 * session the relay asks ElevenLabs for a signed URL with the conversation id
 * bound to it, so the relay, not the phone, knows which conversation to bill.
 * The session is charged its ceiling up front and the difference comes back
 * when ElevenLabs reports the real cost (closeElevenSession).
 */

const API = 'https://api.elevenlabs.io/v1/convai';
/** Matches the agent's own max_duration_seconds; the phone hangs up just before. */
export const ELEVEN_SESSION_SECONDS = 10 * 60;
/**
 * The ceiling one session is charged before it starts: ten minutes at 12
 * cents, which covers the 8 cent platform rate, the model, and a margin.
 * The real cost (cost_fiat) replaces it once the call is processed.
 */
export const ELEVEN_SESSION_MICROUSD = 1_200_000;
/** Used only when ElevenLabs gives a duration but no cost. */
export const ELEVEN_FALLBACK_MICROUSD_PER_MIN = 120_000;
/** A reported conversation must have started this close to the ticket. */
const START_SLACK_MS = 90_000;

export interface ElevenTicket {
  engine: 'elevenlabs';
  wsUrl: string;
  conversationId: string | null;
  maxSeconds: number;
  expiresAt: string;
}

export async function mintElevenTicket(apiKey: string, agentId: string, nowMs: number, fetchImpl: typeof fetch = fetch): Promise<ElevenTicket> {
  const url = `${API}/conversation/get-signed-url?agent_id=${encodeURIComponent(agentId)}&include_conversation_id=true`;
  const response = await fetchImpl(url, { headers: { 'xi-api-key': apiKey } });
  if (!response.ok) {
    const detail = scrubKey(await response.text().catch(() => ''), apiKey).slice(0, 300);
    throw new UpstreamError(response.status, `voice ticket: ${detail}`);
  }
  const body = (await response.json().catch(() => null)) as { signed_url?: unknown; conversation_id?: unknown } | null;
  const wsUrl = typeof body?.signed_url === 'string' ? body.signed_url : '';
  if (!wsUrl.startsWith('wss://')) throw new UpstreamError(502, 'voice ticket: no signed url');
  let conversationId = typeof body?.conversation_id === 'string' ? body.conversation_id : null;
  if (!conversationId) {
    try {
      conversationId = new URL(wsUrl).searchParams.get('conversation_id');
    } catch {
      conversationId = null;
    }
  }
  return {
    engine: 'elevenlabs',
    wsUrl,
    conversationId,
    maxSeconds: ELEVEN_SESSION_SECONDS,
    expiresAt: new Date(nowMs + ELEVEN_SESSION_SECONDS * 1000).toISOString(),
  };
}

export type ElevenCost = { state: 'pending' } | { state: 'final'; microUsd: number } | { state: 'invalid' };

/** What one conversation really cost, from ElevenLabs' own record. */
export async function elevenConversationCost(
  apiKey: string,
  agentId: string,
  conversationId: string,
  openedAt: number,
  fetchImpl: typeof fetch = fetch,
): Promise<ElevenCost> {
  const response = await fetchImpl(`${API}/conversations/${encodeURIComponent(conversationId)}`, { headers: { 'xi-api-key': apiKey } });
  if (response.status === 404) return { state: 'invalid' };
  if (!response.ok) return { state: 'pending' };
  const c = (await response.json().catch(() => null)) as {
    agent_id?: string;
    status?: string;
    metadata?: { call_duration_secs?: number; start_time_unix_secs?: number; cost_fiat?: number | null };
  } | null;
  if (!c) return { state: 'pending' };
  if (c.agent_id && c.agent_id !== agentId) return { state: 'invalid' };
  if (c.status !== 'done' && c.status !== 'failed') return { state: 'pending' };
  const started = (c.metadata?.start_time_unix_secs ?? 0) * 1000;
  if (started && Math.abs(started - openedAt) > START_SLACK_MS + ELEVEN_SESSION_SECONDS * 1000) return { state: 'invalid' };
  const fiat = c.metadata?.cost_fiat;
  if (typeof fiat === 'number' && Number.isFinite(fiat) && fiat >= 0) return { state: 'final', microUsd: Math.ceil(fiat * 1_000_000) };
  const secs = c.metadata?.call_duration_secs;
  if (typeof secs === 'number' && secs >= 0) return { state: 'final', microUsd: Math.ceil((secs / 60) * ELEVEN_FALLBACK_MICROUSD_PER_MIN) };
  return { state: 'pending' };
}
