import * as SecureStore from 'expo-secure-store';

/**
 * Bring your own keys.
 *
 * Optional. With no key stored, every AI call goes through the Skeypr relay
 * exactly as before. With one stored, capture, event notes, translation and
 * the agent call Anthropic straight from the phone: the relay never sees the
 * text, there is no daily allowance, and the person's own Anthropic account
 * pays. The key lives in the keychain (this device only, unlocked only) and
 * leaves it only in the x-api-key header to api.anthropic.com. It is never
 * logged, never put in an error message and never synced.
 *
 * Consent and the scrub stay where they are: in the callers, before any text
 * reaches this file.
 */

const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

/**
 * The keys a person can bring. Anthropic runs capture, event notes,
 * translation, contact scan and the agent. Gemini runs live voice. ElevenLabs
 * runs the second voice engine, which also needs the id of an agent the
 * person set up in their own ElevenLabs account.
 */
export type ByoProvider = 'anthropic' | 'gemini' | 'elevenlabs' | 'elevenlabsAgent';
export const BYO_PROVIDERS: ByoProvider[] = ['anthropic', 'gemini', 'elevenlabs', 'elevenlabsAgent'];

const STORE: Record<ByoProvider, string> = {
  anthropic: 'skeypr_byo_anthropic_key',
  gemini: 'skeypr_byo_gemini_key',
  elevenlabs: 'skeypr_byo_eleven_key',
  elevenlabsAgent: 'skeypr_byo_eleven_agent',
};

const SHAPE: Record<ByoProvider, RegExp> = {
  anthropic: /^sk-ant-[A-Za-z0-9_-]{20,}$/,
  gemini: /^AIza[0-9A-Za-z_-]{35}$/,
  elevenlabs: /^(sk_)?[A-Za-z0-9]{32,}$/,
  elevenlabsAgent: /^[A-Za-z0-9_-]{8,}$/,
};

/** Passed where a relay token would be, so callers keep one code path. Never sent anywhere. */
export const BYO_TOKEN = 'skeypr-byo-key';

/** The model the relay runs the agent on, so a key holder gets the same behaviour. */
export const BYO_MODEL = 'claude-sonnet-5-5';

export const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

const cache: Partial<Record<ByoProvider, string | null>> = {};

export function isProviderKeyShape(provider: ByoProvider, value: string): boolean {
  return SHAPE[provider].test(value.trim());
}

export async function getProviderKey(provider: ByoProvider): Promise<string | null> {
  if (cache[provider] !== undefined) return cache[provider] ?? null;
  let value: string | null;
  try {
    value = (await SecureStore.getItemAsync(STORE[provider], OPTS)) || null;
  } catch {
    value = null;
  }
  cache[provider] = value;
  return value;
}

export async function setProviderKey(provider: ByoProvider, value: string): Promise<void> {
  const trimmed = value.trim();
  if (!isProviderKeyShape(provider, trimmed)) throw new Error(`not a valid ${provider} value`);
  await SecureStore.setItemAsync(STORE[provider], trimmed, OPTS);
  cache[provider] = trimmed;
}

export async function clearProviderKey(provider: ByoProvider): Promise<void> {
  await SecureStore.deleteItemAsync(STORE[provider], OPTS).catch(() => undefined);
  cache[provider] = null;
}

/** For tests: forget what was read so the next call reads the store again. */
export function resetByoKeyCache(): void {
  for (const p of BYO_PROVIDERS) delete cache[p];
}

export const isByoKeyShape = (key: string) => isProviderKeyShape('anthropic', key);
export const getByoKey = () => getProviderKey('anthropic');
export const setByoKey = (key: string) => setProviderKey('anthropic', key);
export const clearByoKey = () => clearProviderKey('anthropic');

/** True when either voice engine can run on the person's own keys. */
export async function hasByoVoice(): Promise<boolean> {
  if (await getProviderKey('gemini')) return true;
  return !!(await getProviderKey('elevenlabs')) && !!(await getProviderKey('elevenlabsAgent'));
}

/**
 * The credential an AI call should carry: the BYO marker when a key is stored
 * (it wins over the relay, signed in or not), otherwise the relay token.
 */
export async function aiToken(getIdToken: () => Promise<string | null>): Promise<string | null> {
  if (await getByoKey()) return BYO_TOKEN;
  return getIdToken().catch(() => null);
}

/**
 * Structured outputs want every object closed. The capture and notes schemas
 * were written open; close them on the way out instead of changing what the
 * relay is sent.
 */
export function closedSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(closedSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    out[k] = k === 'properties' && v && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([p, s]) => [p, closedSchema(s)]))
      : closedSchema(v);
  }
  if (out.type === 'object' && out.additionalProperties === undefined) out.additionalProperties = false;
  return out;
}

export type ByoResult =
  | { ok: true; json: Record<string, unknown> }
  /** status 0 is a network failure or the deadline; 401 is a rejected key. */
  | { ok: false; status: number; reason: string };

/** One Messages API call with the stored key. Never throws, never echoes the key. */
export async function anthropicMessages(
  body: Record<string, unknown>,
  options: { timeoutMs: number; signal?: AbortSignal; fetchImpl?: typeof fetch; betas?: string[] },
): Promise<ByoResult> {
  const key = await getByoKey();
  if (!key) return { ok: false, status: 401, reason: 'no key stored' };
  const doFetch = options.fetchImpl ?? fetch;
  const controller = options.signal ? null : new AbortController();
  const timer = controller ? setTimeout(() => controller.abort(), options.timeoutMs) : null;
  let response: Response;
  try {
    response = await doFetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        ...(options.betas?.length ? { 'anthropic-beta': options.betas.join(',') } : {}),
      },
      signal: options.signal ?? controller!.signal,
      body: JSON.stringify(body),
    });
  } catch (error) {
    return { ok: false, status: 0, reason: error instanceof Error && error.name === 'AbortError' ? 'timed out' : 'network unreachable' };
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!response.ok) {
    let type = '';
    try {
      const detail = (await response.json()) as { error?: { type?: unknown } };
      type = typeof detail.error?.type === 'string' ? detail.error.type : '';
    } catch {
      // status alone
    }
    return { ok: false, status: response.status, reason: type || `status ${response.status}` };
  }
  try {
    return { ok: true, json: (await response.json()) as Record<string, unknown> };
  } catch {
    return { ok: false, status: 502, reason: 'non-JSON reply' };
  }
}

/** Every text block of a Messages reply, joined. */
export function replyText(json: Record<string, unknown>): string {
  const blocks = Array.isArray(json.content) ? json.content : [];
  return blocks
    .map((b) => (b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' ? String((b as { text?: unknown }).text ?? '') : ''))
    .join('');
}

/** Models sometimes fence JSON even when asked not to. */
export function stripFence(text: string): string {
  const m = text.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  return m ? m[1] : text.trim();
}
