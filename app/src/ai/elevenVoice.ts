import { AGENT_TOOLS, type AgentCall, type AgentToolDef, type ToolExecutor } from './agent';
import {
  floatToPcm16Base64,
  frameText,
  LIVE_IN_RATE,
  LIVE_OUT_RATE,
  VoiceToolRunner,
  type LiveHandlers,
  type LiveSocket,
  type LiveState,
  type VoiceSession,
} from './liveVoice';

/**
 * Skeypr Voice on ElevenLabs Agents, the second engine next to Gemini Live
 * (Eli, 2026-11-14: "what if we used an actual live voice agent like from
 * eleven labs"). Same screen, same handlers, same tool rules: the agent on
 * ElevenLabs only knows the calendar tools as client tools, so every call
 * comes back here and runs against the phone's own stores, and a removal
 * still waits for a tap on Confirm.
 *
 * The agent (voice, model, tools, the ten minute ceiling) is set up once by
 * the relay's scripts/eleven-agent.mjs from docs/voice-tools.json, which a
 * test keeps in step with AGENT_TOOLS.
 */

/** A property schema as ElevenLabs takes it: every property described. */
function elevenSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const properties: Record<string, unknown> = {};
  for (const [key, p] of Object.entries(props)) {
    properties[key] = {
      type: p.type,
      description: typeof p.description === 'string' && p.description ? p.description : key.replace(/_/g, ' '),
      ...(Array.isArray(p.enum) ? { enum: p.enum } : {}),
      // An array (plan_goal's steps) has to say what it holds.
      ...(p.items && typeof p.items === 'object' ? { items: p.items } : {}),
      // So does an object (add_event's repeat) about its fields.
      ...(p.properties && typeof p.properties === 'object' ? { properties: p.properties, ...(Array.isArray(p.required) ? { required: p.required } : {}) } : {}),
    };
  }
  return { type: 'object', properties, required: Array.isArray(schema.required) ? schema.required : [] };
}

/** The Add sheet's tools as ElevenLabs client tools. The agent waits for each answer. */
export function elevenToolConfigs(tools: AgentToolDef[] = AGENT_TOOLS) {
  return tools.map((t) => ({
    type: 'client' as const,
    name: t.name,
    description: t.description,
    expects_response: true,
    // A removal waits on the person's tap; give them the longest ElevenLabs allows.
    response_timeout_secs: 120,
    parameters: elevenSchema(t.input_schema as Record<string, unknown>),
  }));
}

/** The first frame: this person's system text for this one conversation. */
export function elevenInit(system: string) {
  return {
    type: 'conversation_initiation_client_data',
    conversation_config_override: { agent: { prompt: { prompt: system }, first_message: '' } },
  };
}

function rateOf(format: unknown, fallback: number): number {
  const m = typeof format === 'string' ? /^pcm_(\d+)$/.exec(format) : null;
  return m ? Number(m[1]) : fallback;
}

/** Seconds of audio in a base64 chunk of 16 bit mono PCM. */
function chunkSeconds(b64: string, rate: number): number {
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return ((b64.length * 3) / 4 - pad) / 2 / rate;
}

export class ElevenSession implements VoiceSession {
  /** ElevenLabs' own id for this call; the relay bills from it. */
  conversationId: string | null = null;
  private outRate = LIVE_OUT_RATE;
  private ready = false;
  private closed = false;
  private state: LiveState = 'connecting';
  private tools: VoiceToolRunner;
  /** When the queued reply should have finished playing, ms. */
  private playsUntil = 0;
  private quiet: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private socket: LiveSocket,
    private opts: {
      init: ReturnType<typeof elevenInit>;
      execute: ToolExecutor;
      confirm: (calls: AgentCall[]) => Promise<boolean>;
      handlers: LiveHandlers;
      now?: () => number;
    },
  ) {
    this.tools = new VoiceToolRunner({ execute: opts.execute, confirm: opts.confirm, onAction: (a) => opts.handlers.onAction(a) });
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => socket.send(JSON.stringify(opts.init));
    socket.onmessage = (e) => this.receive(e.data);
    socket.onerror = () => this.finish('connection_error');
    socket.onclose = (e) => this.finish(e.reason ? e.reason : e.code && e.code !== 1000 ? `closed_${e.code}` : null);
  }

  get isReady(): boolean {
    return this.ready && !this.closed;
  }

  sendAudio(samples: Float32Array): void {
    if (!this.isReady) return;
    this.socket.send(JSON.stringify({ user_audio_chunk: floatToPcm16Base64(samples) }));
  }

  sendText(text: string): void {
    if (!this.isReady || !text.trim()) return;
    this.socket.send(JSON.stringify({ type: 'user_message', text: text.trim() }));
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

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  private setState(s: LiveState) {
    if (this.state === s || this.closed) return;
    this.state = s;
    this.opts.handlers.onState(s);
  }

  private finish(reason: string | null) {
    if (this.closed) return;
    this.closed = true;
    if (this.quiet) clearTimeout(this.quiet);
    this.state = 'closed';
    this.opts.handlers.onState('closed');
    this.opts.handlers.onClosed(reason);
  }

  /** ElevenLabs has no turn complete event: Skeypr is done once its audio has played out. */
  private listenAfterReply() {
    if (this.quiet) clearTimeout(this.quiet);
    this.quiet = setTimeout(() => {
      if (this.state === 'speaking') this.setState('listening');
    }, Math.max(0, this.playsUntil - this.now()) + 150);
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
    const h = this.opts.handlers;
    switch (msg.type) {
      case 'conversation_initiation_metadata': {
        const m = (msg.conversation_initiation_metadata_event ?? {}) as Record<string, unknown>;
        this.conversationId = typeof m.conversation_id === 'string' ? m.conversation_id : null;
        this.outRate = rateOf(m.agent_output_audio_format, LIVE_OUT_RATE);
        // The microphone sends 16 kHz PCM; any other input format would be noise to the agent.
        this.ready = m.user_input_audio_format === undefined || m.user_input_audio_format === `pcm_${LIVE_IN_RATE}`;
        if (!this.ready) return this.end();
        this.setState('listening');
        return;
      }
      case 'ping': {
        const id = (msg.ping_event as { event_id?: number } | undefined)?.event_id;
        this.socket.send(JSON.stringify({ type: 'pong', event_id: id }));
        return;
      }
      case 'audio': {
        const b64 = (msg.audio_event as { audio_base_64?: string } | undefined)?.audio_base_64;
        if (!b64) return;
        this.playsUntil = Math.max(this.playsUntil, this.now()) + chunkSeconds(b64, this.outRate) * 1000;
        this.setState('speaking');
        h.onAudio(b64, this.outRate);
        this.listenAfterReply();
        return;
      }
      case 'user_transcript': {
        const said = (msg.user_transcription_event as { user_transcript?: string } | undefined)?.user_transcript?.trim();
        if (said) h.onTranscript('you', said, true);
        return;
      }
      case 'agent_response': {
        const said = (msg.agent_response_event as { agent_response?: string } | undefined)?.agent_response?.trim();
        if (said) h.onTranscript('skeypr', said, true);
        return;
      }
      case 'agent_response_correction': {
        const fixed = (msg.agent_response_correction_event as { corrected_agent_response?: string } | undefined)?.corrected_agent_response?.trim();
        if (fixed) h.onTranscript('skeypr', fixed, true);
        return;
      }
      case 'interruption': {
        this.playsUntil = 0;
        h.onInterrupted();
        this.setState('listening');
        return;
      }
      case 'client_tool_call': {
        const c = msg.client_tool_call as { tool_name?: string; tool_call_id?: string; parameters?: Record<string, unknown> } | undefined;
        if (c?.tool_name && c.tool_call_id) void this.runCall({ id: c.tool_call_id, name: c.tool_name, input: c.parameters ?? {} });
        return;
      }
      default:
        return;
    }
  }

  private async runCall(call: { id: string; name: string; input: Record<string, unknown> }): Promise<void> {
    this.setState('working');
    const [r] = await this.tools.run([call], () => !this.closed);
    if (this.closed || !r) return;
    this.socket.send(
      JSON.stringify({
        type: 'client_tool_result',
        tool_call_id: r.id,
        result: JSON.stringify(r.framed),
        is_error: r.isError,
        ...(r.declined ? { error_type: 'user_rejected' } : {}),
      }),
    );
    this.setState('listening');
  }
}
