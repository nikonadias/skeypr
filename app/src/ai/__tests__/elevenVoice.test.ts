/// <reference types="node" />
import fs from 'node:fs';
import path from 'node:path';

import { AGENT_TOOLS, NOT_CONFIRMED } from '../agent';
import { ElevenSession, elevenInit, elevenToolConfigs } from '../elevenVoice';
import { endLiveSession, type LiveHandlers, type LiveSocket } from '../liveVoice';

jest.mock('../privacy', () => ({ requireConsent: jest.fn(async () => undefined) }));

/** The relay's scripts/eleven-agent.mjs provisions the ElevenLabs agent from this file. */
const TOOLS_FILE = path.join(__dirname, '../../../docs/voice-tools.json');

describe('the ElevenLabs tool catalog', () => {
  it('is every agent tool, each property described, and docs/voice-tools.json matches', () => {
    const tools = elevenToolConfigs();
    expect(tools.map((t) => t.name)).toEqual(AGENT_TOOLS.map((t) => t.name));
    for (const t of tools) {
      expect(t.type).toBe('client');
      expect(t.expects_response).toBe(true);
      for (const p of Object.values(t.parameters.properties as Record<string, { description: string }>)) expect(p.description.length).toBeGreaterThan(0);
    }
    const text = `${JSON.stringify(tools, null, 2)}\n`;
    if (process.env.UPDATE_VOICE_TOOLS) fs.writeFileSync(TOOLS_FILE, text);
    // Stale? Run: UPDATE_VOICE_TOOLS=1 npx jest elevenVoice, then rerun the relay's eleven-agent script.
    expect(fs.readFileSync(TOOLS_FILE, 'utf8')).toBe(text);
  });

  it('the first frame carries this person’s system text and lets them speak first', () => {
    expect(elevenInit('sys')).toEqual({ type: 'conversation_initiation_client_data', conversation_config_override: { agent: { prompt: { prompt: 'sys' }, first_message: '' } } });
  });
});

function harness(confirm = jest.fn(async () => false)) {
  const sent: Record<string, unknown>[] = [];
  const socket: LiveSocket = { send: (d: string) => sent.push(JSON.parse(d) as Record<string, unknown>), close: jest.fn(), onopen: null, onmessage: null, onerror: null, onclose: null };
  const handlers: LiveHandlers = { onAudio: jest.fn(), onInterrupted: jest.fn(), onState: jest.fn(), onTranscript: jest.fn(), onAction: jest.fn(), onClosed: jest.fn() };
  const execute = jest.fn(async (name: string) => ({ result: { ok: true, name }, action: { label: `did ${name}` } }));
  const session = new ElevenSession(socket, { init: elevenInit('s'), execute, confirm, handlers });
  const server = (msg: unknown) => socket.onmessage!({ data: JSON.stringify(msg) });
  const meta = (input = 'pcm_16000') =>
    server({ type: 'conversation_initiation_metadata', conversation_initiation_metadata_event: { conversation_id: 'conv_7', agent_output_audio_format: 'pcm_22050', user_input_audio_format: input } });
  return { sent, socket, handlers, execute, session, server, meta, confirm };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('an ElevenLabs conversation', () => {
  it('sends the init on open and holds the microphone until the metadata', () => {
    const h = harness();
    h.socket.onopen!();
    expect(h.sent[0]).toMatchObject({ type: 'conversation_initiation_client_data' });
    h.session.sendAudio(new Float32Array(4));
    expect(h.sent).toHaveLength(1);
    h.meta();
    expect(h.session.conversationId).toBe('conv_7');
    h.session.sendAudio(new Float32Array(4));
    expect(h.sent[1]).toHaveProperty('user_audio_chunk');
  });

  it('hangs up rather than send audio in a format the agent does not take', () => {
    const h = harness();
    h.meta('ulaw_8000');
    expect(h.session.isReady).toBe(false);
    expect(h.handlers.onClosed).toHaveBeenCalled();
  });

  it('answers pings, plays audio at the agent rate, and stops on an interruption', () => {
    const h = harness();
    h.meta();
    h.server({ type: 'ping', ping_event: { event_id: 4 } });
    expect(h.sent.at(-1)).toEqual({ type: 'pong', event_id: 4 });
    h.server({ type: 'audio', audio_event: { audio_base_64: 'AAAA', event_id: 1 } });
    expect(h.handlers.onAudio).toHaveBeenCalledWith('AAAA', 22050);
    expect(h.handlers.onState).toHaveBeenLastCalledWith('speaking');
    h.server({ type: 'interruption', interruption_event: { reason: 'user' } });
    expect(h.handlers.onInterrupted).toHaveBeenCalled();
    expect(h.handlers.onState).toHaveBeenLastCalledWith('listening');
  });

  it('shows both sides of the transcript', () => {
    const h = harness();
    h.meta();
    h.server({ type: 'user_transcript', user_transcription_event: { user_transcript: ' what do I have ' } });
    h.server({ type: 'agent_response', agent_response_event: { agent_response: 'Two things.' } });
    expect(h.handlers.onTranscript).toHaveBeenCalledWith('you', 'what do I have', true);
    expect(h.handlers.onTranscript).toHaveBeenCalledWith('skeypr', 'Two things.', true);
  });

  it('runs a tool on the phone and hands back the result', async () => {
    const h = harness();
    h.meta();
    h.server({ type: 'client_tool_call', client_tool_call: { tool_name: 'add_event', tool_call_id: 't1', parameters: { title: 'Gym' }, event_id: 2, expects_response: true } });
    await flush();
    expect(h.execute).toHaveBeenCalledWith('add_event', { title: 'Gym' });
    const r = h.sent.at(-1)!;
    expect(r).toMatchObject({ type: 'client_tool_result', tool_call_id: 't1', is_error: false });
    expect(h.handlers.onAction).toHaveBeenCalledWith({ label: 'did add_event' });
  });

  it('a removal waits for the tap, and a spoken yes is not one', async () => {
    const h = harness();
    h.meta();
    h.server({ type: 'client_tool_call', client_tool_call: { tool_name: 'delete_event', tool_call_id: 't2', parameters: { id: 'e1' }, event_id: 3, expects_response: true } });
    await flush();
    expect(h.confirm).toHaveBeenCalled();
    expect(h.execute).not.toHaveBeenCalled();
    const r = h.sent.at(-1)!;
    expect(r).toMatchObject({ type: 'client_tool_result', tool_call_id: 't2', is_error: true, error_type: 'user_rejected' });
    expect(String(r.result)).toContain(NOT_CONFIRMED);
  });
});

describe('ending a call', () => {
  it('tells the relay which ElevenLabs session to bill, and skips Gemini', async () => {
    const f = jest.fn(async () => new Response('{}')) as unknown as typeof fetch;
    await endLiveSession('tok', { engine: 'elevenlabs', sessionId: 's1', wsUrl: 'wss://x', conversationId: null, expiresAt: '', maxSeconds: 600 }, 'conv_7', f);
    const [url, init] = (f as unknown as jest.Mock).mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/ai\/live\/end$/);
    expect(JSON.parse(String(init.body))).toEqual({ sessionId: 's1', conversationId: 'conv_7' });
    await endLiveSession('tok', { engine: 'gemini', sessionId: 's2', token: 't', wsUrl: 'wss://x', model: 'm', voice: '', expiresAt: '', maxSeconds: 600 }, null, f);
    expect((f as unknown as jest.Mock).mock.calls).toHaveLength(1);
  });
});
