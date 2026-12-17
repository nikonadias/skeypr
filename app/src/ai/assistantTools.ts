import type { useConnect } from '@/state/ConnectContext';

import type { ToolOutcome } from './agent';
import { DAILY_BUDGETS, levelOf, type ConnectActivity, type ConnectionSummary, type DailyBudget, type Level, type Resource } from './connectClient';
import type { Proposal } from './proposalSchema';

/**
 * The agent's hands on the outside assistants (Eli, 2026-11-05: "I want to be
 * able to manage my agents not just have directions"). list_assistants reads
 * them by name; manage_assistant runs the same controls the Connect tab does.
 * Narrowing is immediate. Widening is never done here: the relay asks for the
 * person's signed approval, and the agent sends them to Connect for it.
 */

type Connect = ReturnType<typeof useConnect>;
export type AssistantControls = Pick<Connect, 'connections' | 'setPaused' | 'setLevel' | 'setBudget' | 'setQuietHours' | 'disconnect' | 'approve'>;

const RESOURCES: Resource[] = ['calendar', 'contacts', 'notes'];
const LEVELS: Level[] = ['off', 'read', 'suggest'];
const LEVEL_WORDS: Record<Level, string> = { off: 'off', read: 'reading only', suggest: 'can suggest' };
const ACTIONS = ['pause', 'resume', 'set_level', 'quiet_hours', 'daily_budget', 'disconnect'] as const;
type Action = (typeof ACTIONS)[number];
const TIME_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;
/** What the relay calls an assistant that never said its name. */
const UNNAMED = 'An assistant';

/** The name the assistant gave itself, else who delivered it (Claude, Grok). */
export function assistantName(c: Pick<ConnectionSummary, 'clientName' | 'vendor'>): string {
  const own = c.clientName?.trim();
  if (own && own !== UNNAMED) return own;
  return c.vendor?.name || own || UNNAMED;
}

function via(c: ConnectionSummary): string | undefined {
  if (!c.vendor) return undefined;
  return c.vendor.known || c.vendor.local ? c.vendor.name : `${c.vendor.host} (unverified)`;
}

const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
/** A moment as the structural date and time fields the scrubber lets through. */
function stamp(ms: number): { date: string; time: string } {
  const d = new Date(ms);
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

export function listAssistants(connections: ConnectionSummary[], proposals: Proposal[], activity: ConnectActivity[]) {
  return connections.map((c) => {
    const last = Math.max(c.lastUsedAt || 0, ...activity.filter((a) => a.family === c.family).map((a) => a.at || 0));
    const may = Object.fromEntries(
      RESOURCES.map((r) => [r, levelOf(c, r)] as const)
        .filter(([, l]) => l.ceiling !== 'off')
        .map(([r, l]) => [r, { now: l.level, at_most: l.ceiling }]),
    );
    const name = via(c);
    return {
      id: c.family,
      name: assistantName(c),
      ...(name ? { via: name } : {}),
      paused: c.paused === true,
      may,
      quiet_hours: c.quietHours ? { start: c.quietHours.from, end: c.quietHours.to } : null,
      daily_budget: c.dailyBudget ?? 1000,
      last_active: last > 0 ? stamp(last) : null,
      waiting_suggestions: proposals.filter((p) => p.connection.family === c.family).length,
    };
  });
}

/** One assistant from an id or a name. Ambiguity and misses come back as results the model can act on. */
export function findAssistant(
  connections: ConnectionSummary[],
  input: Record<string, unknown>,
): { ok: true; connection: ConnectionSummary } | { ok: false; result: Record<string, unknown> } {
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  const byId = id ? connections.find((c) => c.family === id) : undefined;
  if (byId) return { ok: true, connection: byId };
  const want = (typeof input.name === 'string' ? input.name : id).trim().toLowerCase();
  const names = (c: ConnectionSummary) => [assistantName(c), c.clientName, c.vendor?.name].filter((n): n is string => !!n).map((n) => n.trim().toLowerCase());
  let hits = want ? connections.filter((c) => names(c).includes(want)) : [];
  if (hits.length === 0 && want) hits = connections.filter((c) => assistantName(c).toLowerCase().includes(want));
  if (hits.length === 1) return { ok: true, connection: hits[0]! };
  const listed = (hits.length ? hits : connections).map((c) => ({ id: c.family, name: assistantName(c), ...(via(c) ? { via: via(c) } : {}) }));
  return hits.length
    ? { ok: false, result: { error: 'More than one assistant matches. Ask the person which one.', candidates: listed } }
    : { ok: false, result: { error: 'No connected assistant by that name.', connected: listed } };
}

/** The person's tap on Undo, run the way the Connect tab runs it: a widening asks Face ID first. */
async function restoreLevel(connect: AssistantControls, family: string, resource: Resource, level: Level): Promise<void> {
  const back = await connect.setLevel(family, resource, level);
  if (back.ok) return;
  if (back.reason === 'approval_required') {
    const got = await connect.approve(back.kind, { family });
    if (got.status === 'approved' && (await connect.setLevel(family, resource, level, got.id)).ok) return;
  }
  throw new Error('undo did not go through');
}

export async function manageAssistant(connect: AssistantControls, input: Record<string, unknown>): Promise<ToolOutcome> {
  const action = ACTIONS.find((a) => a === input.action) as Action | undefined;
  if (!action) return { result: { error: `action must be one of ${ACTIONS.join(', ')}` }, isError: true };
  const found = findAssistant(connect.connections, input);
  if (!found.ok) return { result: found.result, isError: true };
  const c = found.connection;
  const family = c.family;
  const name = assistantName(c);
  const done = (detail: Record<string, unknown>, label: string, undo?: () => Promise<void>): ToolOutcome => ({
    result: { ok: true, id: family, name, ...detail },
    action: { label, ...(undo ? { undo } : {}) },
  });

  switch (action) {
    case 'pause':
    case 'resume': {
      const paused = action === 'pause';
      if ((c.paused === true) === paused) return { result: { ok: true, id: family, name, unchanged: true, paused } };
      await connect.setPaused(family, paused);
      return done({ paused }, `${name} ${paused ? 'paused' : 'resumed'}`, () => connect.setPaused(family, !paused));
    }
    case 'set_level': {
      const level = LEVELS.find((l) => l === input.level);
      if (!level) return { result: { error: 'level must be off, read or suggest' }, isError: true };
      const resource = input.resource === undefined ? 'calendar' : RESOURCES.find((r) => r === input.resource);
      if (!resource) return { result: { error: 'resource must be calendar, contacts or notes' }, isError: true };
      const before = levelOf(c, resource).level;
      if (before === level) return { result: { ok: true, id: family, name, unchanged: true, resource, level } };
      const out = await connect.setLevel(family, resource, level);
      if (out.ok) return done({ resource, level }, `${name}: ${resource} ${LEVEL_WORDS[level]}`, () => restoreLevel(connect, family, resource, before));
      if (out.reason === 'approval_required') {
        return {
          result: {
            ok: false,
            needs_approval: true,
            note: `Not changed. Letting ${name} do more needs the person's own approval. Tell them to open Connect, find ${name}, tap ${LEVEL_WORDS[level]} under ${resource} and approve with Face ID. Do not say it is done.`,
          },
        };
      }
      if (out.reason === 'beyond_grant') {
        return { result: { ok: false, error: `${name} was connected without that. The person has to reconnect it and allow it there.` }, isError: true };
      }
      return { result: { ok: false, error: `${name} is no longer connected.` }, isError: true };
    }
    case 'quiet_hours': {
      const start = typeof input.start === 'string' ? input.start.trim() : '';
      const end = typeof input.end === 'string' ? input.end.trim() : '';
      if ((start || end) && !(TIME_RE.test(start) && TIME_RE.test(end))) return { result: { error: 'start and end must both be HH:mm, or both empty to clear' }, isError: true };
      const fix = (s: string) => (s.length === 4 ? `0${s}` : s);
      const tz = typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';
      const next = start ? { from: fix(start), to: fix(end), tz } : null;
      const before = c.quietHours ?? null;
      if (!(await connect.setQuietHours(family, next))) return { result: { error: 'The relay did not take it. Try again.' }, isError: true };
      return done(
        { quiet_hours: next ? { start: next.from, end: next.to } : null },
        next ? `${name} quiet ${next.from} to ${next.to}` : `${name} quiet hours off`,
        async () => {
          if (!(await connect.setQuietHours(family, before))) throw new Error('undo did not go through');
        },
      );
    }
    case 'daily_budget': {
      const budget = DAILY_BUDGETS.find((b) => b === input.daily_budget) as DailyBudget | undefined;
      if (!budget) return { result: { error: `daily_budget must be one of ${DAILY_BUDGETS.join(', ')}` }, isError: true };
      const before = (DAILY_BUDGETS.find((b) => b === c.dailyBudget) ?? 1000) as DailyBudget;
      if (!(await connect.setBudget(family, budget))) return { result: { error: 'The relay did not take it. Try again.' }, isError: true };
      return done({ daily_budget: budget }, `${name} ${budget} calls a day`, async () => {
        if (!(await connect.setBudget(family, before))) throw new Error('undo did not go through');
      });
    }
    case 'disconnect': {
      // Confirmed before it got here (CONFIRM_TOOLS). Coming back means connecting again, so no Undo.
      await connect.disconnect(family);
      return done({ disconnected: true }, `${name} disconnected`);
    }
  }
}
