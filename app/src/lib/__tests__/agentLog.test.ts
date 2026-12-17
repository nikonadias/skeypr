import type { Proposal } from '@/ai/proposalSchema';
import {
  AGENT_LOG_MAX,
  AGENT_LOG_TEXT_MAX,
  loadAgentLog,
  logAgentEvent,
  mergeFeed,
  noteOutcome,
  noteProposals,
  parseAgentLog,
  proposalSubject,
  resetAgentLogCache,
  clearAgentLog,
  trimLog,
  type AgentLogEntry,
} from '@/lib/agentLog';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

const conn = { family: 'claude', clientName: 'Claude' };
const create = (id: string, title: string, createdAt = 1000): Proposal =>
  ({ id, kind: 'create', connection: conn, createdAt, item: { kind: 'event', title, date: '2026-11-07', time: '15:00' } }) as unknown as Proposal;
const move = (id: string): Proposal =>
  ({ id, kind: 'move', connection: conn, createdAt: 2000, target: { store: 'events', id: 'e1', title: 'Gym' }, to: { date: '2026-11-08', time: '07:00' } }) as Proposal;

beforeEach(async () => {
  resetAgentLogCache();
  await clearAgentLog();
});

describe('parseAgentLog and trimLog', () => {
  it('keeps only well formed entries and caps the list', () => {
    expect(parseAgentLog(null)).toEqual([]);
    expect(parseAgentLog('x')).toEqual([]);
    expect(parseAgentLog(JSON.stringify([{ id: 'a', at: 1, text: 'hi', from: 'you', kind: 'brief' }, { nope: 1 }]))).toHaveLength(1);
    const many = Array.from({ length: AGENT_LOG_MAX + 5 }, (_, i) => ({ id: String(i), at: i, from: 'you', kind: 'brief', text: '' }) as AgentLogEntry);
    expect(trimLog(many)).toHaveLength(AGENT_LOG_MAX);
  });
});

describe('proposalSubject', () => {
  it('names the thing and the moment', () => {
    expect(proposalSubject(create('p1', 'Call with Jay'))).toEqual({ text: 'Call with Jay', when: '2026-11-07 15:00' });
    expect(proposalSubject(move('p2'))).toEqual({ text: 'Gym', when: '2026-11-08 07:00' });
  });
});

describe('noteProposals and noteOutcome', () => {
  it('logs each proposal once across refreshes, then its outcome beside it', async () => {
    expect(await noteProposals([create('p1', 'Call with Jay'), move('p2')])).toBe(2);
    expect(await noteProposals([create('p1', 'Call with Jay')])).toBe(0);
    await noteOutcome('p1', 'applied');
    const log = await loadAgentLog();
    expect(log.map((e) => [e.kind, e.proposalId])).toEqual([
      ['applied', 'p1'],
      ['suggested', 'p2'],
      ['suggested', 'p1'],
    ]);
    expect(log[0]).toMatchObject({ from: 'you', text: 'Call with Jay', who: 'Claude', proposalKind: 'create' });
  });
});

describe('hostile and oversized input', () => {
  it('clips long text, drops unknown kinds and bad timestamps, and never throws on a thin proposal', async () => {
    const long = 'x'.repeat(10_000);
    const e = await logAgentEvent({ from: 'skeypr', kind: 'said', text: long });
    expect(e.text).toHaveLength(AGENT_LOG_TEXT_MAX);
    const parsed = parseAgentLog(JSON.stringify([{ id: 'a', at: 'soon', text: 'x', from: 'you', kind: 'brief' }, { id: 'b', at: 5, text: long, from: 'you', kind: 'suggested', proposalKind: 'explode' }]));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.text).toHaveLength(AGENT_LOG_TEXT_MAX);
    expect(parsed[0]!.proposalKind).toBeUndefined();
    const thin = [{ id: 'p9', kind: 'create', connection: { family: 'x', clientName: 'y'.repeat(500) }, createdAt: Number.NaN, item: {} } as unknown as Proposal, { id: 'p10', kind: 'teleport', connection: { family: 'x', clientName: 'z' }, createdAt: 1 } as unknown as Proposal];
    expect(await noteProposals(thin)).toBe(2);
    const log = await loadAgentLog();
    const p9 = log.find((x) => x.proposalId === 'p9')!;
    expect(p9.who).toHaveLength(80);
    expect(p9.at).toBeGreaterThan(0);
    expect(log.find((x) => x.proposalId === 'p10')!.proposalKind).toBeUndefined();
    await noteOutcome('never-seen', 'dismissed');
    expect((await loadAgentLog())[0]).toMatchObject({ kind: 'dismissed', text: '', proposalId: 'never-seen' });
  });
});

describe('mergeFeed', () => {
  it('interleaves the relay activity by time and drops the propose rows the log already has', async () => {
    await logAgentEvent({ from: 'skeypr', kind: 'said', text: 'Done', at: 500 });
    const log = await loadAgentLog();
    const feed = mergeFeed(log, [
      { at: 900, clientName: 'Claude', tool: 'get_week', ok: true },
      { at: 800, clientName: 'Claude', tool: 'propose_event', ok: true },
      { at: 100, clientName: 'Grok', tool: 'find_items', ok: false },
    ]);
    expect(feed.map((f) => (f.type === 'log' ? `log:${f.at}` : `act:${f.activity.tool}`))).toEqual(['act:get_week', 'log:500', 'act:find_items']);
  });
});
