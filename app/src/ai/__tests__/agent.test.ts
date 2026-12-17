import { AGENT_MAX_OUTPUT_TOKENS, AGENT_TOOLS, CUT_OFF_CALL, CUT_OFF_REPLY, REFUSED_REPLY, buildAgentSystem, runAgent, type AgentBlock, type AgentMessage } from '../agent';
import { CloudQuotaError, CloudUnavailableError } from '../cloudCapture';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('../privacy', () => {
  const actual = jest.requireActual('../privacy');
  return { ...actual, requireConsent: jest.fn(async () => undefined) };
});

/** A relay that answers each turn from a script, in order. */
function relay(turns: { content: AgentBlock[]; stopReason: string }[]) {
  const seen: unknown[] = [];
  const fetchImpl = jest.fn(async (_url: unknown, init?: { body?: string }) => {
    seen.push(JSON.parse(init?.body ?? '{}'));
    const turn = turns.shift();
    if (!turn) return new Response(JSON.stringify({ error: 'script ran out' }), { status: 500 });
    return new Response(JSON.stringify({ ...turn, allowance: { tier: 'plus', used: 1, limit: 300, remaining: 299, resetsAt: 0 } }), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, seen: seen as { messages: AgentMessage[]; tools: unknown[] }[] };
}

describe('runAgent', () => {
  it('runs the tool loop on the phone and comes back with the text and the actions', async () => {
    const { fetchImpl, seen } = relay([
      {
        content: [
          { type: 'text', text: 'Adding it.' },
          { type: 'tool_use', id: 't1', name: 'add_event', input: { title: 'Gym', date: '2026-11-02', start_time: '18:00' } },
        ],
        stopReason: 'tool_use',
      },
      { content: [{ type: 'text', text: 'Gym is on Monday at 18:00.' }], stopReason: 'end_turn' },
    ]);
    const execute = jest.fn(async (name: string, input: Record<string, unknown>) => ({
      result: { ok: true, id: 'e1' },
      action: { label: `${name}: ${String(input.title)}` },
    }));
    const out = await runAgent({ input: 'gym tomorrow at 6', history: [], system: 'sys', accessToken: 'tok', execute, fetchImpl });

    expect(execute).toHaveBeenCalledWith('add_event', { title: 'Gym', date: '2026-11-02', start_time: '18:00' });
    expect(out.text).toBe('Gym is on Monday at 18:00.');
    expect(out.actions.map((a) => a.label)).toEqual(['add_event: Gym']);
    expect(out.allowance?.remaining).toBe(299);
    // The second turn carried the tool result back, under the assistant's call.
    const second = seen[1]!.messages;
    expect(second[1]!.role).toBe('assistant');
    expect(second[2]!.content).toEqual([{ type: 'tool_result', tool_use_id: 't1', content: '{"ok":true,"id":"e1"}' }]);
    expect(seen[0]!.tools).toHaveLength(AGENT_TOOLS.length);
    // The history is what the next send starts from.
    expect(out.history.at(-1)).toEqual({ role: 'assistant', content: [{ type: 'text', text: 'Gym is on Monday at 18:00.' }] });
  });

  it('a tool that throws is reported to the model as an error, not a crash', async () => {
    const { fetchImpl } = relay([
      { content: [{ type: 'tool_use', id: 't1', name: 'move_event', input: { id: 'nope' } }], stopReason: 'tool_use' },
      { content: [{ type: 'text', text: 'I could not find that one.' }], stopReason: 'end_turn' },
    ]);
    const execute = jest.fn(async () => {
      throw new Error('missing');
    });
    const out = await runAgent({ input: 'move it', history: [], system: 'sys', accessToken: 'tok', execute, fetchImpl });
    expect(out.text).toBe('I could not find that one.');
    expect(out.actions).toEqual([]);
  });

  it('asks for the agent turn budget, and a turn cut off mid call runs none of its calls', async () => {
    const { fetchImpl, seen } = relay([
      {
        content: [
          { type: 'tool_use', id: 't1', name: 'add_event', input: { title: 'Study', date: '2027-01-11', start_time: '15:00' } },
          { type: 'tool_use', id: 't2', name: 'add_event', input: {} },
        ],
        stopReason: 'max_tokens',
      },
      { content: [{ type: 'text', text: 'Study is on Monday at 15:00.' }], stopReason: 'end_turn' },
    ]);
    const execute = jest.fn();
    const out = await runAgent({ input: 'plan my week', history: [], system: 'sys', accessToken: 'tok', execute, fetchImpl });
    expect((seen[0] as unknown as { maxOutputTokens: number }).maxOutputTokens).toBe(AGENT_MAX_OUTPUT_TOKENS);
    expect(execute).not.toHaveBeenCalled();
    const results = seen[1]!.messages.at(-1)!.content as AgentBlock[];
    expect(results).toEqual([
      { type: 'tool_result', tool_use_id: 't1', content: CUT_OFF_CALL, is_error: true },
      { type: 'tool_result', tool_use_id: 't2', content: CUT_OFF_CALL, is_error: true },
    ]);
    expect(out.text).toBe('Study is on Monday at 15:00.');
  });

  it('a turn cut off before a word asks once for less, then tells the person plainly', async () => {
    const { fetchImpl, seen } = relay([
      { content: [], stopReason: 'max_tokens' },
      { content: [], stopReason: 'max_tokens' },
    ]);
    const out = await runAgent({ input: 'plan my semester', history: [], system: 'sys', accessToken: 'tok', execute: jest.fn(), fetchImpl });
    expect(seen).toHaveLength(2);
    const asked = seen[1]!.messages.at(-1)!.content as AgentBlock[];
    expect(asked[0]).toEqual({ type: 'text', text: 'plan my semester' });
    expect(asked).toHaveLength(2);
    expect(out.text).toBe(CUT_OFF_REPLY);
    expect(out.history.at(-1)).toEqual({ role: 'assistant', content: CUT_OFF_REPLY });
  });

  it('a refusal runs nothing and says so in a plain line', async () => {
    const { fetchImpl } = relay([{ content: [{ type: 'tool_use', id: 't1', name: 'add_event', input: { title: 'x' } }], stopReason: 'refusal' }]);
    const execute = jest.fn();
    const out = await runAgent({ input: 'x', history: [], system: 'sys', accessToken: 'tok', execute, fetchImpl });
    expect(execute).not.toHaveBeenCalled();
    expect(out.text).toBe(REFUSED_REPLY);
    expect(out.history.at(-1)).toEqual({ role: 'assistant', content: REFUSED_REPLY });
  });

  it('maps the relay refusals to the capture error family', async () => {
    const quota = jest.fn(async () => new Response(JSON.stringify({ error: 'daily_cap', allowance: { tier: 'free', used: 3, limit: 3, remaining: 0, resetsAt: 1 } }), { status: 429 })) as unknown as typeof fetch;
    await expect(runAgent({ input: 'x', history: [], system: 's', accessToken: 't', execute: jest.fn(), fetchImpl: quota })).rejects.toBeInstanceOf(CloudQuotaError);
    const down = jest.fn(async () => new Response('', { status: 502 })) as unknown as typeof fetch;
    await expect(runAgent({ input: 'x', history: [], system: 's', accessToken: 't', execute: jest.fn(), fetchImpl: down })).rejects.toBeInstanceOf(CloudUnavailableError);
  });
});

describe('buildAgentSystem', () => {
  it('names the day, the zone and the categories, with no dashes as punctuation', () => {
    const s = buildAgentSystem({ now: new Date(2026, 10, 1, 9, 5), timezone: 'America/New_York', name: 'Eli', elements: [{ id: 'a', name: 'School' }] });
    expect(s).toContain('Sunday 2026-11-01 09:05');
    expect(s).toContain('America/New_York');
    expect(s).toContain('School');
    expect(s).not.toMatch(/\s[—–-]\s/);
  });
});
