import { buildSystemPrompt, CAPTURE_JSON_SCHEMA, type RawCloudItem } from './captureSchema';
import { requireConsent, scrubForCloudIndexed } from './privacy';

export { buildSystemPrompt } from './captureSchema';

/**
 * Cloud capture — turn a typed phrase into calendar items via the Skeypr relay.
 *
 * The app NEVER holds a model key and never names a model vendor. It asks the
 * relay for a LOGICAL model (`skeypr-capture`); the Worker decides which
 * provider serves it. That indirection is not decoration: on 2026-08-26 two of
 * three Gemini model ids that had been hard-coded returned 404 because Google
 * retired the 2.5 line. Had those ids shipped in a binary, every install would
 * have broken at once with no way to patch short of a release.
 *
 * The deterministic parser in ./captureText runs FIRST and this is only reached
 * when it comes back with nothing confident. So a network failure here is never
 * worse than the behaviour that shipped before.
 */

import { BYO_MODEL, BYO_TOKEN, anthropicMessages, closedSchema, replyText, stripFence } from './byoKey';

export const RELAY_URL = process.env.EXPO_PUBLIC_RELAY_URL ?? 'https://skeypr-relay.skeypr.workers.dev';

/** Logical model name. Never a vendor id. */
export const CAPTURE_MODEL = 'skeypr-capture';

/**
 * The logical model for entries the small one mishandles: a list of people,
 * several lines, an instruction about the text around it. About three times
 * the price per call, so it is asked only for those (see nameList.isHardCapture).
 */
export const REASON_MODEL = 'skeypr-reason';

/** Past this, a user waiting on the Add tab has decided it is broken. */
export const CAPTURE_TIMEOUT_MS = 8_000;
/** The reasoning model reads more and thinks longer; a list is worth the wait. */
export const REASON_TIMEOUT_MS = 20_000;

/** Put device-held details back into every string of a parsed reply. */
function restoreDeep<T>(value: T, restore: (s: string) => string): T {
  if (typeof value === 'string') return restore(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => restoreDeep(v, restore)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = restoreDeep(v, restore);
    return out as T;
  }
  return value;
}

/** Relay unreachable, slow, rate-limited or broken: fall back to the parser, quietly. */
export class CloudUnavailableError extends Error {}
/** The account's daily allowance is spent. The user should be told, with the way out. */
export class CloudQuotaError extends Error {
  constructor(
    message: string,
    readonly allowance: CloudAllowance | null = null,
    readonly upgradeable = false,
  ) {
    super(message);
  }
}
/** Skeypr AI is paused for everyone until `resetsAt` (the global daily spend switch). */
export class CloudPausedError extends Error {
  constructor(
    message: string,
    readonly resetsAt: number | null = null,
  ) {
    super(message);
  }
}

/** What the relay says is left today, on every reply. */
export interface CloudAllowance {
  tier: 'free' | 'plus';
  used: number;
  limit: number;
  remaining: number;
  resetsAt: number;
}

export interface CloudCaptureResponse {
  items: RawCloudItem[];
  /** Which route answered — differs from CAPTURE_MODEL when a fallback took over. */
  servedBy?: string;
  allowance?: CloudAllowance;
}

function readAllowance(raw: unknown): CloudAllowance | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    tier: o.tier === 'plus' ? 'plus' : 'free',
    used: num(o.used),
    limit: num(o.limit),
    remaining: num(o.remaining),
    resetsAt: num(o.resetsAt),
  };
}

/** What `/ai/generate` hands back once the status has been read. */
export interface RelayCompletion {
  text: string;
  servedBy?: string;
  allowance: CloudAllowance | null;
}

/**
 * One call to the relay's `/ai/generate`, with the refusals mapped to the
 * errors every caller already handles. Consent and scrubbing are the
 * caller's: this only carries what it is given.
 */
export async function relayGenerate(
  body: Record<string, unknown>,
  accessToken: string,
  options: { timeoutMs: number; signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<RelayCompletion> {
  if (accessToken === BYO_TOKEN) return byoGenerate(body, options);
  const doFetch = options.fetchImpl ?? fetch;
  // Caller-supplied signal wins; otherwise our own deadline.
  const controller = options.signal ? null : new AbortController();
  const timer = controller ? setTimeout(() => controller.abort(), options.timeoutMs) : null;

  let response: Response;
  try {
    response = await doFetch(`${RELAY_URL}/ai/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
      signal: options.signal ?? controller!.signal,
      body: JSON.stringify(body),
    });
  } catch (error) {
    throw new CloudUnavailableError(
      error instanceof Error && error.name === 'AbortError' ? 'capture timed out' : 'network unreachable',
    );
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!response.ok) {
    let detail: Record<string, unknown> = {};
    try {
      detail = (await response.json()) as Record<string, unknown>;
    } catch {
      // no body: treat by status alone
    }
    // 429 daily_cap is the one the user must hear about; a rate limit is a
    // silent fallback; ai_paused is everyone's, until midnight UTC.
    if (response.status === 429 && detail.error === 'daily_cap') {
      throw new CloudQuotaError('daily AI allowance used up', readAllowance(detail.allowance), detail.upgradeable === true);
    }
    if (response.status === 503 && detail.error === 'ai_paused') {
      throw new CloudPausedError('Skeypr AI is paused', Number.isFinite(Number(detail.resetsAt)) ? Number(detail.resetsAt) : null);
    }
    throw new CloudUnavailableError(`relay returned ${response.status}${detail.error ? ` ${String(detail.error)}` : ''}`);
  }

  let parsed: { text?: string; servedBy?: string; allowance?: unknown };
  try {
    parsed = (await response.json()) as typeof parsed;
  } catch {
    throw new CloudUnavailableError('relay returned non-JSON');
  }
  if (!parsed.text) throw new CloudUnavailableError('relay returned an empty completion');
  return { text: parsed.text, servedBy: parsed.servedBy, allowance: readAllowance(parsed.allowance) };
}

/**
 * The same one shot call, made with the person's own Anthropic key instead of
 * the relay. A parse needs no reasoning: thinking stays off and effort low.
 * Every failure is the quiet kind, so the parser takes the entry.
 */
async function byoGenerate(
  body: Record<string, unknown>,
  options: { timeoutMs: number; signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<RelayCompletion> {
  const schema = body.jsonSchema;
  const result = await anthropicMessages(
    {
      model: BYO_MODEL,
      max_tokens: Number(body.maxOutputTokens) || 1024,
      thinking: { type: 'between_tools' },
      output_config: { effort: 'low', ...(schema ? { format: { type: 'json_schema', schema: closedSchema(schema) } } : {}) },
      ...(typeof body.system === 'string' ? { system: body.system } : {}),
      messages: body.messages,
    },
    options,
  );
  if (!result.ok) {
    throw new CloudUnavailableError(result.status === 401 ? 'your Anthropic key was rejected' : `Anthropic returned ${result.reason}`);
  }
  if (result.json.stop_reason === 'refusal') throw new CloudUnavailableError('the model declined');
  const text = stripFence(replyText(result.json));
  if (!text) throw new CloudUnavailableError('Anthropic returned an empty completion');
  return { text, servedBy: BYO_MODEL, allowance: null };
}

/**
 * Ask the relay to classify one phrase.
 *
 * Throws CloudUnavailableError for anything the caller should treat as "fall
 * back to the parser", and CloudQuotaError when the subject is out of included
 * actions — that one the user should actually be told about.
 *
 * Two things happen before the phrase leaves the device, and both used to be
 * missing: consent is checked (ConsentRequiredError propagates — it is not a
 * "fall back quietly" condition, it means the user never agreed to this), and
 * the text is scrubbed of PII. `privacy.ts` said every cloud path must call
 * both; this is the only cloud path, and it called neither.
 */
export async function classifyViaCloud(
  text: string,
  accessToken: string,
  options: {
    now?: Date;
    timezone?: string;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    /** Ask the reasoning model, with its longer deadline and larger reply. */
    hard?: boolean;
  } = {},
): Promise<CloudCaptureResponse> {
  const now = options.now ?? new Date();
  const timezone =
    options.timezone ??
    (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC');
  // Fail closed: consent defaults to false and a storage error keeps it false.
  await requireConsent('skeyprCloud');
  // The scrub is a backstop, not a promise — it strips what it recognises.
  // What actually keeps this small is that only the transcript is ever sent;
  // the audio never leaves the device at all.
  // Emails and numbers go out as numbered placeholders and are put back below.
  const scrubbed = scrubForCloudIndexed(text);
  const outbound = scrubbed.text;
  const hard = options.hard === true;

  const body = await relayGenerate(
    {
      model: hard ? REASON_MODEL : CAPTURE_MODEL,
      system: buildSystemPrompt(now, timezone),
      messages: [{ role: 'user', content: outbound }],
      maxOutputTokens: hard ? 2048 : 1024,
      temperature: 0,
      json: true,
      jsonSchema: CAPTURE_JSON_SCHEMA,
    },
    accessToken,
    { timeoutMs: hard ? REASON_TIMEOUT_MS : CAPTURE_TIMEOUT_MS, signal: options.signal, fetchImpl: options.fetchImpl },
  );

  let parsed: { items?: unknown };
  try {
    parsed = JSON.parse(body.text) as { items?: unknown };
  } catch {
    // A schema-enforced provider should not do this, but a fallback route on a
    // weaker model can. Treat it as unavailable, not as a crash.
    throw new CloudUnavailableError('model returned unparseable JSON');
  }

  const allowance = body.allowance;
  return {
    items: Array.isArray(parsed.items) ? restoreDeep(parsed.items as RawCloudItem[], scrubbed.restore) : [],
    servedBy: body.servedBy,
    ...(allowance ? { allowance } : {}),
  };
}
