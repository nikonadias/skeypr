import { agentTurn } from '@/ai/agent';
import { BYO_MODEL, BYO_TOKEN, aiToken, clearByoKey, clearProviderKey, closedSchema, isByoKeyShape, resetByoKeyCache, setByoKey, setProviderKey } from '@/ai/byoKey';
import { requestLiveTicket } from '@/ai/liveVoice';
import { CloudUnavailableError, relayGenerate } from '@/ai/cloudCapture';
import { setConsent } from '@/ai/privacy';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'unlocked-this-device',
    getItemAsync: jest.fn(async (k: string) => store.get(k) ?? null),
    setItemAsync: jest.fn(async (k: string, v: string) => {
      store.set(k, v);
    }),
    deleteItemAsync: jest.fn(async (k: string) => {
      store.delete(k);
    }),
  };
});

const KEY = 'sk-ant-api03-' + 'x'.repeat(40);

function reply(json: unknown, status = 200) {
  return jest.fn(async () => new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } }));
}

beforeEach(async () => {
  resetByoKeyCache();
  await clearByoKey();
  await setConsent({ skeyprCloud: true, thirdPartyModels: true });
});

describe('the stored key', () => {
  it('accepts only the Anthropic key shape', () => {
    expect(isByoKeyShape(KEY)).toBe(true);
    expect(isByoKeyShape(`  ${KEY}\n`)).toBe(true);
    expect(isByoKeyShape('sk-proj-abc')).toBe(false);
    expect(isByoKeyShape('')).toBe(false);
  });

  it('wins over the relay token once saved, and steps aside once removed', async () => {
    const relay = async () => 'relay-token';
    expect(await aiToken(relay)).toBe('relay-token');
    await setByoKey(KEY);
    expect(await aiToken(relay)).toBe(BYO_TOKEN);
    await clearByoKey();
    expect(await aiToken(relay)).toBe('relay-token');
  });

  it('refuses to store something that is not a key', async () => {
    await expect(setByoKey('hello')).rejects.toThrow();
  });
});

describe('closedSchema', () => {
  it('closes every object, nested ones too, and leaves the original alone', () => {
    const open = { type: 'object', properties: { items: { type: 'array', items: { type: 'object', properties: { a: { type: 'string' } } } } } };
    const closed = closedSchema(open) as any;
    expect(closed.additionalProperties).toBe(false);
    expect(closed.properties.items.items.additionalProperties).toBe(false);
    expect((open as any).additionalProperties).toBeUndefined();
  });
});

describe('one shot generation on the key', () => {
  it('goes to Anthropic, not the relay, with the key in the header and thinking off', async () => {
    await setByoKey(KEY);
    const fetchImpl = reply({ content: [{ type: 'text', text: '```json\n{"items":[]}\n```' }], stop_reason: 'end_turn' });
    const out = await relayGenerate(
      { model: 'skeypr-capture', system: 'sys', messages: [{ role: 'user', content: 'lunch at 1' }], maxOutputTokens: 1024, temperature: 0, jsonSchema: { type: 'object', properties: {} } },
      BYO_TOKEN,
      { timeoutMs: 1000, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(out).toEqual({ text: '{"items":[]}', servedBy: BYO_MODEL, allowance: null });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect((init.headers as Record<string, string>)['x-api-key']).toBe(KEY);
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe(BYO_MODEL);
    expect(body.thinking).toEqual({ type: 'between_tools' });
    expect(body.temperature).toBeUndefined();
    expect(body.output_config.format.schema.additionalProperties).toBe(false);
  });

  it('turns a rejected key into the quiet fallback, without the key in the message', async () => {
    await setByoKey(KEY);
    const fetchImpl = reply({ error: { type: 'authentication_error', message: `bad key ${KEY}` } }, 401);
    const call = relayGenerate({ messages: [] }, BYO_TOKEN, { timeoutMs: 1000, fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(call).rejects.toBeInstanceOf(CloudUnavailableError);
    await expect(call).rejects.not.toThrow(KEY);
  });

  it('leaves the relay path alone when no key is stored', async () => {
    const fetchImpl = reply({ text: 'ok' });
    await relayGenerate({ messages: [] }, 'relay-token', { timeoutMs: 1000, fetchImpl: fetchImpl as unknown as typeof fetch });
    const [url] = fetchImpl.mock.calls[0] as unknown as [string];
    expect(url).toMatch(/\/ai\/generate$/);
  });
});

describe('an agent turn on the key', () => {
  it('sends the relay body to Anthropic and reads back text and tool calls', async () => {
    await setByoKey(KEY);
    const fetchImpl = reply({
      content: [
        { type: 'thinking', thinking: '' },
        { type: 'text', text: 'Moving it.' },
        { type: 'tool_use', id: 'tu_1', name: 'move_event', input: { id: 'e1' } },
      ],
      stop_reason: 'tool_use',
    });
    const turn = await agentTurn(
      { system: 'sys', messages: [{ role: 'user', content: 'move lunch' }], tools: [{ name: 'move_event', description: 'd', input_schema: { type: 'object' } }] },
      BYO_TOKEN,
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(turn.stopReason).toBe('tool_use');
    expect(turn.content).toEqual([
      { type: 'text', text: 'Moving it.' },
      { type: 'tool_use', id: 'tu_1', name: 'move_event', input: { id: 'e1' } },
    ]);
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe(BYO_MODEL);
    expect(body.output_config).toEqual({ effort: 'medium' });
    expect(body.fallbacks).toBe('default');
    expect((init.headers as Record<string, string>)['anthropic-beta']).toBe('server-side-fallback-2026-07-01');
  });

  it('still asks for consent first', async () => {
    await setByoKey(KEY);
    await setConsent({ skeyprCloud: false });
    const fetchImpl = reply({});
    await expect(agentTurn({ system: '', messages: [], tools: [] }, BYO_TOKEN, { fetchImpl: fetchImpl as unknown as typeof fetch })).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('voice on own keys', () => {
  const GEMINI = 'AIza' + 'y'.repeat(35);

  it('opens Gemini Live with the key, no relay call', async () => {
    await setProviderKey('gemini', GEMINI);
    const fetchImpl = jest.fn();
    const ticket = await requestLiveTicket(BYO_TOKEN, fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(ticket).toMatchObject({ engine: 'gemini', token: GEMINI, authParam: 'key', sessionId: '' });
    if (ticket.engine === 'gemini') expect(ticket.wsUrl).toMatch(/^wss:\/\/generativelanguage\.googleapis\.com\/.*BidiGenerateContent$/);
  });

  it('asks ElevenLabs for a signed url with the own key and agent', async () => {
    await clearProviderKey('gemini');
    await setProviderKey('elevenlabs', 'sk_' + 'z'.repeat(40));
    await setProviderKey('elevenlabsAgent', 'agent_abc12345');
    const fetchImpl = reply({ signed_url: 'wss://api.elevenlabs.io/v1/convai/conversation?x=1', conversation_id: 'c1' });
    const ticket = await requestLiveTicket(BYO_TOKEN, fetchImpl as unknown as typeof fetch, 'elevenlabs');
    expect(ticket).toMatchObject({ engine: 'elevenlabs', conversationId: 'c1', sessionId: '' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('agent_id=agent_abc12345');
    expect((init.headers as Record<string, string>)['xi-api-key']).toBe('sk_' + 'z'.repeat(40));
    await clearProviderKey('elevenlabs');
    await clearProviderKey('elevenlabsAgent');
  });
});
