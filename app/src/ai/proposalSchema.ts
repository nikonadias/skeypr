import { normalizeCloudItems, type CloudDetected, type RawCloudItem } from './captureSchema';

/**
 * What a connected assistant suggested, turned into app types.
 *
 * Same discipline as captureSchema's normalizer, and for the same reason:
 * everything arriving here was composed by a model on the other side of a
 * network. A create goes through `normalizeCloudItems` unchanged, so an
 * assistant's suggestion and a Skeypr AI capture are validated by exactly one
 * piece of code. A change (move, delete, complete) is checked field by field
 * and must name an item by id — the relay resolved the handle already.
 */

export interface ProposalConnection {
  family: string;
  clientName: string;
}

export interface ProposalTarget {
  store: 'events' | 'reminders';
  id: string;
  title: string;
}

/** A person as an assistant may suggest one: exactly the scan card's fields. */
export interface ContactDraft {
  name: string;
  company?: string;
  title?: string;
  emails: string[];
  phones: string[];
  tags: string[];
}

/** An edit to one person: only the fields present change. */
export interface ContactChanges {
  name?: string;
  company?: string;
  title?: string;
  emails?: string[];
  phones?: string[];
  addTags?: string[];
  removeTags?: string[];
}

export type Proposal =
  | { id: string; kind: 'create'; connection: ProposalConnection; createdAt: number; item: CloudDetected }
  | { id: string; kind: 'contact.create'; connection: ProposalConnection; createdAt: number; contact: ContactDraft }
  | { id: string; kind: 'contact.update'; connection: ProposalConnection; createdAt: number; target: { store: 'contacts'; id: string; title: string }; changes: ContactChanges }
  | {
      id: string;
      kind: 'move';
      connection: ProposalConnection;
      createdAt: number;
      target: ProposalTarget;
      to: { date?: string; time?: string; durationHours?: number };
    }
  | { id: string; kind: 'delete'; connection: ProposalConnection; createdAt: number; target: ProposalTarget; reason?: string }
  | { id: string; kind: 'complete'; connection: ProposalConnection; createdAt: number; target: ProposalTarget; done: boolean };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean).slice(0, 5) : []);

function connectionOf(raw: unknown): ProposalConnection {
  const c = obj(raw);
  return { family: str(c.family) ?? '', clientName: str(c.clientName) ?? 'An assistant' };
}

function targetOf(raw: unknown): ProposalTarget | null {
  const t = obj(raw);
  const store = t.store === 'events' || t.store === 'reminders' ? t.store : null;
  const id = str(t.id);
  const title = str(t.title);
  if (!store || !id || !title) return null;
  return { store, id, title };
}

/** Untrusted list from the relay → the proposals the app is willing to show. */
export function normalizeProposals(raw: unknown, now: Date = new Date()): Proposal[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: Proposal[] = [];

  for (const entry of list) {
    const p = obj(entry);
    const id = str(p.id);
    const kind = str(p.kind);
    if (!id || !kind) continue;
    const connection = connectionOf(p.connection);
    const createdAtRaw = Number(p.createdAt);
    const createdAt = Number.isFinite(createdAtRaw) && createdAtRaw > 0 ? createdAtRaw : now.getTime();

    if (kind === 'create') {
      // One item at a time; the relay never batches them into one proposal.
      const [item] = normalizeCloudItems([p.item as RawCloudItem], now);
      // A suggestion that normalizes to a journal note is not actionable on a
      // calendar, so it is dropped rather than shown as an empty card.
      if (!item || item.type === 'ramble') continue;
      out.push({ id, kind: 'create', connection, createdAt, item });
      continue;
    }

    if (kind === 'contact.create') {
      const c = obj(p.contact);
      const name = str(c.name);
      if (!name) continue;
      out.push({
        id,
        kind: 'contact.create',
        connection,
        createdAt,
        contact: {
          name,
          ...(str(c.company) ? { company: str(c.company) } : {}),
          ...(str(c.title) ? { title: str(c.title) } : {}),
          emails: strs(c.emails),
          phones: strs(c.phones),
          tags: strs(c.tags),
        },
      });
      continue;
    }

    if (kind === 'contact.update') {
      const tg = obj(p.target);
      const ch = obj(p.changes);
      const cid = str(tg.id);
      const ctitle = str(tg.title);
      if (tg.store !== 'contacts' || !cid || !ctitle) continue;
      const changes: ContactChanges = {
        ...(str(ch.name) ? { name: str(ch.name) } : {}),
        ...(str(ch.company) ? { company: str(ch.company) } : {}),
        ...(str(ch.title) ? { title: str(ch.title) } : {}),
        ...(Array.isArray(ch.emails) ? { emails: strs(ch.emails) } : {}),
        ...(Array.isArray(ch.phones) ? { phones: strs(ch.phones) } : {}),
        ...(strs(ch.addTags).length ? { addTags: strs(ch.addTags) } : {}),
        ...(strs(ch.removeTags).length ? { removeTags: strs(ch.removeTags) } : {}),
      };
      if (Object.keys(changes).length === 0) continue;
      out.push({ id, kind: 'contact.update', connection, createdAt, target: { store: 'contacts', id: cid, title: ctitle }, changes });
      continue;
    }

    const target = targetOf(p.target);
    if (!target) continue;

    if (kind === 'move') {
      const to = obj(p.to);
      const date = str(to.date);
      const time = str(to.time);
      const durationRaw = Number(to.durationHours);
      const moveTo: { date?: string; time?: string; durationHours?: number } = {
        ...(date && ISO_DATE.test(date) ? { date } : {}),
        ...(time && CLOCK.test(time) ? { time } : {}),
        ...(Number.isFinite(durationRaw) && durationRaw > 0 ? { durationHours: Math.min(12, durationRaw) } : {}),
      };
      if (Object.keys(moveTo).length === 0) continue;
      out.push({ id, kind: 'move', connection, createdAt, target, to: moveTo });
      continue;
    }

    if (kind === 'delete') {
      const reason = str(p.reason);
      out.push({ id, kind: 'delete', connection, createdAt, target, ...(reason ? { reason } : {}) });
      continue;
    }

    if (kind === 'complete') {
      out.push({ id, kind: 'complete', connection, createdAt, target, done: p.done !== false });
    }
  }

  return out;
}

/** Group by the assistant that suggested them, newest connection first — how the thread shows them. */
export function groupByAssistant(proposals: Proposal[]): { connection: ProposalConnection; proposals: Proposal[] }[] {
  const groups = new Map<string, { connection: ProposalConnection; proposals: Proposal[] }>();
  for (const p of proposals) {
    const key = p.connection.family || p.connection.clientName;
    const group = groups.get(key) ?? { connection: p.connection, proposals: [] };
    group.proposals.push(p);
    groups.set(key, group);
  }
  return [...groups.values()];
}
