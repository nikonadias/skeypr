/**
 * Managed model proxy — Skeypr holds the model key, users never do.
 *
 * The key lives in the Worker as a secret. A caller identifies itself with a
 * Firebase ID token (src/auth.ts); its account id is the metering subject
 * (src/metering.ts, MeterDO) and the billing subject (src/billing.ts). The
 * app only ever asks for a LOGICAL model name; this file maps it to a
 * provider and that provider's own id.
 *
 * Everything in this file except `callGemini` / `callOpenRouter` is pure, so
 * the validation, allowlisting and error mapping are unit-testable without a
 * live model.
 */

/**
 * Providers the Worker can call. The API key for each is a Worker secret; the
 * client never learns which provider served a request, only which LOGICAL model
 * it asked for.
 */
export type Provider = 'gemini' | 'openrouter';

/**
 * Where a logical model name actually goes.
 *
 * Clients ask for a stable name like `skeypr-capture`. The Worker maps it to a
 * provider and that provider's own id. This indirection is the point: on
 * 2026-08-26 two of the three model ids hard-coded here 404'd, because Gemini
 * had moved to the 3.x line and retired 2.5 — and every one of those ids was
 * baked into a shipped iOS binary. Names the app knows must never be names a
 * vendor controls.
 *
 * `fallback` is tried, in order, when the primary fails with a retryable error
 * (429, 5xx, timeout). A 404 from a retired model is also retryable here, on
 * purpose: it is exactly the failure that stranded the app before.
 */
export interface ModelRoute {
  provider: Provider;
  /** The id this provider knows the model by. */
  upstreamId: string;
  /** Logical names to try if this route fails retryably. */
  fallback?: string[];
}

/**
 * The configuration is Google's Gemini API, direct (Eli, 2026-09-20: "just use
 * google api key not openrouter"). Every logical route below points at
 * Google; the privacy policy names Google and nobody else in this path.
 * Ids are from ai.google.dev/gemini-api/docs/models on 2026-09-20; a retired
 * id 404s, which is retryable here, so the chain walks on to the next one and
 * ends on the `-latest` alias Google repoints itself.
 */
export const MODEL_ROUTES: Record<string, ModelRoute> = {
  /**
   * The capture classifier: turn a typed phrase into calendar items. Short
   * prompt, small JSON answer, called on every Add. Cost per call dominates,
   * so this points at the cheapest current Flash-Lite that takes a response
   * schema, then the cheaper previous generation, then the alias.
   */
  'skeypr-capture': {
    provider: 'gemini',
    upstreamId: 'gemini-3.1-flash-lite',
    fallback: ['skeypr-capture-alt', 'gemini-flash-latest'],
  },
  'skeypr-capture-alt': {
    provider: 'gemini',
    upstreamId: 'gemini-2.5-flash-lite',
  },
  /** Longer-form work — the weekly debrief. Quality over cost. */
  'skeypr-reason': {
    provider: 'gemini',
    upstreamId: 'gemini-3.8-flash',
    fallback: ['skeypr-reason-alt', 'gemini-flash-latest'],
  },
  'skeypr-reason-alt': {
    provider: 'gemini',
    upstreamId: 'gemini-3.5-flash-lite',
  },
  /**
   * The alias Google hot-swaps to the newest Flash. It survived the 2026-08-26
   * retirement of the pinned 2.5 ids, so it closes every chain.
   */
  'gemini-flash-latest': { provider: 'gemini', upstreamId: 'gemini-flash-latest' },

  /**
   * OpenRouter is no longer the configuration, but the provider code stays
   * and this route keeps an OpenRouter-only deployment answering (see
   * PROVIDER_DEFAULT). Not reachable from any Gemini chain.
   */
  'openrouter-capture': {
    provider: 'openrouter',
    upstreamId: 'google/gemma-4-26b-a4b-it',
  },
};

/**
 * Last resort per provider, used when NOTHING in a requested model's chain can
 * be reached with the keys configured. A deployment holding only an OpenRouter
 * key must still answer a request for `skeypr-capture` — otherwise a route
 * change silently breaks every existing install until the other secret is set.
 */
export const PROVIDER_DEFAULT: Record<Provider, string> = {
  gemini: 'skeypr-capture',
  openrouter: 'openrouter-capture',
};

/** Models a client may ask for. Anything else is rejected — cost control. */
export const ALLOWED_MODELS = Object.keys(MODEL_ROUTES) as readonly string[];
export type AllowedModel = string;
export const DEFAULT_MODEL = 'skeypr-capture';

export function routeFor(model: string): ModelRoute | undefined {
  return MODEL_ROUTES[model];
}

/**
 * Resolve a logical name to the chain of routes to try, primary first.
 * Cycles and repeats are dropped so a mis-edited table cannot loop forever.
 */
export function resolveChain(model: string, depth = 0): { name: string; route: ModelRoute }[] {
  const route = MODEL_ROUTES[model];
  if (!route || depth > 4) return [];
  const chain = [{ name: model, route }];
  for (const next of route.fallback ?? []) {
    for (const link of resolveChain(next, depth + 1)) {
      if (!chain.some((c) => c.name === link.name)) chain.push(link);
    }
  }
  return chain;
}

/** Hard caps so one client cannot run up an unbounded bill. */
export const MAX_PROMPT_CHARS = 24_000;
export const MAX_MESSAGES = 40;
export const MAX_OUTPUT_TOKENS = 2_048;
/**
 * Floor for maxOutputTokens. The 2.5-family models think before answering and
 * those thinking tokens are charged against this same budget — a trivial
 * prompt measured 88 thinking tokens for a 3-token answer. So a caller asking
 * for, say, 30 tokens gets finishReason MAX_TOKENS and NO text at all. Small
 * values are raised to this floor rather than honoured into an empty reply.
 */
export const MIN_OUTPUT_TOKENS = 512;
/** A response schema is structure, not payload — keep it small. */
export const MAX_SCHEMA_CHARS = 8_000;

/**
 * A file the model should look at: an image, a PDF, or a vcard/plain-text blob,
 * carried as base64. Only Gemini routes accept these (they are natively
 * multimodal); a request that pairs an attachment with a non-Gemini model is
 * rejected rather than silently dropping the file.
 */
export interface Attachment {
  mimeType: string;
  /** base64, no data: prefix. */
  data: string;
}

/** What the models can actually read. Everything else is refused at the door. */
export const ATTACHMENT_MIME_ALLOWED = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/heic',
  'image/heif',
  'application/pdf',
  'text/vcard',
  'text/x-vcard',
  'text/plain',
]);

/** Caps: a few files, each modest, so one request cannot blow the sub-request budget. */
export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  attachments?: Attachment[];
}

export interface GenerateRequest {
  model: AllowedModel;
  system?: string;
  messages: ChatMessage[];
  maxOutputTokens: number;
  temperature?: number;
  /** Ask the model for raw JSON (used by the classifiers). */
  json: boolean;
  /**
   * Optional JSON Schema the reply must conform to. The app's classifiers rely
   * on this for structure; without it they get free-form JSON and parse errors.
   */
  jsonSchema?: Record<string, unknown>;
}

export class BadRequestError extends Error {}

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/** Validate the attachments on one message: allowed types, real base64, sane size. */
function parseAttachments(raw: unknown, msgIndex: number): Attachment[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new BadRequestError(`messages[${msgIndex}].attachments must be an array`);
  return raw.map((a, j) => {
    if (!a || typeof a !== 'object') throw new BadRequestError(`messages[${msgIndex}].attachments[${j}] must be an object`);
    const at = a as Record<string, unknown>;
    const mimeType = typeof at.mimeType === 'string' ? at.mimeType.trim().toLowerCase() : '';
    const data = typeof at.data === 'string' ? at.data : '';
    if (!ATTACHMENT_MIME_ALLOWED.has(mimeType)) {
      throw new BadRequestError(`messages[${msgIndex}].attachments[${j}] has an unsupported type "${mimeType}"`);
    }
    if (!data || !BASE64_RE.test(data)) {
      throw new BadRequestError(`messages[${msgIndex}].attachments[${j}].data must be base64`);
    }
    return { mimeType, data };
  });
}

export function isAllowedModel(value: string): value is AllowedModel {
  return (ALLOWED_MODELS as readonly string[]).includes(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/**
 * Validate and normalize an untrusted request body. Rejects unknown models,
 * empty conversations, and anything over the size caps rather than trimming
 * silently — a caller that exceeds a limit should know.
 */
export function parseGenerateRequest(raw: unknown): GenerateRequest {
  if (!raw || typeof raw !== 'object') throw new BadRequestError('body must be a JSON object');
  const body = raw as Record<string, unknown>;

  const requestedModel = asString(body.model) ?? DEFAULT_MODEL;
  if (!isAllowedModel(requestedModel)) {
    throw new BadRequestError(
      `unsupported model "${requestedModel}" — allowed: ${ALLOWED_MODELS.join(', ')}`,
    );
  }
  const model: AllowedModel = requestedModel;

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    throw new BadRequestError('messages must be a non-empty array');
  }
  if (body.messages.length > MAX_MESSAGES) {
    throw new BadRequestError(`too many messages (max ${MAX_MESSAGES})`);
  }

  let attachmentCount = 0;
  let attachmentBytes = 0;
  const messages: ChatMessage[] = body.messages.map((m, i) => {
    if (!m || typeof m !== 'object') throw new BadRequestError(`messages[${i}] must be an object`);
    const entry = m as Record<string, unknown>;
    const role = entry.role === 'assistant' ? 'assistant' : 'user';
    const content = asString(entry.content);
    if (!content) throw new BadRequestError(`messages[${i}].content must be a non-empty string`);
    const attachments = parseAttachments(entry.attachments, i);
    attachmentCount += attachments.length;
    for (const a of attachments) attachmentBytes += Math.floor((a.data.length * 3) / 4);
    return attachments.length ? { role, content, attachments } : { role, content };
  });
  if (attachmentCount > MAX_ATTACHMENTS) throw new BadRequestError(`too many attachments (max ${MAX_ATTACHMENTS})`);
  if (attachmentBytes > MAX_ATTACHMENT_BYTES) throw new BadRequestError(`attachments too large (max ${MAX_ATTACHMENT_BYTES} bytes)`);
  if (attachmentCount > 0 && routeFor(model)?.provider !== 'gemini') {
    throw new BadRequestError(`attachments need a Gemini model; "${model}" cannot read files`);
  }

  const system = asString(body.system);
  const totalChars =
    (system?.length ?? 0) + messages.reduce((sum, m) => sum + m.content.length, 0);
  if (totalChars > MAX_PROMPT_CHARS) {
    throw new BadRequestError(`prompt too long (${totalChars} chars, max ${MAX_PROMPT_CHARS})`);
  }

  const requested = Number(body.maxOutputTokens);
  const maxOutputTokens =
    Number.isFinite(requested) && requested > 0
      ? Math.min(Math.max(Math.floor(requested), MIN_OUTPUT_TOKENS), MAX_OUTPUT_TOKENS)
      : MAX_OUTPUT_TOKENS;

  const temp = Number(body.temperature);
  const temperature = Number.isFinite(temp) ? Math.min(2, Math.max(0, temp)) : undefined;

  let jsonSchema: Record<string, unknown> | undefined;
  if (body.jsonSchema !== undefined && body.jsonSchema !== null) {
    if (typeof body.jsonSchema !== 'object' || Array.isArray(body.jsonSchema)) {
      throw new BadRequestError('jsonSchema must be a JSON Schema object');
    }
    if (JSON.stringify(body.jsonSchema).length > MAX_SCHEMA_CHARS) {
      throw new BadRequestError(`jsonSchema too large (max ${MAX_SCHEMA_CHARS} chars)`);
    }
    jsonSchema = body.jsonSchema as Record<string, unknown>;
  }

  return {
    model,
    system,
    messages,
    maxOutputTokens,
    temperature,
    json: body.json === true || jsonSchema !== undefined,
    jsonSchema,
  };
}

/** Shape the Generative Language API expects. */
/**
 * Keywords Gemini's `responseSchema` (an OpenAPI 3.0 subset) does not accept.
 * A client's JSON Schema may carry them for OpenRouter's strict mode; sending
 * them to Google is a 400 on every call, which is the kind of failure that
 * would read as "AI is broken" rather than "one keyword". Dropping
 * `additionalProperties` only loosens what the model may add; the app's
 * normaliser ignores unknown fields anyway.
 */
const GEMINI_SCHEMA_UNSUPPORTED = new Set(['additionalProperties', '$schema', '$id', 'title', 'default', 'examples']);

/** A JSON Schema → what Gemini's responseSchema accepts, recursively. */
export function toGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (GEMINI_SCHEMA_UNSUPPORTED.has(key)) continue;
    if (key === 'type' && Array.isArray(value)) {
      // ["string", "null"] → type: "string", nullable: true
      const types = value.filter((t) => t !== 'null');
      out.type = types.length === 1 ? types[0] : types;
      if (types.length !== value.length) out.nullable = true;
      continue;
    }
    if (key === 'properties' && value && typeof value === 'object') {
      out.properties = Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, toGeminiSchema(v)]),
      );
      continue;
    }
    out[key] = key === 'items' || key === 'anyOf' || key === 'oneOf' ? toGeminiSchema(value) : value;
  }
  return out;
}

export function toGeminiBody(request: GenerateRequest): Record<string, unknown> {
  return {
    contents: request.messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      // The text first, then any files, which is the order Gemini reads best.
      parts: [
        { text: m.content },
        ...(m.attachments ?? []).map((a) => ({ inlineData: { mimeType: a.mimeType, data: a.data } })),
      ],
    })),
    ...(request.system ? { systemInstruction: { parts: [{ text: request.system }] } } : {}),
    generationConfig: {
      maxOutputTokens: request.maxOutputTokens,
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.json || request.jsonSchema ? { responseMimeType: 'application/json' } : {}),
      ...(request.jsonSchema ? { responseSchema: toGeminiSchema(request.jsonSchema) } : {}),
    },
  };
}

export interface GenerateResult {
  text: string;
  /** Token counts when the provider reports them (for future per-token metering). */
  promptTokens?: number;
  outputTokens?: number;
  /**
   * Thinking tokens. Billed, but invisible in the answer — without this the
   * reported cost of a reply looks ~30x cheaper than it was.
   */
  thoughtTokens?: number;
}

/** Pull the text out of a Gemini response, tolerating missing/blocked parts. */
export function parseGeminiResponse(raw: unknown): GenerateResult {
  const body = (raw ?? {}) as Record<string, unknown>;
  const candidates = Array.isArray(body.candidates) ? body.candidates : [];
  const first = (candidates[0] ?? {}) as Record<string, unknown>;
  const content = (first.content ?? {}) as Record<string, unknown>;
  const parts = Array.isArray(content.parts) ? content.parts : [];
  const text = parts
    .map((p) => (p && typeof p === 'object' ? asString((p as Record<string, unknown>).text) : undefined))
    .filter((t): t is string => !!t)
    .join('');

  const usage = (body.usageMetadata ?? {}) as Record<string, unknown>;
  const promptTokens = Number(usage.promptTokenCount);
  const outputTokens = Number(usage.candidatesTokenCount);
  const thoughtTokens = Number(usage.thoughtsTokenCount);

  if (!text) {
    // A blocked or empty completion is a real outcome, not a crash: say so.
    // MAX_TOKENS here almost always means thinking consumed the whole budget —
    // hence MIN_OUTPUT_TOKENS above.
    const reason = asString(first.finishReason) ?? 'no content returned';
    throw new BadRequestError(`the model returned nothing (${reason})`);
  }
  return {
    text,
    ...(Number.isFinite(promptTokens) ? { promptTokens } : {}),
    ...(Number.isFinite(outputTokens) ? { outputTokens } : {}),
    ...(Number.isFinite(thoughtTokens) ? { thoughtTokens } : {}),
  };
}

/**
 * Remove the API key from any provider text before it can reach a client or a
 * log. The key is a Worker secret; it must never leave the Worker.
 */
export function scrubKey(text: string, apiKey: string): string {
  const key = apiKey.trim();
  if (!key) return text;
  return text.split(key).join('[redacted]');
}

/** Call Gemini. The only effectful function here. */
export async function callGemini(
  request: GenerateRequest,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GenerateResult> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${request.model}:generateContent`;
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(toGeminiBody(request)),
  });
  if (!response.ok) {
    const detail = scrubKey(await response.text().catch(() => ''), apiKey).slice(0, 300);
    throw new UpstreamError(response.status, detail);
  }
  return parseGeminiResponse(await response.json());
}

/** Shape an OpenAI-compatible provider expects (OpenRouter speaks this). */
export function toOpenRouterBody(request: GenerateRequest, upstreamId: string): Record<string, unknown> {
  const messages: { role: string; content: string }[] = [];
  if (request.system) messages.push({ role: 'system', content: request.system });
  for (const m of request.messages) messages.push({ role: m.role, content: m.content });

  return {
    model: upstreamId,
    messages,
    max_tokens: request.maxOutputTokens,
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(request.jsonSchema
      ? {
          // strict:true is what makes this an ENFORCED schema rather than a
          // polite request. Models without strict support are rejected by
          // OpenRouter rather than silently downgraded, which is what we want.
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'skeypr', strict: true, schema: request.jsonSchema },
          },
        }
      : request.json
        ? { response_format: { type: 'json_object' } }
        : {}),
  };
}

/** Pull the text out of an OpenAI-compatible response. */
export function parseOpenRouterResponse(raw: unknown): GenerateResult {
  const body = (raw ?? {}) as Record<string, unknown>;

  // OpenRouter reports upstream failures as a 200 with an `error` member.
  const inlineError = body.error as Record<string, unknown> | undefined;
  if (inlineError) {
    const code = Number(inlineError.code);
    throw new UpstreamError(
      Number.isFinite(code) && code >= 400 ? code : 502,
      asString(inlineError.message) ?? 'provider error',
    );
  }

  const choices = Array.isArray(body.choices) ? body.choices : [];
  const first = (choices[0] ?? {}) as Record<string, unknown>;
  const message = (first.message ?? {}) as Record<string, unknown>;
  const text = asString(message.content) ?? '';

  const usage = (body.usage ?? {}) as Record<string, unknown>;
  const promptTokens = Number(usage.prompt_tokens);
  const outputTokens = Number(usage.completion_tokens);
  const details = (usage.completion_tokens_details ?? {}) as Record<string, unknown>;
  const thoughtTokens = Number(details.reasoning_tokens);

  if (!text) {
    const reason = asString(first.finish_reason) ?? 'no content returned';
    throw new BadRequestError(`the model returned nothing (${reason})`);
  }
  return {
    text,
    ...(Number.isFinite(promptTokens) ? { promptTokens } : {}),
    ...(Number.isFinite(outputTokens) ? { outputTokens } : {}),
    ...(Number.isFinite(thoughtTokens) && thoughtTokens > 0 ? { thoughtTokens } : {}),
  };
}

/** Call OpenRouter. Effectful. */
export async function callOpenRouter(
  request: GenerateRequest,
  upstreamId: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GenerateResult> {
  const response = await fetchImpl('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
      // OpenRouter attributes traffic with these; they are not secrets.
      'HTTP-Referer': 'https://skeypr.com',
      'X-Title': 'Skeypr',
    },
    body: JSON.stringify(toOpenRouterBody(request, upstreamId)),
  });
  if (!response.ok) {
    const detail = scrubKey(await response.text().catch(() => ''), apiKey).slice(0, 300);
    throw new UpstreamError(response.status, detail);
  }
  return parseOpenRouterResponse(await response.json());
}

/**
 * A failure worth trying the next route for. 404 counts: a retired model id is
 * precisely the outage this fallback chain exists to survive.
 */
export function isRetryableUpstream(status: number): boolean {
  return status === 404 || status === 408 || status === 429 || status >= 500;
}

export interface ProviderKeys {
  gemini?: string;
  openrouter?: string;
}

/** Which providers we can actually reach, given the keys configured. */
/** Providers with a key, preferred first: Google direct, then OpenRouter. */
export function availableProviders(keys: ProviderKeys): Provider[] {
  const out: Provider[] = [];
  if (keys.gemini) out.push('gemini');
  if (keys.openrouter) out.push('openrouter');
  return out;
}

export interface ModelCallResult extends GenerateResult {
  /** The logical name that actually answered — may differ from what was asked. */
  servedBy: string;
  /** The provider's own id behind `servedBy`, for logs — never sent to a client. */
  upstreamId: string;
  /** How many routes were tried before one worked. */
  attempts: number;
}

/**
 * Try the requested model, then its fallbacks, until one answers. Routes whose
 * provider has no key configured are skipped rather than failed — an
 * OpenRouter-only deployment must still work, and so must a Gemini-only one.
 *
 * Throws the LAST error seen, so the client is told about the final failure
 * rather than the first.
 */
export async function callModel(
  request: GenerateRequest,
  keys: ProviderKeys,
  fetchImpl: typeof fetch = fetch,
): Promise<ModelCallResult> {
  const chain = resolveChain(request.model);
  if (chain.length === 0) throw new BadRequestError(`no route for model "${request.model}"`);

  let reachable = chain.filter((link) => keys[link.route.provider]);

  // Nothing in the chain is reachable: salvage with whatever provider we do
  // have a key for, rather than failing a request we could still serve.
  if (reachable.length === 0) {
    reachable = availableProviders(keys)
      .map((provider) => {
        const name = PROVIDER_DEFAULT[provider];
        const route = MODEL_ROUTES[name];
        return route ? { name, route } : null;
      })
      .filter((link): link is { name: string; route: ModelRoute } => link !== null);
  }

  if (reachable.length === 0) {
    throw new BadRequestError(
      `no provider key configured for "${request.model}" (needs ${[...new Set(chain.map((c) => c.route.provider))].join(' or ')})`,
    );
  }

  let lastError: unknown;
  let attempts = 0;
  for (const link of reachable) {
    attempts++;
    const { provider, upstreamId } = link.route;
    try {
      const result =
        provider === 'openrouter'
          ? await callOpenRouter(request, upstreamId, keys.openrouter!, fetchImpl)
          : await callGemini({ ...request, model: upstreamId }, keys.gemini!, fetchImpl);
      return { ...result, servedBy: link.name, upstreamId, attempts };
    } catch (error) {
      lastError = error;
      const retryable =
        error instanceof UpstreamError ? isRetryableUpstream(error.status) : !(error instanceof BadRequestError);
      if (!retryable) throw error;
    }
  }
  throw lastError;
}

export class UpstreamError extends Error {
  constructor(readonly status: number, detail: string) {
    super(`model provider error ${status}: ${detail}`);
  }
}

/**
 * Map an upstream failure to what the client should see. The provider's own
 * status codes must not pass through verbatim: a 401 from Gemini means OUR key
 * is wrong, which is a 502 from the client's point of view, not a hint to
 * re-authenticate.
 */
export function clientStatusForUpstream(status: number): number {
  if (status === 429) return 429; // genuinely rate limited — the client should back off
  if (status >= 500) return 502;
  return 502;
}
