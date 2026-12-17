import { describe, expect, it, vi } from 'vitest';

import {
  AGENT_MAX_MESSAGES,
  AGENT_UPSTREAM,
  agentChars,
  callAnthropic,
  parseAgentRequest,
  parseAnthropicResponse,
  toAnthropicBody,
} from '../src/agent';
import { BadRequestError, UpstreamError } from '../src/ai';
import { landingHtml } from '../src/landing';

const tool = { name: 'add_event', description: 'Put an event on the calendar', input_schema: { type: 'object', properties: { title: { type: 'string' } } } };

describe('parseAgentRequest', () => {
  it('accepts a plain conversation with tools and clamps max tokens', () => {
    const r = parseAgentRequest({ system: 'be brief', messages: [{ role: 'user', content: 'gym at 6' }], tools: [tool], maxOutputTokens: 99999 });
    expect(r.messages).toEqual([{ role: 'user', content: 'gym at 6' }]);
    expect(r.tools[0]!.name).toBe('add_event');
    expect(r.maxOutputTokens).toBe(16_000);
    expect(parseAgentRequest({ messages: [{ role: 'user', content: 'hi' }] }).maxOutputTokens).toBe(8_000);
  });

  it('carries tool_use and tool_result blocks through, the way the app loops', () => {
    const r = parseAgentRequest({
      messages: [
        { role: 'user', content: 'gym at 6' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'add_event', input: { title: 'Gym' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: { ok: true, id: 'e1' } }] },
      ],
    });
    expect(r.messages[2]!.content).toEqual([{ type: 'tool_result', tool_use_id: 't1', content: '{"ok":true,"id":"e1"}' }]);
  });

  it('rejects what it should: no messages, too many, a bad block, a bad tool name', () => {
    expect(() => parseAgentRequest({ messages: [] })).toThrow(BadRequestError);
    expect(() => parseAgentRequest({ messages: Array.from({ length: AGENT_MAX_MESSAGES + 1 }, () => ({ role: 'user', content: 'x' })) })).toThrow(/too many/);
    expect(() => parseAgentRequest({ messages: [{ role: 'user', content: [{ type: 'image' }] }] })).toThrow(/type must be/);
    expect(() => parseAgentRequest({ messages: [{ role: 'user', content: 'x' }], tools: [{ name: 'bad name!' }] })).toThrow(/name is invalid/);
  });
});

describe('the Anthropic body and reply', () => {
  it('shapes the Messages API body and pins the model', () => {
    const r = parseAgentRequest({ system: 's', messages: [{ role: 'user', content: 'hi' }], tools: [tool] });
    const body = toAnthropicBody(r) as Record<string, unknown>;
    expect(body.model).toBe(AGENT_UPSTREAM);
    expect(body.system).toEqual([{ type: 'text', text: 's', cache_control: { type: 'ephemeral' } }]);
    expect((body.tools as unknown[]).length).toBe(1);
    expect(body.output_config).toEqual({ effort: 'medium' });
    const msgs = body.messages as { content: { type: string; text?: string; cache_control?: unknown }[] }[];
    expect(msgs[0]?.content).toEqual([{ type: 'text', text: 'hi', cache_control: { type: 'ephemeral' } }]);
  });

  it('reads text and tool_use blocks and the usage', () => {
    const out = parseAnthropicResponse({
      content: [{ type: 'text', text: 'Done.' }, { type: 'tool_use', id: 'x', name: 'add_event', input: { title: 'Gym' } }],
      stop_reason: 'tool_use',
      usage: { input_tokens: 10, output_tokens: 5 },
    });
    expect(out.content).toHaveLength(2);
    expect(out.stopReason).toBe('tool_use');
    expect(out.promptTokens).toBe(10);
    const r = parseAgentRequest({ messages: [{ role: 'user', content: 'hi' }] });
    expect(agentChars(r, out).outputChars).toBeGreaterThan(0);
  });

  it('an empty reply is a BadRequestError, an upstream failure an UpstreamError with the key scrubbed', async () => {
    expect(() => parseAnthropicResponse({ content: [], stop_reason: 'end_turn' })).toThrow(/returned nothing/);
    // Cut off or refused with nothing said: the stop reason goes to the app, which answers the person.
    expect(parseAnthropicResponse({ content: [], stop_reason: 'max_tokens' })).toMatchObject({ content: [], stopReason: 'max_tokens' });
    expect(parseAnthropicResponse({ content: [], stop_reason: 'refusal' })).toMatchObject({ content: [], stopReason: 'refusal' });
    const fetchImpl = vi.fn(async () => new Response('bad key sk-secret', { status: 401 })) as unknown as typeof fetch;
    const r = parseAgentRequest({ messages: [{ role: 'user', content: 'hi' }] });
    await expect(callAnthropic(r, 'sk-secret', fetchImpl)).rejects.toMatchObject({ status: 401 } satisfies Partial<UpstreamError>);
    await expect(callAnthropic(r, 'sk-secret', fetchImpl)).rejects.toThrow(/\[redacted\]/);
  });
});

describe('the landing page', () => {
  it('names the endpoint and the app, with no emoji and no dashes as punctuation', () => {
    const html = landingHtml();
    expect(html).toContain('https://mcp.skeypr.com/mcp');
    expect(html).toContain('skeypr.com');
    expect(html).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    expect(html).not.toMatch(/\s[—–-]\s/);
  });
});
