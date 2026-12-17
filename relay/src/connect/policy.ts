/**
 * What an assistant may reach, per resource.
 *
 * The scope the person granted at connection is the ceiling. Below it the
 * person can narrow each resource — the calendar, the contacts — to reading
 * only, or turn it off — and widen it back with a signed approval. Nothing
 * here can hand out more than the ceiling; `effectiveLevel` is the single
 * answer every tool call is checked against.
 */
import { CONNECTION_TTL_MS, PASSPORT_STALE_MS, PLUS_GRACE_MS, RESOURCES, type Allowed, type Connection, type Level, type PlusCopy, type PlusState, type Resource } from './types';

const ORDER: Record<Level, number> = { off: 0, read: 1, suggest: 2 };

export const lowerLevel = (a: Level, b: Level): Level => (ORDER[a] <= ORDER[b] ? a : b);

/** What the granted scope allows for a resource — the most the person can ever turn it back up to. */
export function ceiling(scope: string[], resource: Resource): Level {
  if (scope.includes(`${resource}:propose`)) return 'suggest';
  if (scope.includes(`${resource}:read`)) return 'read';
  return 'off';
}

/** The pre-contacts string form meant "the calendar"; the map form speaks for itself. */
export function normalizeAllowed(raw: Connection['allowed']): Partial<Record<Resource, Level>> {
  if (!raw) return {};
  if (typeof raw === 'string') return raw === 'read' ? { calendar: 'read' } : {};
  const out: Partial<Record<Resource, Level>> = {};
  for (const r of RESOURCES) {
    const v = raw[r];
    if (v === 'off' || v === 'read' || v === 'suggest') out[r] = v;
  }
  return out;
}

/** The level in force now: the ceiling, narrowed by whatever the person set. */
export function effectiveLevel(connection: Pick<Connection, 'scope' | 'allowed'>, resource: Resource): Level {
  const top = ceiling(connection.scope, resource);
  const set = normalizeAllowed(connection.allowed)[resource];
  return set ? lowerLevel(top, set) : top;
}

/** The levels for every resource, for the app's chips. */
export function levels(connection: Pick<Connection, 'scope' | 'allowed'>): Record<Resource, { ceiling: Level; level: Level }> {
  return Object.fromEntries(RESOURCES.map((r) => [r, { ceiling: ceiling(connection.scope, r), level: effectiveLevel(connection, r) }])) as Record<
    Resource,
    { ceiling: Level; level: Level }
  >;
}

export type Narrowing = { ok: true; allowed: Partial<Record<Resource, Level>>; widened: Resource[]; changed: Resource[] } | { ok: false; error: 'beyond_grant'; resource: Resource };

/**
 * Apply the person's new levels. Returns which resources were widened —
 * those are the ones that needed a signed approval — and the map to store.
 * A level above the ceiling is refused outright rather than clamped, so a
 * stale screen cannot silently ask for more than exists.
 */
export function narrow(connection: Pick<Connection, 'scope' | 'allowed'>, requested: Partial<Record<Resource, Level>>): Narrowing {
  const next = { ...normalizeAllowed(connection.allowed) };
  const widened: Resource[] = [];
  const changed: Resource[] = [];
  for (const r of RESOURCES) {
    const want = requested[r];
    if (!want) continue;
    const top = ceiling(connection.scope, r);
    if (ORDER[want] > ORDER[top]) return { ok: false, error: 'beyond_grant', resource: r };
    const current = effectiveLevel(connection, r);
    if (want === current) continue;
    changed.push(r);
    if (ORDER[want] > ORDER[current]) widened.push(r);
    if (want === top) delete next[r];
    else next[r] = want;
  }
  return { ok: true, allowed: next, widened, changed };
}

/** Which resource a tool touches; identity and bookkeeping tools touch none. */
export function resourceFor(tool: string): Resource | null {
  if (tool.startsWith('find_contacts') || tool === 'get_contact' || tool.startsWith('propose_contact')) return 'contacts';
  if (tool === 'find_notes' || tool === 'get_note') return 'notes';
  if (tool === 'identity_challenge' || tool === 'prove_identity' || tool === 'list_proposals') return null;
  return 'calendar';
}

export const PAUSED_NOTE = 'The person paused this assistant in Skeypr. Nothing can be read or suggested until they resume it in Settings › Connected assistants.';

export function narrowedWords(resource: Resource, level: Level): string {
  const thing = resource === 'contacts' ? 'contacts' : resource === 'notes' ? 'call notes' : 'calendar';
  if (level === 'off') return `The person turned ${thing} off for this assistant. They can allow it again in Skeypr › Connect.`;
  return `The person limited this assistant to reading ${thing === 'calendar' ? 'the calendar' : thing}. It can see but not suggest changes; they can widen that in Skeypr › Connect.`;
}

/** The legacy single value the app used to read; the calendar's level, for callers not yet on the map. */
export function legacyAllowed(connection: Pick<Connection, 'scope' | 'allowed'>): Allowed {
  return effectiveLevel(connection, 'calendar') === 'suggest' ? 'suggest' : 'read';
}

// --- the gate every tool call passes ---------------------------------------------

export type RefusalCode = 'all_paused' | 'paused' | 'expired' | 'plus_lapsed' | 'plus_grace' | 'narrowed' | 'verified_only' | 'quiet_hours';

export function plusState(plus: PlusCopy | undefined, nowMs: number): PlusState {
  if (!plus) return 'none';
  if (plus.tier === 'plus' && (plus.tierUntil === null || nowMs <= plus.tierUntil)) return 'active';
  if (plus.tierUntil !== null && nowMs <= plus.tierUntil + PLUS_GRACE_MS) return 'grace';
  return plus.tierUntil !== null || plus.tier === 'plus' ? 'lapsed' : 'none';
}

/** When a connection stops answering: what was stored, else ninety days from when it was made. */
export const expiresAtOf = (c: Pick<Connection, 'createdAt' | 'expiresAt'>): number => c.expiresAt ?? c.createdAt + CONNECTION_TTL_MS;

/** AG9's "verified", while it is fresh enough to still mean something. */
export const passportVerified = (c: Pick<Connection, 'identity'>, nowMs: number): boolean =>
  c.identity?.verified === true && nowMs - c.identity.checkedAt <= PASSPORT_STALE_MS;

export const isVerifiedVendor = (c: Pick<Connection, 'vendor' | 'identity'>, nowMs: number): boolean => c.vendor?.known === true || passportVerified(c, nowMs);

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Minutes past midnight in a zone; null when the zone is not one Intl knows. */
export function localMinutes(nowMs: number, tz: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(nowMs));
    const h = Number(parts.find((p) => p.type === 'hour')?.value);
    const m = Number(parts.find((p) => p.type === 'minute')?.value);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return (h % 24) * 60 + m;
  } catch {
    return null;
  }
}

export function validQuietHours(raw: unknown): { from: string; to: string; tz: string } | null {
  const q = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!q || typeof q.from !== 'string' || typeof q.to !== 'string' || typeof q.tz !== 'string') return null;
  if (!HHMM.test(q.from) || !HHMM.test(q.to) || q.from === q.to) return null;
  if (localMinutes(Date.now(), q.tz) === null) return null;
  return { from: q.from, to: q.to, tz: q.tz };
}

/** Inside the window, which may wrap midnight (22:00–07:00). */
export function inQuietHours(q: { from: string; to: string; tz: string }, nowMs: number): boolean {
  const now = localMinutes(nowMs, q.tz);
  if (now === null) return false;
  const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const from = toMin(q.from);
  const to = toMin(q.to);
  return from < to ? now >= from && now < to : now >= from || now < to;
}

export interface EnforceInput {
  connection: Connection;
  allPaused: boolean;
  plus: PlusCopy | undefined;
  nowMs: number;
  tool: string;
}

export type Enforcement = { ok: true } | { ok: false; code: RefusalCode; words: string };

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The only place refusal words live. */
export function refusalWords(code: RefusalCode, ctx: { connection: Connection; nowMs: number; resource?: Resource; level?: Level; plus?: PlusCopy }): string {
  switch (code) {
    case 'all_paused':
      return 'The person paused all of their assistants in Skeypr. Nothing can be read or suggested until they resume them in Skeypr › Connect.';
    case 'paused':
      return PAUSED_NOTE;
    case 'expired':
      return `This connection expired on ${day(expiresAtOf(ctx.connection))}. The person can renew it in Skeypr › Connect with one tap.`;
    case 'plus_grace': {
      const left = Math.max(1, Math.ceil(((ctx.plus?.tierUntil ?? ctx.nowMs) + PLUS_GRACE_MS - ctx.nowMs) / 86_400_000));
      return `The person's Skeypr Plus subscription has ended. This assistant can read for ${left} more day${left === 1 ? '' : 's'} but cannot make suggestions until Plus is resumed in the app.`;
    }
    case 'plus_lapsed':
      return "The person's Skeypr Plus subscription has ended, so Skeypr is not answering assistants right now. Their connections are kept and will work again when Plus is resumed in the app.";
    case 'narrowed':
      return narrowedWords(ctx.resource ?? 'calendar', ctx.level ?? 'read');
    case 'verified_only':
      return "The person only accepts suggestions from verified assistants, and this assistant's vendor is not verified yet. It can still read. Prove a key registered with AG9 (identity_challenge, then prove_identity) to be verified.";
    case 'quiet_hours': {
      const q = ctx.connection.quietHours!;
      return `It is quiet hours for this assistant (${q.from}–${q.to} ${q.tz}). Try again after ${q.to}.`;
    }
  }
}

/**
 * Every refusal the person can set, in one order, first hit wins. The
 * scope the token was granted is checked before this by the MCP server;
 * the daily budget is checked after, by the Durable Object's buckets, so a
 * refused call never spends it.
 */
export function enforce(input: EnforceInput): Enforcement {
  const { connection: c, nowMs, tool } = input;
  const refuse = (code: RefusalCode, extra: { resource?: Resource; level?: Level } = {}): Enforcement => ({ ok: false, code, words: refusalWords(code, { connection: c, nowMs, plus: input.plus, ...extra }) });
  const resource = resourceFor(tool);
  const wants: Level = resource && tool.startsWith('propose_') ? 'suggest' : 'read';
  if (input.allPaused) return refuse('all_paused');
  if (c.paused) return refuse('paused');
  if (nowMs > expiresAtOf(c)) return refuse('expired');
  const plus = plusState(input.plus, nowMs);
  if (plus === 'lapsed') return refuse('plus_lapsed');
  if (plus === 'grace' && wants === 'suggest') return refuse('plus_grace');
  if (resource) {
    const level = effectiveLevel(c, resource);
    if (level === 'off' || (level === 'read' && wants === 'suggest')) return refuse('narrowed', { resource, level });
  }
  if (wants === 'suggest' && c.verifiedOnly && !isVerifiedVendor(c, nowMs)) return refuse('verified_only');
  if (c.quietHours && inQuietHours(c.quietHours, nowMs)) return refuse('quiet_hours');
  return { ok: true };
}
