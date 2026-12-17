import { BadRequestError, scrubKey, UpstreamError } from './ai';

/**
 * The Skeypr agent proxy: the app's Add sheet talks to Claude WITH TOOLS.
 *
 * Why a second endpoint beside /ai/generate. That one returns one JSON blob
 * from a schema and the app decides what to do with it, which is fine for a
 * phrase and useless for a conversation ("move my 3pm to 5", "what do I have
 * Thursday", "cancel the dentist"). Here the model is given the calendar as
 * tools. The relay stays stateless and holds the key; the APP runs the loop:
 * it executes each tool call on the phone (the data lives there) and posts
 * the results back as tool_result blocks until the model stops.
 *
 * Eli, 2026-10-31: "the ai model in skeypr is dog shit, it doesnt understand
 * anything and it cant tool call". Anthropic first (the house rule); Gemini
 * stays for the schema capture route and attachments.
 */

export const AGENT_MODEL = 'skeypr-agent';
/** The upstream id behind the logical name. Pinned; never sent to a client. */
export const AGENT_UPSTREAM = 'claude-sonnet-5-5';

export const AGENT_MAX_MESSAGES = 40;
export const AGENT_MAX_TOOLS = 24;
/** Raised from 60k on 2026-11-01: a week of get_schedule results plus history was tripping it, and the app read the 400 as offline. */
export const AGENT_MAX_CHARS = 200_000;
/**
 * Output budget per agent turn. Raised from 2048 on 2026-12-16: with thinking
 * on, the thinking tokens count against max_tokens, and a planning turn (a
 * week of blocks, a goal broken into steps) spent the whole budget before it
 * wrote a word or finished a tool call. The real eval had ten such turns in
 * 72 conversations. The pre-charge scales with this number and settle()
 * refunds what a turn did not use.
 */
export const AGENT_MAX_OUTPUT = 16_000;
/** What a request that names no budget gets. The app sends its own. */
export const AGENT_DEFAULT_OUTPUT = 8_000;
/** Stop reasons where an empty reply is an answer, not a fault: the app tells the person. */
const EMPTY_OK = new Set(['max_tokens', 'refusal']);

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };

export interface AgentMessage {
  role: 'user' | 'assistant';
  content: string | ContentBlock[];
}

export interface AgentTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface AgentRequest {
  system?: string;
  messages: AgentMessage[];
  tools: AgentTool[];
  maxOutputTokens: number;
}

export interface AgentResult {
  content: ContentBlock[];
  stopReason: string;
  promptTokens?: number;
  outputTokens?: number;
}

const asString = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);

function parseBlock(raw: unknown, where: string): ContentBlock {
  if (!raw || typeof raw !== 'object') throw new BadRequestError(`${where} must be an object`);
  const b = raw as Record<string, unknown>;
  if (b.type === 'text') {
    const text = asString(b.text);
    if (!text) throw new BadRequestError(`${where}.text must be a non-empty string`);
    return { type: 'text', text };
  }
  if (b.type === 'tool_use') {
    const id = asString(b.id);
    const name = asString(b.name);
    if (!id || !name) throw new BadRequestError(`${where} tool_use needs id and name`);
    const input = b.input && typeof b.input === 'object' && !Array.isArray(b.input) ? (b.input as Record<string, unknown>) : {};
    return { type: 'tool_use', id, name, input };
  }
  if (b.type === 'tool_result') {
    const toolUseId = asString(b.tool_use_id);
    if (!toolUseId) throw new BadRequestError(`${where} tool_result needs tool_use_id`);
    const content = typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? '');
    return { type: 'tool_result', tool_use_id: toolUseId, content, ...(b.is_error === true ? { is_error: true } : {}) };
  }
  throw new BadRequestError(`${where}.type must be text, tool_use or tool_result`);
}

/** Validate an untrusted body. Size caps reject, never trim. */
export function parseAgentRequest(raw: unknown): AgentRequest {
  if (!raw || typeof raw !== 'object') throw new BadRequestError('body must be a JSON object');
  const body = raw as Record<string, unknown>;

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    throw new BadRequestError('messages must be a non-empty array');
  }
  if (body.messages.length > AGENT_MAX_MESSAGES) throw new BadRequestError(`too many messages (max ${AGENT_MAX_MESSAGES})`);

  let chars = 0;
  const messages: AgentMessage[] = body.messages.map((m, i) => {
    if (!m || typeof m !== 'object') throw new BadRequestError(`messages[${i}] must be an object`);
    const entry = m as Record<string, unknown>;
    const role = entry.role === 'assistant' ? 'assistant' : 'user';
    if (typeof entry.content === 'string') {
      if (!entry.content) throw new BadRequestError(`messages[${i}].content must not be empty`);
      chars += entry.content.length;
      return { role, content: entry.content };
    }
    if (!Array.isArray(entry.content) || entry.content.length === 0) {
      throw new BadRequestError(`messages[${i}].content must be a string or a non-empty array`);
    }
    const blocks = entry.content.map((b, j) => parseBlock(b, `messages[${i}].content[${j}]`));
    chars += JSON.stringify(blocks).length;
    return { role, content: blocks };
  });

  const toolsRaw = Array.isArray(body.tools) ? body.tools : [];
  if (toolsRaw.length > AGENT_MAX_TOOLS) throw new BadRequestError(`too many tools (max ${AGENT_MAX_TOOLS})`);
  const tools: AgentTool[] = toolsRaw.map((t, i) => {
    if (!t || typeof t !== 'object') throw new BadRequestError(`tools[${i}] must be an object`);
    const tool = t as Record<string, unknown>;
    const name = asString(tool.name);
    const description = asString(tool.description) ?? '';
    if (!name || !/^[a-zA-Z0-9_-]{1,64}$/.test(name)) throw new BadRequestError(`tools[${i}].name is invalid`);
    const schema =
      tool.input_schema && typeof tool.input_schema === 'object' && !Array.isArray(tool.input_schema)
        ? (tool.input_schema as Record<string, unknown>)
        : { type: 'object', properties: {} };
    chars += description.length + JSON.stringify(schema).length;
    return { name, description, input_schema: schema };
  });

  const system = asString(body.system);
  chars += system?.length ?? 0;
  if (chars > AGENT_MAX_CHARS) throw new BadRequestError(`conversation too long (${chars} chars, max ${AGENT_MAX_CHARS})`);

  const requested = Number(body.maxOutputTokens);
  const maxOutputTokens =
    Number.isFinite(requested) && requested > 0 ? Math.min(Math.max(Math.floor(requested), 256), AGENT_MAX_OUTPUT) : AGENT_DEFAULT_OUTPUT;

  return { system, messages, tools, maxOutputTokens };
}

/** The Messages API body. */
/**
 * Effort for every agent turn, set on 2026-12-16 on Eli's yes. Unset, Sonnet 5.5
 * ran at its default high; the real eval passed 34 of 36 at medium and costs less.
 */
export const AGENT_EFFORT = 'medium';

const CACHE = { type: 'ephemeral' } as const;

/**
 * The Messages API body. Two cache breakpoints: the system prompt (tools render
 * before it, so the whole tool list is cached with it) and the newest message,
 * so each turn of the loop reads the earlier turns from cache.
 */
export function toAnthropicBody(request: AgentRequest, upstreamId = AGENT_UPSTREAM): Record<string, unknown> {
  const messages = request.messages.map((m, i) => {
    if (i !== request.messages.length - 1) return { role: m.role, content: m.content };
    const blocks = typeof m.content === 'string' ? [{ type: 'text' as const, text: m.content }] : m.content;
    if (blocks.length === 0) return { role: m.role, content: m.content };
    const last = { ...blocks[blocks.length - 1], cache_control: CACHE };
    return { role: m.role, content: [...blocks.slice(0, -1), last] };
  });
  return {
    model: upstreamId,
    max_tokens: request.maxOutputTokens,
    output_config: { effort: AGENT_EFFORT },
    ...(request.system ? { system: [{ type: 'text', text: request.system, cache_control: CACHE }] } : {}),
    ...(request.tools.length ? { tools: request.tools } : {}),
    messages,
  };
}

/** Pull the content blocks out of a Messages API reply. */
export function parseAnthropicResponse(raw: unknown): AgentResult {
  const body = (raw ?? {}) as Record<string, unknown>;
  const blocks = Array.isArray(body.content) ? body.content : [];
  const content: ContentBlock[] = [];
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue;
    const block = b as Record<string, unknown>;
    if (block.type === 'text' && typeof block.text === 'string' && block.text) content.push({ type: 'text', text: block.text });
    if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
      content.push({
        type: 'tool_use',
        id: block.id,
        name: block.name,
        input: block.input && typeof block.input === 'object' ? (block.input as Record<string, unknown>) : {},
      });
    }
  }
  const usage = (body.usage ?? {}) as Record<string, unknown>;
  const promptTokens = Number(usage.input_tokens);
  const outputTokens = Number(usage.output_tokens);
  // Cut off while thinking, or refused: the app answers the person itself, so
  // it gets the stop reason instead of a 502 it would read as offline.
  if (content.length === 0 && !EMPTY_OK.has(asString(body.stop_reason) ?? '')) {
    throw new BadRequestError(`the model returned nothing (${asString(body.stop_reason) ?? 'no content returned'})`);
  }
  return {
    content,
    stopReason: asString(body.stop_reason) ?? 'end_turn',
    ...(Number.isFinite(promptTokens) ? { promptTokens } : {}),
    ...(Number.isFinite(outputTokens) ? { outputTokens } : {}),
  };
}

/** Call Anthropic. The only effectful function here. */
export async function callAnthropic(
  request: AgentRequest,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  upstreamId = AGENT_UPSTREAM,
): Promise<AgentResult> {
  const response = await fetchImpl('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(toAnthropicBody(request, upstreamId)),
  });
  if (!response.ok) {
    const detail = scrubKey(await response.text().catch(() => ''), apiKey).slice(0, 300);
    throw new UpstreamError(response.status, detail);
  }
  return parseAnthropicResponse(await response.json());
}

/** Characters the model read and wrote, for the no-usage fallback. */
/** The size of the request as the model sees it, before any reply exists. */
export function agentPromptChars(request: AgentRequest): number {
  return (request.system?.length ?? 0) + JSON.stringify(request.messages).length + JSON.stringify(request.tools ?? []).length;
}

export function agentChars(request: AgentRequest, result: AgentResult): { promptChars: number; outputChars: number } {
  const promptChars = (request.system?.length ?? 0) + JSON.stringify(request.messages).length + JSON.stringify(request.tools).length;
  const outputChars = JSON.stringify(result.content).length;
  return { promptChars, outputChars };
}
