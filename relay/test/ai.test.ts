import { describe, expect, it, vi } from 'vitest';
import {
  BadRequestError,
  availableProviders,
  callGemini,
  callModel,
  clientStatusForUpstream,
  DEFAULT_MODEL,
  MAX_MESSAGES,
  MAX_PROMPT_CHARS,
  MAX_OUTPUT_TOKENS,
  MIN_OUTPUT_TOKENS,
  isRetryableUpstream,
  MODEL_ROUTES,
  parseOpenRouterResponse,
  PROVIDER_DEFAULT,
  resolveChain,
  toOpenRouterBody,
  type GenerateRequest,
  parseGeminiResponse,
  parseGenerateRequest,
  scrubKey,
  toGeminiBody,
  UpstreamError,
} from '../src/ai';

const validBody = { messages: [{ role: 'user', content: 'hello' }] };

// A 1x1 PNG, base64 — enough to exercise the attachment path without a fixture.
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCA',
  PNG_ATTACH = { mimeType: 'image/png', data: TINY_PNG };

describe('attachments', () => {
  it('accepts allowed file types on a message and carries them to Gemini as inlineData', () => {
    const parsed = parseGenerateRequest({
      model: 'skeypr-reason',
      messages: [{ role: 'user', content: 'add these people', attachments: [PNG_ATTACH] }],
    });
    expect(parsed.messages[0]!.attachments).toHaveLength(1);
    const body = toGeminiBody(parsed) as { contents: { parts: Record<string, unknown>[] }[] };
    const parts = body.contents[0]!.parts;
    expect(parts[0]).toEqual({ text: 'add these people' });
    expect(parts[1]).toEqual({ inlineData: { mimeType: 'image/png', data: TINY_PNG } });
  });

  it('refuses a type the models cannot read, and non-base64 data', () => {
    expect(() =>
      parseGenerateRequest({ messages: [{ role: 'user', content: 'x', attachments: [{ mimeType: 'application/zip', data: TINY_PNG }] }] }),
    ).toThrow(/unsupported type/);
    expect(() =>
      parseGenerateRequest({ messages: [{ role: 'user', content: 'x', attachments: [{ mimeType: 'image/png', data: 'not base64!!' }] }] }),
    ).toThrow(/base64/);
  });

  it('refuses attachments on a non-Gemini model rather than dropping them', () => {
    // Force a route whose provider is not gemini, if one exists; otherwise this
    // guard is proven by the type check that all current routes are gemini.
    const openrouter = Object.entries(MODEL_ROUTES).find(([, r]) => r.provider !== 'gemini')?.[0];
    if (!openrouter) return;
    expect(() =>
      parseGenerateRequest({ model: openrouter, messages: [{ role: 'user', content: 'x', attachments: [PNG_ATTACH] }] }),
    ).toThrow(/Gemini/);
  });

  it('caps the number of attachments', () => {
    const many = Array.from({ length: 6 }, () => PNG_ATTACH);
    expect(() =>
      parseGenerateRequest({ model: 'skeypr-reason', messages: [{ role: 'user', content: 'x', attachments: many }] }),
    ).toThrow(/too many attachments/);
  });
});

describe('parseGenerateRequest', () => {
  it('defaults the model and output cap', () => {
    const parsed = parseGenerateRequest(validBody);
    expect(parsed.model).toBe(DEFAULT_MODEL);
    expect(parsed.maxOutputTokens).toBe(MAX_OUTPUT_TOKENS);
    expect(parsed.json).toBe(false);
  });

  it('rejects a model outside the allowlist — cost control, not a suggestion', () => {
    expect(() => parseGenerateRequest({ ...validBody, model: 'gemini-3-ultra' })).toThrow(
      BadRequestError,
    );
    expect(() => parseGenerateRequest({ ...validBody, model: '../../etc/passwd' })).toThrow(
      BadRequestError,
    );
  });

  it('rejects empty or malformed conversations', () => {
    expect(() => parseGenerateRequest({})).toThrow(BadRequestError);
    expect(() => parseGenerateRequest({ messages: [] })).toThrow(BadRequestError);
    expect(() => parseGenerateRequest({ messages: [{ role: 'user' }] })).toThrow(BadRequestError);
    expect(() => parseGenerateRequest({ messages: [{ role: 'user', content: '   ' }] })).toThrow(
      BadRequestError,
    );
    expect(() => parseGenerateRequest('nope')).toThrow(BadRequestError);
  });

  it('enforces the size caps rather than silently trimming', () => {
    const many = Array.from({ length: MAX_MESSAGES + 1 }, () => ({ role: 'user', content: 'x' }));
    expect(() => parseGenerateRequest({ messages: many })).toThrow(/too many messages/);

    const huge = 'x'.repeat(MAX_PROMPT_CHARS + 1);
    expect(() => parseGenerateRequest({ messages: [{ role: 'user', content: huge }] })).toThrow(
      /prompt too long/,
    );
  });

  it('counts the system prompt toward the prompt budget', () => {
    const half = 'x'.repeat(Math.floor(MAX_PROMPT_CHARS * 0.6));
    expect(() =>
      parseGenerateRequest({ system: half, messages: [{ role: 'user', content: half }] }),
    ).toThrow(/prompt too long/);
  });

  it('clamps output tokens and temperature into range', () => {
    expect(parseGenerateRequest({ ...validBody, maxOutputTokens: 999999 }).maxOutputTokens).toBe(
      MAX_OUTPUT_TOKENS,
    );
    // Raised to the floor, not honoured: thinking tokens are charged against
    // this same budget, so a tiny value returns NO text at all (measured: 88
    // thinking tokens for a 3-token answer).
    expect(parseGenerateRequest({ ...validBody, maxOutputTokens: 10 }).maxOutputTokens).toBe(
      MIN_OUTPUT_TOKENS,
    );
    expect(parseGenerateRequest({ ...validBody, maxOutputTokens: 1024 }).maxOutputTokens).toBe(1024);
    expect(parseGenerateRequest({ ...validBody, temperature: 99 }).temperature).toBe(2);
    expect(parseGenerateRequest({ ...validBody, temperature: -5 }).temperature).toBe(0);
    expect(parseGenerateRequest({ ...validBody, temperature: 'hot' }).temperature).toBeUndefined();
  });

  it('normalizes unknown roles to user', () => {
    const parsed = parseGenerateRequest({ messages: [{ role: 'system', content: 'hi' }] });
    expect(parsed.messages[0]!.role).toBe('user');
  });
});

describe('jsonSchema passthrough', () => {
  it('a schema implies JSON mode and reaches generationConfig', () => {
    const schema = { type: 'object', properties: { a: { type: 'string' } } };
    const parsed = parseGenerateRequest({ ...validBody, jsonSchema: schema });
    expect(parsed.json).toBe(true);
    expect(toGeminiBody(parsed)).toMatchObject({
      generationConfig: { responseMimeType: 'application/json', responseSchema: schema },
    });
  });

  it('rejects a non-object or oversized schema', () => {
    expect(() => parseGenerateRequest({ ...validBody, jsonSchema: 'nope' })).toThrow(BadRequestError);
    expect(() => parseGenerateRequest({ ...validBody, jsonSchema: [1, 2] })).toThrow(BadRequestError);
    const huge = { type: 'object', description: 'x'.repeat(9000) };
    expect(() => parseGenerateRequest({ ...validBody, jsonSchema: huge })).toThrow(/too large/);
  });
});

describe('toGeminiBody', () => {
  it('maps assistant to model and attaches system instructions', () => {
    const body = toGeminiBody(
      parseGenerateRequest({
        system: 'be brief',
        json: true,
        messages: [
          { role: 'user', content: 'a' },
          { role: 'assistant', content: 'b' },
        ],
      }),
    );
    expect(body).toMatchObject({
      contents: [
        { role: 'user', parts: [{ text: 'a' }] },
        { role: 'model', parts: [{ text: 'b' }] },
      ],
      systemInstruction: { parts: [{ text: 'be brief' }] },
      generationConfig: { responseMimeType: 'application/json' },
    });
  });
});

describe('parseGeminiResponse', () => {
  it('joins text parts and reports thinking tokens', () => {
    const result = parseGeminiResponse({
      candidates: [{ content: { parts: [{ text: 'one ' }, { text: 'two' }] } }],
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 5, thoughtsTokenCount: 88 },
    });
    // thoughtTokens matters for cost: without it a reply looks ~30x cheaper.
    expect(result).toMatchObject({
      text: 'one two',
      promptTokens: 12,
      outputTokens: 5,
      thoughtTokens: 88,
    });
  });

  it('names MAX_TOKENS explicitly — the thinking-budget trap', () => {
    expect(() => parseGeminiResponse({ candidates: [{ finishReason: 'MAX_TOKENS' }] })).toThrow(
      /MAX_TOKENS/,
    );
  });

  it('treats a blocked/empty completion as an explicit error', () => {
    expect(() => parseGeminiResponse({ candidates: [{ finishReason: 'SAFETY' }] })).toThrow(/SAFETY/);
    expect(() => parseGeminiResponse({})).toThrow(BadRequestError);
  });
});

describe('key hygiene', () => {
  it('scrubs the api key out of provider text', () => {
    const text = 'error for key AIzaSECRET123 at line 2';
    expect(scrubKey(text, 'AIzaSECRET123')).toBe('error for key [redacted] at line 2');
    expect(scrubKey(text, 'AIzaSECRET123')).not.toContain('AIzaSECRET123');
  });

  it('callGemini never leaks the key in an upstream error', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response('403 bad key AIzaSECRET123', { status: 403 }),
    ) as unknown as typeof fetch;
    await expect(callGemini(parseGenerateRequest(validBody), 'AIzaSECRET123', fetchImpl)).rejects.toThrow(
      /\[redacted\]/,
    );
  });

  it('sends the key as a header, never in the URL', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const result = await callGemini(parseGenerateRequest(validBody), 'AIzaSECRET123', fetchImpl);
    expect(result.text).toBe('ok');
    expect(calls[0]!.url).not.toContain('AIzaSECRET123');
    expect((calls[0]!.init!.headers as Record<string, string>)['x-goog-api-key']).toBe('AIzaSECRET123');
  });
});

describe('clientStatusForUpstream', () => {
  it('never passes a provider 401/403 through as our own auth failure', () => {
    // Our key being wrong must not tell the client to re-authenticate.
    expect(clientStatusForUpstream(401)).toBe(502);
    expect(clientStatusForUpstream(403)).toBe(502);
    expect(clientStatusForUpstream(500)).toBe(502);
    expect(clientStatusForUpstream(429)).toBe(429);
  });
});


describe('UpstreamError', () => {
  it('carries the provider status for mapping', () => {
    const error = new UpstreamError(429, 'slow down');
    expect(error.status).toBe(429);
    expect(error.message).toContain('slow down');
  });
});

// ---------------------------------------------------------------------------
// Provider routing. These exist because on 2026-08-26 two of the three model
// ids that were hard-coded here returned 404 from Google — they had been
// retired — and the app had those ids compiled into a shipped binary. A route
// table plus a fallback chain is the fix; these tests are what keep it honest.
// ---------------------------------------------------------------------------

describe('model routing', () => {
  const orReply = (text: string) =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content: text }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 3 },
      }),
      { status: 200 },
    );
  const geminiReply = (text: string) =>
    new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }),
      { status: 200 },
    );
  const req = (model: string): GenerateRequest => ({
    model,
    messages: [{ role: 'user', content: 'hi' }],
    maxOutputTokens: MIN_OUTPUT_TOKENS,
    json: false,
  });

  it('resolves a chain primary-first, without repeating a route', () => {
    const chain = resolveChain('skeypr-capture');
    expect(chain[0]?.name).toBe('skeypr-capture');
    expect(chain.length).toBeGreaterThan(1);
    expect(new Set(chain.map((c) => c.name)).size).toBe(chain.length);
  });

  it('returns an empty chain for a model with no route', () => {
    expect(resolveChain('gpt-9-ultra')).toEqual([]);
  });

  it('the capture route goes to Google directly, and walks a RETIRED model (404) to the next id', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      urls.push(url);
      // First call: the exact failure that broke the live relay on 2026-08-26.
      if (urls.length === 1) return new Response('model not found', { status: 404 });
      return geminiReply('recovered');
    }) as unknown as typeof fetch;

    const result = await callModel(req('skeypr-capture'), { gemini: 'AIza-x' }, fetchImpl);
    expect(result.text).toBe('recovered');
    expect(result.attempts).toBe(2);
    expect(result.servedBy).toBe('skeypr-capture-alt');
    expect(urls[0]).toContain('generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:');
    expect(urls[1]).toContain('models/gemini-2.5-flash-lite:');
    expect(urls.every((u) => !u.includes('openrouter'))).toBe(true);
  });

  it('falls through an OVERLOADED model (503) too, ending on the alias Google repoints', async () => {
    let n = 0;
    const fetchImpl = (async () => {
      n++;
      return n < 3 ? new Response('high demand', { status: 503 }) : geminiReply('third');
    }) as unknown as typeof fetch;

    const result = await callModel(req('skeypr-capture'), { gemini: 'AIza-x' }, fetchImpl);
    expect(result.text).toBe('third');
    expect(result.attempts).toBe(3);
    expect(result.servedBy).toBe('gemini-flash-latest');
  });

  it('does NOT retry a non-retryable upstream status', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response('bad request', { status: 400 });
    }) as unknown as typeof fetch;

    await expect(callModel(req('skeypr-capture'), { gemini: 'AIza-x' }, fetchImpl)).rejects.toBeInstanceOf(
      UpstreamError,
    );
    expect(calls).toBe(1);
  });

  it('serves the Google-routed default from an OpenRouter-only deployment', async () => {
    // The other key is an alternate, not the configuration; asking for the
    // default must still work rather than dead-ending on a missing key.
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      expect(url).toContain('openrouter.ai');
      return orReply('served by openrouter');
    }) as unknown as typeof fetch;

    const result = await callModel(req('skeypr-capture'), { openrouter: 'sk-or-x' }, fetchImpl);
    expect(result.text).toBe('served by openrouter');
    expect(result.servedBy).toBe('openrouter-capture');
  });

  it('with both keys, Google answers and OpenRouter is never called', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      urls.push(String(input instanceof Request ? input.url : input));
      return geminiReply('google');
    }) as unknown as typeof fetch;
    const result = await callModel(req('skeypr-capture'), { gemini: 'AIza-x', openrouter: 'sk-or-x' }, fetchImpl);
    expect(result.servedBy).toBe('skeypr-capture');
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('generativelanguage.googleapis.com');
  });

  it('throws when no provider key is configured at all', async () => {
    await expect(callModel(req('skeypr-capture'), {})).rejects.toBeInstanceOf(BadRequestError);
  });

  it('reports which providers are reachable, Google first', () => {
    expect(availableProviders({ gemini: 'g', openrouter: 'o' })).toEqual(['gemini', 'openrouter']);
    expect(availableProviders({ openrouter: 'o' })).toEqual(['openrouter']);
    expect(availableProviders({})).toEqual([]);
  });

  it('every logical route the app can ask for is served by Google', () => {
    for (const name of ['skeypr-capture', 'skeypr-reason']) {
      for (const link of resolveChain(name)) expect(link.route.provider, link.name).toBe('gemini');
    }
  });

  it('treats a retired-model 404 as retryable, and a 401 as not', () => {
    expect(isRetryableUpstream(404)).toBe(true);
    expect(isRetryableUpstream(429)).toBe(true);
    expect(isRetryableUpstream(503)).toBe(true);
    expect(isRetryableUpstream(401)).toBe(false);
    expect(isRetryableUpstream(400)).toBe(false);
  });

  it('every fallback named in the route table actually exists', () => {
    for (const [name, route] of Object.entries(MODEL_ROUTES)) {
      for (const next of route.fallback ?? []) {
        expect(MODEL_ROUTES[next], `${name} -> ${next}`).toBeDefined();
      }
    }
    for (const target of Object.values(PROVIDER_DEFAULT)) {
      expect(MODEL_ROUTES[target], `PROVIDER_DEFAULT -> ${target}`).toBeDefined();
    }
  });
});

describe('Gemini request shaping', () => {
  it('adapts a strict JSON Schema to what responseSchema accepts, and asks for JSON', () => {
    const schema = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      title: 'capture',
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['event', 'reminder'] },
              date: { type: ['string', 'null'], description: 'yyyy-mm-dd' },
              repeat: { type: 'object', properties: { every: { type: 'integer' } }, additionalProperties: false },
            },
            required: ['kind'],
            additionalProperties: false,
          },
        },
      },
      required: ['items'],
      additionalProperties: false,
    };
    const body = toGeminiBody({
      model: 'skeypr-capture',
      messages: [{ role: 'user', content: 'hi' }],
      maxOutputTokens: 256,
      json: true,
      jsonSchema: schema,
    }) as Record<string, any>;
    const cfg = body.generationConfig;
    expect(cfg.responseMimeType).toBe('application/json');
    expect(JSON.stringify(cfg.responseSchema)).not.toContain('additionalProperties');
    expect(JSON.stringify(cfg.responseSchema)).not.toContain('$schema');
    expect(cfg.responseSchema.title).toBeUndefined();
    const item = cfg.responseSchema.properties.items.items;
    expect(item.properties.kind).toEqual({ type: 'string', enum: ['event', 'reminder'] });
    expect(item.properties.date).toEqual({ type: 'string', nullable: true, description: 'yyyy-mm-dd' });
    expect(item.properties.repeat.properties.every).toEqual({ type: 'integer' });
    expect(item.required).toEqual(['kind']);
  });

  it('a plain json:true request asks for JSON without a schema', () => {
    const body = toGeminiBody({
      model: 'skeypr-capture',
      messages: [{ role: 'user', content: 'hi' }],
      maxOutputTokens: 256,
      json: true,
    }) as Record<string, any>;
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.generationConfig.responseSchema).toBeUndefined();
  });
});

describe('OpenRouter request and response shaping', () => {
  it('sends an ENFORCED json schema, not a polite request for JSON', () => {
    const body = toOpenRouterBody(
      {
        model: 'skeypr-capture',
        system: 'be brief',
        messages: [{ role: 'user', content: 'hi' }],
        maxOutputTokens: 512,
        json: true,
        jsonSchema: { type: 'object' },
      },
      'google/gemma-4-26b-a4b-it',
    ) as Record<string, any>;

    expect(body.model).toBe('google/gemma-4-26b-a4b-it');
    expect(body.messages[0]).toEqual({ role: 'system', content: 'be brief' });
    expect(body.response_format.type).toBe('json_schema');
    expect(body.response_format.json_schema.strict).toBe(true);
  });

  it('surfaces an error returned inside a 200 body', () => {
    expect(() =>
      parseOpenRouterResponse({ error: { code: 429, message: 'rate limited' } }),
    ).toThrow(UpstreamError);
  });

  it('reads text and usage out of a normal reply', () => {
    const result = parseOpenRouterResponse({
      choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 11, completion_tokens: 4 },
    });
    expect(result.text).toBe('{"ok":true}');
    expect(result.promptTokens).toBe(11);
    expect(result.outputTokens).toBe(4);
  });

  it('treats an empty completion as a real outcome, not a crash', () => {
    expect(() =>
      parseOpenRouterResponse({ choices: [{ message: { content: '' }, finish_reason: 'length' }] }),
    ).toThrow(/returned nothing \(length\)/);
  });
});
