import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';

import type { Proposal } from '@/ai/proposalSchema';
import type { ConnectActivity } from '@/ai/connectClient';

/**
 * The messages feed (Eli, 2026-11-05: "we don't have a way to see what the
 * agents say, we need an internal messaging system, as well as being able to
 * see what the AI agents have suggested and what communications have gone
 * out; for now a separate chat within the assistant tab, eventually part of
 * the calendar").
 *
 * One log on the phone of everything that passed between the person and
 * their agents: what a connected assistant suggested and what became of it,
 * what the Skeypr agent said in Add, and every brief that went out to the
 * assistants. Kept on the device only (skeypr_agent_log, newest first, capped),
 * never uploaded. The relay's own activity list (reads, searches) is merged
 * in at display time, not stored twice.
 */

export type AgentLogKind = 'suggested' | 'applied' | 'dismissed' | 'brief' | 'said';

export interface AgentLogEntry {
  id: string;
  at: number;
  /** Who spoke: a connected assistant, the Skeypr agent in Add, or the person. */
  from: 'assistant' | 'skeypr' | 'you';
  /** The assistant's client name when `from` is assistant. */
  who?: string;
  kind: AgentLogKind;
  /** The brief, the reply, or the subject of the suggestion (a title or a name). */
  text: string;
  /** For suggestions: the proposal it is about and its kind, so one proposal is logged once and its outcome lines up. */
  proposalId?: string;
  proposalKind?: Proposal['kind'];
  /** A date or time the suggestion names, when it names one. */
  when?: string;
}

export const AGENT_LOG_MAX = 300;
/** The longest text one entry keeps; a brief or a reply past this is cut, the feed is not a transcript. */
export const AGENT_LOG_TEXT_MAX = 2000;
const KNOWN_KINDS = new Set<Proposal['kind']>(['create', 'contact.create', 'contact.update', 'move', 'delete', 'complete']);
const clip = (t: unknown): string => (typeof t === 'string' ? t : '').slice(0, AGENT_LOG_TEXT_MAX);
const KEY = 'skeypr_agent_log';
const listeners = new Set<(entries: AgentLogEntry[]) => void>();
let cached: AgentLogEntry[] | undefined;

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function parseAgentLog(raw: string | null): AgentLogEntry[] {
  if (!raw) return [];
  try {
    const j = JSON.parse(raw) as unknown;
    if (!Array.isArray(j)) return [];
    return j
      .filter(
        (e): e is AgentLogEntry =>
          !!e && typeof e === 'object' && typeof (e as AgentLogEntry).id === 'string' && Number.isFinite((e as AgentLogEntry).at) && typeof (e as AgentLogEntry).text === 'string',
      )
      .map((e) => ({ ...e, text: clip(e.text), ...(e.proposalKind && !KNOWN_KINDS.has(e.proposalKind) ? { proposalKind: undefined } : {}) }))
      .slice(0, AGENT_LOG_MAX);
  } catch {
    return [];
  }
}

export async function loadAgentLog(): Promise<AgentLogEntry[]> {
  if (cached) return cached;
  try {
    cached = parseAgentLog(await AsyncStorage.getItem(KEY));
  } catch {
    cached = [];
  }
  return cached;
}

async function persist(entries: AgentLogEntry[]): Promise<void> {
  cached = entries;
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(entries));
  } catch {
    // kept for this run
  }
  for (const fn of listeners) fn(entries);
}

/** Add one entry (newest first), trimming to the cap. */
export async function logAgentEvent(entry: Omit<AgentLogEntry, 'id' | 'at'> & { at?: number }): Promise<AgentLogEntry> {
  const current = await loadAgentLog();
  const full: AgentLogEntry = { id: newId(), at: entry.at ?? Date.now(), ...entry, text: clip(entry.text) };
  await persist(trimLog([full, ...current]));
  return full;
}

export function trimLog(entries: AgentLogEntry[]): AgentLogEntry[] {
  return entries.length > AGENT_LOG_MAX ? entries.slice(0, AGENT_LOG_MAX) : entries;
}

/** The subject and the moment a proposal names, for the log line. */
export function proposalSubject(p: Proposal): { text: string; when?: string } {
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  switch (p.kind) {
    case 'create': {
      const item = (p.item ?? {}) as { title?: unknown; date?: unknown; time?: unknown };
      return { text: str(item.title), when: [str(item.date), str(item.time)].filter(Boolean).join(' ') || undefined };
    }
    case 'contact.create':
      return { text: str(p.contact?.name) };
    case 'contact.update':
      return { text: str(p.target?.title) };
    case 'move':
      return { text: str(p.target?.title), when: [str(p.to?.date), str(p.to?.time)].filter(Boolean).join(' ') || undefined };
    case 'delete':
    case 'complete':
      return { text: str(p.target?.title) };
    default:
      return { text: '' };
  }
}

/** Log the proposals not seen before. Pending ones come back on every refresh, so the log is the dedupe. */
export async function noteProposals(proposals: Proposal[]): Promise<number> {
  const current = await loadAgentLog();
  const seen = new Set(current.filter((e) => e.kind === 'suggested').map((e) => e.proposalId));
  const fresh = proposals.filter((p) => !seen.has(p.id));
  if (fresh.length === 0) return 0;
  const entries = fresh.map((p): AgentLogEntry => {
    const { text, when } = proposalSubject(p);
    return {
      id: newId(),
      at: Number.isFinite(p.createdAt) && p.createdAt > 0 ? p.createdAt : Date.now(),
      from: 'assistant',
      who: clip(p.connection?.clientName).slice(0, 80) || undefined,
      kind: 'suggested',
      text: clip(text),
      when: when ? when.slice(0, 40) : undefined,
      proposalId: p.id,
      ...(KNOWN_KINDS.has(p.kind) ? { proposalKind: p.kind } : {}),
    };
  });
  await persist(trimLog([...entries, ...current].sort((a, b) => b.at - a.at)));
  return entries.length;
}

/** Record what became of a suggestion, next to the suggestion itself. */
export async function noteOutcome(proposalId: string, outcome: 'applied' | 'dismissed'): Promise<void> {
  const current = await loadAgentLog();
  const origin = current.find((e) => e.proposalId === proposalId && e.kind === 'suggested');
  await logAgentEvent({
    from: 'you',
    kind: outcome,
    text: origin?.text ?? '',
    when: origin?.when,
    proposalId,
    proposalKind: origin?.proposalKind,
    who: origin?.who,
  });
}

export async function clearAgentLog(): Promise<void> {
  await persist([]);
}

/** Test seam. */
export function resetAgentLogCache(): void {
  cached = undefined;
}

/** One line of the feed: a log entry, or a relay activity row (a read or a search). */
export type FeedItem =
  | { type: 'log'; at: number; entry: AgentLogEntry }
  | { type: 'activity'; at: number; activity: ConnectActivity };

/** Merge the stored log with the relay's activity, newest first. Suggestions are already in the log, so activity rows that announce one are dropped. */
export function mergeFeed(log: AgentLogEntry[], activity: ConnectActivity[]): FeedItem[] {
  const items: FeedItem[] = log.map((entry) => ({ type: 'log', at: entry.at, entry }));
  for (const a of activity) {
    if (a.tool.startsWith('propose_')) continue;
    items.push({ type: 'activity', at: a.at, activity: a });
  }
  return items.sort((a, b) => b.at - a.at);
}

export function useAgentLog(): AgentLogEntry[] {
  const [entries, setEntries] = useState<AgentLogEntry[]>(() => cached ?? []);
  useEffect(() => {
    let alive = true;
    loadAgentLog().then((e) => {
      if (alive) setEntries(e);
    });
    const fn = (e: AgentLogEntry[]) => {
      if (alive) setEntries(e);
    };
    listeners.add(fn);
    return () => {
      alive = false;
      listeners.delete(fn);
    };
  }, []);
  return entries;
}
