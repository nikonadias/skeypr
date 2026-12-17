import { AGENT_TOOLS, CHANGE_TOOLS, NOT_CONFIRMED, callsNeedingConfirm, framedResult, type AgentCall, type AgentToolDef, type ToolExecutor, type ToolOutcome, type AgentAction } from './agent';
import { CloudPausedError, CloudQuotaError, CloudUnavailableError, RELAY_URL, type CloudAllowance } from './cloudCapture';
import { getProviderKey } from './byoKey';
import { requireConsent } from './privacy';

/**
 * Skeypr Voice: a real spoken conversation with the calendar (Eli,
 * 2026-11-14: "make skeypr an actual voice assistant"; he picked live cloud
 * voice over the on-phone loop).
 *
 * The relay checks the account, charges the session and hands back a one use
 * Gemini Live token; the phone opens the socket to Google itself, streams the
 * microphone up and plays the reply as it arrives. The model has the same
 * tools as the Add sheet's agent and the phone runs every call against its
 * own stores, so a removal or a bulk change still waits for a tap on Confirm,
 * spoken conversation or not.
 *
 * This file is the protocol and the rules, with no audio and no React, so
 * every part of it is testable. liveAudio.ts is the microphone and speaker;
 * app/voice.tsx is the screen.
 */

export const LIVE_URL = `${RELAY_URL}/ai/live`;
/** Microphone audio the model takes: 16 bit PCM, mono, little endian. */
export const LIVE_IN_RATE = 16_000;
/** What it speaks back. */
export const LIVE_OUT_RATE = 24_000;

export type VoiceEngine = 'gemini' | 'elevenlabs';

/** Gemini Live: the phone opens Google's socket with a one use token. */
export interface LiveTicket {
  engine: 'gemini';
  sessionId: string;
  token: string;
  /** The query parameter that carries `token`: a relay ticket is an ephemeral token, an own key is `key`. */
  authParam?: 'access_token' | 'key';
  wsUrl: string;
  model: string;
  voice: string;
  expiresAt: string;
  maxSeconds: number;
  allowance?: CloudAllowance;
}

/** ElevenLabs Agents: a signed URL for one conversation with the Skeypr agent. */
export interface ElevenTicket {
  engine: 'elevenlabs';
  sessionId: string;
  wsUrl: string;
  conversationId: string | null;
  expiresAt: string;
  maxSeconds: number;
  allowance?: CloudAllowance;
}

export type VoiceTicket = LiveTicket | ElevenTicket;

/**
 * Ask the relay for one session. The relay picks the engine unless the phone
 * asks for one (the side by side test). Same consent and the same error
 * family as the agent.
 */
export async function requestLiveTicket(accessToken: string, fetchImpl: typeof fetch = fetch, engine?: VoiceEngine): Promise<VoiceTicket> {
  await requireConsent('skeyprCloud');
  await requireConsent('thirdPartyModels');
  const own = await byoVoiceTicket(engine, fetchImpl);
  if (own) return own;
  let response: Response;
  try {
    response = await fetchImpl(LIVE_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(engine ? { engine } : {}),
    });
  } catch {
    throw new CloudUnavailableError('network unreachable');
  }
  let body: Record<string, unknown> = {};
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    // status alone
  }
  if (!response.ok) {
    if (response.status === 429 && body.error === 'daily_cap') {
      throw new CloudQuotaError('daily AI allowance used up', (body.allowance as CloudAllowance | undefined) ?? null, body.upgradeable === true);
    }
    if (response.status === 503 && body.error === 'ai_paused') {
      throw new CloudPausedError('Skeypr AI is paused', Number.isFinite(Number(body.resetsAt)) ? Number(body.resetsAt) : null);
    }
    throw new CloudUnavailableError(`relay returned ${response.status}${body.error ? ` ${String(body.error)}` : ''}`);
  }
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  const common = {
    sessionId: s(body.sessionId),
    wsUrl: s(body.wsUrl),
    expiresAt: s(body.expiresAt),
    maxSeconds: Number(body.maxSeconds) || 600,
    ...(body.allowance ? { allowance: body.allowance as CloudAllowance } : {}),
  };
  if (!common.wsUrl.startsWith('wss://')) throw new CloudUnavailableError('relay returned a bad ticket');
  if (body.engine === 'elevenlabs') {
    return { engine: 'elevenlabs', ...common, conversationId: s(body.conversationId) || null };
  }
  const ticket: LiveTicket = { engine: 'gemini', ...common, token: s(body.token), model: s(body.model), voice: s(body.voice) };
  if (!ticket.token || !ticket.model) throw new CloudUnavailableError('relay returned a bad ticket');
  return ticket;
}

/** Gemini's public Live socket, opened with the person's own key. */
export const GEMINI_LIVE_WS = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
/** The model and voice the relay uses, so a key holder hears the same Skeypr. */
export const BYO_LIVE_MODEL = 'models/gemini-3.8-live';
export const BYO_LIVE_VOICE = 'Aoede';
export const BYO_VOICE_SECONDS = 10 * 60;

/**
 * A ticket made on the phone from the person's own keys, or null when they
 * have none for voice and the relay should be asked. Gemini needs no round
 * trip: the key opens the socket. ElevenLabs needs one call for a signed URL
 * to the agent the person set up in their own account. No session id: there
 * is nothing for the relay to settle.
 */
export async function byoVoiceTicket(engine?: VoiceEngine, fetchImpl: typeof fetch = fetch): Promise<VoiceTicket | null> {
  const gemini = await getProviderKey('gemini');
  const eleven = await getProviderKey('elevenlabs');
  const agentId = await getProviderKey('elevenlabsAgent');
  const canEleven = !!eleven && !!agentId;
  const pick = engine === 'elevenlabs' ? (canEleven ? 'elevenlabs' : gemini ? 'gemini' : null) : gemini ? 'gemini' : canEleven ? 'elevenlabs' : null;
  if (!pick) return null;
  const expiresAt = new Date(Date.now() + BYO_VOICE_SECONDS * 1000).toISOString();
  if (pick === 'gemini') {
    return { engine: 'gemini', sessionId: '', token: gemini!, authParam: 'key', wsUrl: GEMINI_LIVE_WS, model: BYO_LIVE_MODEL, voice: BYO_LIVE_VOICE, expiresAt, maxSeconds: BYO_VOICE_SECONDS };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `https://api.elevenlabs.io/v1/convai/conversation/get-signed-url?agent_id=${encodeURIComponent(agentId!)}&include_conversation_id=true`,
      { headers: { 'xi-api-key': eleven! } },
    );
  } catch {
    throw new CloudUnavailableError('network unreachable');
  }
  if (!response.ok) throw new CloudUnavailableError(response.status === 401 ? 'your ElevenLabs key was rejected' : `ElevenLabs returned ${response.status}`);
  const body = (await response.json().catch(() => null)) as { signed_url?: unknown; conversation_id?: unknown } | null;
  const wsUrl = typeof body?.signed_url === 'string' ? body.signed_url : '';
  if (!wsUrl.startsWith('wss://')) throw new CloudUnavailableError('ElevenLabs returned no signed url');
  return {
    engine: 'elevenlabs',
    sessionId: '',
    wsUrl,
    conversationId: typeof body?.conversation_id === 'string' ? body.conversation_id : null,
    expiresAt,
    maxSeconds: BYO_VOICE_SECONDS,
  };
}

/**
 * The call is over: tell the relay, so an ElevenLabs session is billed at
 * what it really cost instead of its ceiling. Best effort; the relay also
 * settles it before the next session starts.
 */
export async function endLiveSession(accessToken: string, ticket: VoiceTicket, conversationId: string | null, fetchImpl: typeof fetch = fetch): Promise<void> {
  if (ticket.engine !== 'elevenlabs' || !ticket.sessionId) return;
  try {
    await fetchImpl(`${LIVE_URL}/end`, {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: ticket.sessionId, ...(conversationId ? { conversationId } : {}) }),
    });
  } catch {
    // the next session settles it
  }
}

/** The voice rules, on top of the agent's own system text. */
export function voiceSystem(agentSystem: string): string {
  return [
    agentSystem,
    'This is a spoken conversation. You are heard, not read: answer in one or two short sentences, the way a sharp assistant talks, never a list. Say times the way people say them ("three thirty", "tomorrow at nine").',
    'Removals, bulk changes and directions to assistants show a Confirm card on the screen. Say plainly that it is waiting for their tap; a spoken yes is not a tap.',
    'If you did not catch something, ask once. If the person says goodbye or they are done, say a short goodbye.',
  ].join('\n');
}

/** JSON Schema keys the Live API's function declarations refuse. */
const SCHEMA_DROP = new Set(['additionalProperties', '$schema', '$id', 'title', 'default', 'examples']);
function cleanSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cleanSchema);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (!SCHEMA_DROP.has(k)) out[k] = cleanSchema(v);
  return out;
}

/** The Add sheet's tool table, as Live API function declarations. */
export function liveTools(tools: AgentToolDef[] = AGENT_TOOLS): { functionDeclarations: { name: string; description: string; parameters: unknown }[] }[] {
  return [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: cleanSchema(t.input_schema) })) }];
}

/** The first message on the socket. */
export function liveSetup(ticket: Pick<LiveTicket, 'model' | 'voice'>, system: string, tools: AgentToolDef[] = AGENT_TOOLS) {
  return {
    setup: {
      model: ticket.model,
      generationConfig: {
        responseModalities: ['AUDIO'],
        ...(ticket.voice ? { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: ticket.voice } } } } : {}),
      },
      systemInstruction: { parts: [{ text: system }] },
      tools: liveTools(tools),
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      // Long talks keep going instead of hitting the context wall.
      contextWindowCompression: { slidingWindow: {} },
    },
  };
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Bytes to base64, without depending on btoa being there. */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += `${B64[(n >> 18) & 63]!}${B64[(n >> 12) & 63]!}==`;
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += `${B64[(n >> 18) & 63]!}${B64[(n >> 12) & 63]!}${B64[(n >> 6) & 63]!}=`;
  }
  return out;
}

/** Microphone floats (-1 to 1) to 16 bit little endian PCM, base64, as realtimeInput wants it. */
export function floatToPcm16Base64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    const v = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    bytes[i * 2] = v & 0xff;
    bytes[i * 2 + 1] = (v >> 8) & 0xff;
  }
  return bytesToBase64(bytes);
}

/** Loudness of one chunk, 0 to 1, for the orb. */
export function chunkLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i]! * samples[i]!;
  return Math.min(1, Math.sqrt(sum / samples.length) * 4);
}

/** Server frames can arrive as text or as binary JSON. */
export function frameText(data: unknown): string | null {
  if (typeof data === 'string') return data;
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null;
  if (!bytes) return null;
  if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  try {
    return decodeURIComponent(escape(s));
  } catch {
    return s;
  }
}

export type LiveState = 'connecting' | 'listening' | 'speaking' | 'working' | 'closed';

/** What either engine's session offers the screen. */
export interface VoiceSession {
  readonly isReady: boolean;
  sendAudio(samples: Float32Array): void;
  sendText(text: string): void;
  end(): void;
}

export type VoiceCall = { id: string; name: string; input: Record<string, unknown> };
export type VoiceCallResult = { id: string; name: string; isError: boolean; framed: unknown; declined: boolean };

/**
 * The tool rules both engines share, the same as runAgent's: removals always
 * wait for a tap, changes do once they are bulk, and the count runs across
 * the whole conversation.
 */
export class VoiceToolRunner {
  private changes = 0;

  constructor(
    private opts: {
      execute: ToolExecutor;
      confirm: (calls: AgentCall[]) => Promise<boolean>;
      onAction: (action: AgentAction) => void;
    },
  ) {}

  async run(calls: VoiceCall[], keep: (id: string) => boolean = () => true): Promise<VoiceCallResult[]> {
    const gated = callsNeedingConfirm(calls, this.changes);
    this.changes += calls.filter((c) => CHANGE_TOOLS.has(c.name)).length;
    let confirmed = false;
    if (gated.size > 0) {
      confirmed = await this.opts.confirm(calls.filter((c) => gated.has(c.id)).map((c) => ({ name: c.name, input: c.input }))).catch(() => false);
    }
    const out: VoiceCallResult[] = [];
    for (const c of calls) {
      if (!keep(c.id)) continue;
      const declined = gated.has(c.id) && !confirmed;
      let outcome: ToolOutcome;
      if (declined) outcome = { result: { error: NOT_CONFIRMED }, isError: true };
      else {
        try {
          outcome = await this.opts.execute(c.name, c.input);
        } catch (error) {
          outcome = { result: { error: error instanceof Error ? error.message : 'failed' }, isError: true };
        }
      }
      if (outcome.action) this.opts.onAction(outcome.action);
      out.push({ id: c.id, name: c.name, isError: outcome.isError === true, framed: framedResult(c.name, outcome.result ?? null), declined });
    }
    return out;
  }
}

/** The bits of a WebSocket the session uses, so a test can stand one in. */
export interface LiveSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: unknown) => void) | null;
  onclose: ((e: { code?: number; reason?: string }) => void) | null;
  binaryType?: string;
}

export interface LiveHandlers {
  /** One chunk of the model's voice, base64 16 bit PCM, at `rate` (LIVE_OUT_RATE when not given). */
  onAudio(b64: string, rate?: number): void;
  /** The person talked over the model: stop playing what is queued. */
  onInterrupted(): void;
  onState(state: LiveState): void;
  /** Running transcript; `final` closes that side's line. */
  onTranscript(who: 'you' | 'skeypr', text: string, final: boolean): void;
  onAction(action: AgentAction): void;
  /** The session ended, with why if it was not the person's choice. */
  onClosed(reason: string | null): void;
}

type FunctionCall = { id: string; name: string; args?: Record<string, unknown> };

/**
 * One conversation over one socket. The person's audio goes up as it is
 * captured; everything that comes back is routed to the handlers. Tool calls
 * run through the same executor and the same confirm gate as the typed agent.
 */
export class LiveSession implements VoiceSession {
  private tools: VoiceToolRunner;
  private youLine = '';
  private skeyprLine = '';
  private closed = false;
  private ready = false;
  private state: LiveState = 'connecting';
  /** Calls the model withdrew (the person interrupted): their results are dropped. */
  private cancelled = new Set<string>();

  constructor(
    private socket: LiveSocket,
    private opts: {
      setup: ReturnType<typeof liveSetup>;
      execute: ToolExecutor;
      confirm: (calls: AgentCall[]) => Promise<boolean>;
      handlers: LiveHandlers;
    },
  ) {
    this.tools = new VoiceToolRunner({ execute: opts.execute, confirm: opts.confirm, onAction: (a) => opts.handlers.onAction(a) });
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => socket.send(JSON.stringify(opts.setup));
    socket.onmessage = (e) => this.receive(e.data);
    socket.onerror = () => this.finish('connection_error');
    socket.onclose = (e) => this.finish(e.reason ? e.reason : e.code && e.code !== 1000 ? `closed_${e.code}` : null);
  }

  get isReady(): boolean {
    return this.ready && !this.closed;
  }

  /** One microphone chunk. Dropped until the model has said it is ready. */
  sendAudio(samples: Float32Array): void {
    if (!this.isReady) return;
    this.socket.send(JSON.stringify({ realtimeInput: { audio: { data: floatToPcm16Base64(samples), mimeType: `audio/pcm;rate=${LIVE_IN_RATE}` } } }));
  }

  /** Typed text, for when speaking is not an option. */
  sendText(text: string): void {
    if (!this.isReady || !text.trim()) return;
    this.socket.send(JSON.stringify({ realtimeInput: { text: text.trim() } }));
  }

  end(): void {
    if (this.closed) return;
    try {
      this.socket.close(1000, 'done');
    } catch {
      // already gone
    }
    this.finish(null);
  }

  private setState(s: LiveState) {
    if (this.state === s || this.closed) return;
    this.state = s;
    this.opts.handlers.onState(s);
  }

  private finish(reason: string | null) {
    if (this.closed) return;
    this.closed = true;
    this.state = 'closed';
    this.opts.handlers.onState('closed');
    this.opts.handlers.onClosed(reason);
  }

  private flushLine(who: 'you' | 'skeypr') {
    const line = who === 'you' ? this.youLine : this.skeyprLine;
    if (!line.trim()) return;
    this.opts.handlers.onTranscript(who, line.trim(), true);
    if (who === 'you') this.youLine = '';
    else this.skeyprLine = '';
  }

  receive(data: unknown): void {
    const text = frameText(data);
    if (!text) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    if ('setupComplete' in msg) {
      this.ready = true;
      this.setState('listening');
      return;
    }
    const server = msg.serverContent as Record<string, unknown> | undefined;
    if (server) {
      const heard = (server.inputTranscription as { text?: string } | undefined)?.text;
      if (heard) {
        this.youLine += heard;
        this.opts.handlers.onTranscript('you', this.youLine.trim(), false);
      }
      const said = (server.outputTranscription as { text?: string } | undefined)?.text;
      if (said) {
        this.flushLine('you');
        this.skeyprLine += said;
        this.opts.handlers.onTranscript('skeypr', this.skeyprLine.trim(), false);
      }
      const parts = ((server.modelTurn as { parts?: unknown[] } | undefined)?.parts ?? []) as { inlineData?: { data?: string } }[];
      for (const p of parts) {
        if (p.inlineData?.data) {
          this.flushLine('you');
          this.setState('speaking');
          this.opts.handlers.onAudio(p.inlineData.data);
        }
      }
      if (server.interrupted) {
        this.opts.handlers.onInterrupted();
        this.flushLine('skeypr');
        this.setState('listening');
      }
      if (server.turnComplete) {
        this.flushLine('you');
        this.flushLine('skeypr');
        this.setState('listening');
      }
    }
    const cancel = msg.toolCallCancellation as { ids?: string[] } | undefined;
    if (cancel?.ids) for (const id of cancel.ids) this.cancelled.add(id);
    const call = msg.toolCall as { functionCalls?: FunctionCall[] } | undefined;
    if (call?.functionCalls?.length) void this.runCalls(call.functionCalls);
  }

  private async runCalls(raw: FunctionCall[]): Promise<void> {
    this.flushLine('you');
    this.setState('working');
    const calls = raw.map((c) => ({ id: c.id, name: c.name, input: c.args ?? {} }));
    const results = await this.tools.run(calls, (id) => !this.closed && !this.cancelled.has(id));
    if (this.closed || results.length === 0) return;
    const functionResponses = results.map((r) => ({ id: r.id, name: r.name, response: r.isError ? { error: r.framed } : { result: r.framed } }));
    this.socket.send(JSON.stringify({ toolResponse: { functionResponses } }));
  }
}
