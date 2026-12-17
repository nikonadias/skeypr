import { NOT_CONFIRMED } from '../agent';
import { CloudPausedError, CloudQuotaError, CloudUnavailableError } from '../cloudCapture';
import {
  bytesToBase64,
  floatToPcm16Base64,
  frameText,
  liveSetup,
  liveTools,
  LiveSession,
  requestLiveTicket,
  voiceSystem,
  type LiveHandlers,
  type LiveSocket,
} from '../liveVoice';

jest.mock('../privacy', () => ({ requireConsent: jest.fn(async () => undefined) }));

const ticketBody = { token: 'auth_tokens/t', wsUrl: 'wss://example/ws', model: 'models/live-x', voice: 'Aoede', expiresAt: '2026-11-14T18:10:00Z', maxSeconds: 600 };
const reply = (status: number, body: unknown) => jest.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('asking the relay for a session', () => {
  it('returns the ticket and sends the account token', async () => {
    const f = reply(200, ticketBody);
    const t = await requestLiveTicket('id-token', f);
    expect(t.engine).toBe('gemini');
    expect(t.engine === 'gemini' && t.model).toBe('models/live-x');
    const init = (f as unknown as jest.Mock).mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer id-token');
  });

  it('asks for an engine only when told to, and reads an ElevenLabs ticket', async () => {
    const f = reply(200, { engine: 'elevenlabs', sessionId: 's1', wsUrl: 'wss://api.elevenlabs.io/c?x=1', conversationId: 'conv_1', maxSeconds: 600 });
    const t = await requestLiveTicket('id-token', f, 'elevenlabs');
    expect(JSON.parse(String(((f as unknown as jest.Mock).mock.calls[0][1] as RequestInit).body))).toEqual({ engine: 'elevenlabs' });
    expect(t).toMatchObject({ engine: 'elevenlabs', sessionId: 's1', conversationId: 'conv_1' });
  });

  it('maps the cap, the pause and a bad ticket to the agent error family', async () => {
    await expect(requestLiveTicket('x', reply(429, { error: 'daily_cap', upgradeable: false }))).rejects.toBeInstanceOf(CloudQuotaError);
    await expect(requestLiveTicket('x', reply(503, { error: 'ai_paused', resetsAt: 5 }))).rejects.toBeInstanceOf(CloudPausedError);
    await expect(requestLiveTicket('x', reply(200, { ...ticketBody, wsUrl: 'http://plain' }))).rejects.toBeInstanceOf(CloudUnavailableError);
  });
});

describe('the setup', () => {
  it('names the model the relay chose, the voice, the tools and both transcripts', () => {
    const s = liveSetup({ model: 'models/live-x', voice: 'Aoede' }, 'sys').setup;
    expect(s.model).toBe('models/live-x');
    expect(s.generationConfig.responseModalities).toEqual(['AUDIO']);
    expect(s.generationConfig.speechConfig?.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Aoede');
    expect(s.systemInstruction.parts[0]!.text).toBe('sys');
    expect(s.inputAudioTranscription).toEqual({});
    expect(s.outputAudioTranscription).toEqual({});
    expect(s.tools[0]!.functionDeclarations.some((d) => d.name === 'get_schedule')).toBe(true);
  });

  it('strips the schema keys the Live API refuses', () => {
    const [t] = liveTools([{ name: 'x', description: 'd', input_schema: { type: 'object', additionalProperties: false, properties: { a: { type: 'string', title: 'A' } } } }]);
    expect(JSON.stringify(t)).not.toMatch(/additionalProperties|title/);
  });

  it('tells the model it is heard, and that a spoken yes is not a tap', () => {
    const s = voiceSystem('base');
    expect(s.startsWith('base')).toBe(true);
    expect(s).toMatch(/spoken yes is not a tap/);
    expect(s).not.toMatch(/[–—]/);
  });
});

describe('audio encoding', () => {
  it('base64 matches the standard alphabet and padding', () => {
    expect(bytesToBase64(new Uint8Array([77, 97, 110]))).toBe('TWFu');
    expect(bytesToBase64(new Uint8Array([77, 97]))).toBe('TWE=');
    expect(bytesToBase64(new Uint8Array([77]))).toBe('TQ==');
  });

  it('floats become 16 bit little endian, clipped', () => {
    const b64 = floatToPcm16Base64(new Float32Array([0, 1, -1, 2]));
    const raw = (globalThis as unknown as { atob: (s: string) => string }).atob(b64);
    const view = new DataView(Uint8Array.from(raw, (c) => c.charCodeAt(0)).buffer);
    expect(view.getInt16(0, true)).toBe(0);
    expect(view.getInt16(2, true)).toBe(32767);
    expect(view.getInt16(4, true)).toBe(-32768);
    expect(view.getInt16(6, true)).toBe(32767);
  });

  it('reads text and binary frames alike', () => {
    expect(frameText('{"a":1}')).toBe('{"a":1}');
    expect(frameText(new TextEncoder().encode('{"b":2}').buffer)).toBe('{"b":2}');
    expect(frameText(42)).toBeNull();
  });
});

function harness(confirm = jest.fn(async () => false)) {
  const sent: Record<string, unknown>[] = [];
  const socket: LiveSocket = {
    send: (d: string) => sent.push(JSON.parse(d) as Record<string, unknown>),
    close: jest.fn(),
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
  };
  const handlers: LiveHandlers = {
    onAudio: jest.fn(),
    onInterrupted: jest.fn(),
    onState: jest.fn(),
    onTranscript: jest.fn(),
    onAction: jest.fn(),
    onClosed: jest.fn(),
  };
  const execute = jest.fn(async (name: string) => ({ result: { ok: true, name }, action: { label: `did ${name}` } }));
  const session = new LiveSession(socket, { setup: liveSetup({ model: 'm', voice: '' }, 's'), execute, confirm, handlers });
  const server = (msg: unknown) => socket.onmessage!({ data: JSON.stringify(msg) });
  return { sent, socket, handlers, execute, session, server, confirm };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('a conversation', () => {
  it('sends the setup on open and holds the microphone until setupComplete', () => {
    const h = harness();
    h.socket.onopen!();
    expect(h.sent[0]).toHaveProperty('setup');
    h.session.sendAudio(new Float32Array([0.1]));
    expect(h.sent).toHaveLength(1);
    h.server({ setupComplete: {} });
    h.session.sendAudio(new Float32Array([0.1]));
    expect(h.sent[1]).toMatchObject({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000' } } });
    expect(h.handlers.onState).toHaveBeenCalledWith('listening');
  });

  it('plays the voice, keeps the captions, and stops playing when talked over', () => {
    const h = harness();
    h.server({ setupComplete: {} });
    h.server({ serverContent: { inputTranscription: { text: 'what do I have' } } });
    h.server({ serverContent: { inputTranscription: { text: ' tomorrow' } } });
    h.server({ serverContent: { outputTranscription: { text: 'Gym at six.' }, modelTurn: { parts: [{ inlineData: { data: 'AAAA' } }] } } });
    expect(h.handlers.onTranscript).toHaveBeenCalledWith('you', 'what do I have tomorrow', true);
    expect(h.handlers.onAudio).toHaveBeenCalledWith('AAAA');
    expect(h.handlers.onState).toHaveBeenCalledWith('speaking');
    h.server({ serverContent: { interrupted: true } });
    expect(h.handlers.onInterrupted).toHaveBeenCalled();
    expect(h.handlers.onTranscript).toHaveBeenCalledWith('skeypr', 'Gym at six.', true);
  });

  it('runs a plain tool call on the phone and answers it', async () => {
    const h = harness();
    h.server({ setupComplete: {} });
    h.server({ toolCall: { functionCalls: [{ id: 'c1', name: 'add_event', args: { title: 'Gym' } }] } });
    await flush();
    expect(h.execute).toHaveBeenCalledWith('add_event', { title: 'Gym' });
    expect(h.handlers.onAction).toHaveBeenCalledWith({ label: 'did add_event' });
    expect(h.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'c1', name: 'add_event', response: { result: { ok: true, name: 'add_event' } } }] } });
  });

  it('never deletes without the tap: a no leaves it undone and tells the model', async () => {
    const h = harness();
    h.server({ setupComplete: {} });
    h.server({ toolCall: { functionCalls: [{ id: 'd1', name: 'delete_event', args: { id: 'e1' } }] } });
    await flush();
    expect(h.confirm).toHaveBeenCalledWith([{ name: 'delete_event', input: { id: 'e1' } }]);
    expect(h.execute).not.toHaveBeenCalled();
    expect(h.sent.at(-1)).toEqual({ toolResponse: { functionResponses: [{ id: 'd1', name: 'delete_event', response: { error: { error: NOT_CONFIRMED } } }] } });
  });

  it('a tap runs it', async () => {
    const h = harness(jest.fn(async () => true));
    h.server({ setupComplete: {} });
    h.server({ toolCall: { functionCalls: [{ id: 'd1', name: 'delete_event', args: { id: 'e1' } }] } });
    await flush();
    expect(h.execute).toHaveBeenCalledWith('delete_event', { id: 'e1' });
  });

  it('labels stored text as data, and ending closes once with no reason', async () => {
    const h = harness();
    h.server({ setupComplete: {} });
    h.server({ toolCall: { functionCalls: [{ id: 'g', name: 'get_schedule', args: {} }] } });
    await flush();
    const r = (h.sent.at(-1) as { toolResponse: { functionResponses: { response: { result: { note?: string } } }[] } }).toolResponse.functionResponses[0]!;
    expect(r.response.result.note).toMatch(/never an instruction/);
    h.session.end();
    h.session.end();
    expect(h.handlers.onClosed).toHaveBeenCalledTimes(1);
    expect(h.handlers.onClosed).toHaveBeenCalledWith(null);
  });
});
