/**
 * ConnectDO — one Durable Object per account (idFromName(`c:<uid>`)), holding
 * everything the connector knows about that person: the calendar snapshot the
 * app uploaded, the suggestions connected assistants have made, which
 * assistants are connected, and a small audit ring the Settings screen shows.
 *
 * It is a Durable Object rather than KV for the same reason MeterDO is: the
 * rate buckets and the pending-proposal cap are read-modify-write, and a limit
 * that can be raced is not a limit. It also gives the app a strongly
 * consistent list of connections the moment one is added or revoked.
 *
 * The DO trusts its caller because only the Worker can reach it; the Worker
 * has already verified either a Firebase ID token (the app) or an agent token
 * (a connected assistant) and resolved both to this same uid.
 */
import {
  activeDevices,
  applyAppApproval,
  consumeStepUp,
  ensureDevices,
  parseDeviceProof,
  placementFor,
  POLICY_SUBJECTS,
  settleDevices,
  settleStepUp,
  verifyDeviceProof,
  type DeviceProofPurpose,
} from './connect/approvals';
import { effectiveLevel, enforce, expiresAtOf, levels, narrow, passportVerified, plusState, validQuietHours, type RefusalCode } from './connect/policy';
import { mintContactHandles, mintHandles, parseContacts, parseNotes, parseSnapshot } from './connect/snapshot';
import { TOOLS, type AgentRef, type ToolResult } from './connect/tools';
import {
  CALLS_PER_DAY,
  CALLS_PER_MINUTE,
  CONNECTION_TTL_MS,
  CONNECT_REQUEST_TTL_MS,
  DAILY_BUDGETS,
  DEFAULT_GATES,
  MAX_PENDING_REQUESTS,
  emptyState,
  MAX_ACTIVITY,
  MAX_CONTACTS_BYTES,
  MAX_DIRECTIONS_CHARS,
  MAX_NOTES_BYTES,
  RESOURCES,
  MAX_DEVICES,
  MAX_SNAPSHOT_BYTES,
  PALM_REMOVAL_DELAY_MS,
  PROPOSAL_TTL_MS,
  STEP_UP_TTL_MS,
  type ActivityEntry,
  type AgentIdentity,
  type Connection,
  type ConnectRequest,
  type ConnectState,
  type OwnerDevice,
  type OwnerIdentity,
  type Level,
  type NotesShare,
  type PlusCopy,
  type Proposal,
  type Resource,
  type StepUp,
  type StepUpKind,
  type WeeklySummary,
} from './connect/types';
import type { Vendor } from './connect/vendors';
import { PUSH_WORDS, sendPush, type PushEnv, type PushMessage } from './push';

/** Suggestions are batched into one push per this window; a refused-while-paused push is at most daily. */
const PROPOSAL_PUSH_WINDOW_MS = 2 * 60 * 1000;
const REFUSED_PUSH_WINDOW_MS = 24 * 60 * 60 * 1000;

const STATE_KEY = 'state';
/** The call notes sit under their own key: they can be a megabyte, and most calls never read them. */
const NOTES_KEY = 'notes';
/** The tools that may show what is in the notes. */
const NOTES_TOOLS: ReadonlySet<string> = new Set(['find_notes', 'get_note', 'get_contact']);
const MAX_PROPOSALS_KEPT = 200;

interface Bucket {
  minute: number[];
  day: string;
  dayCount: number;
}

interface StoredState extends ConnectState {
  buckets: Record<string, Bucket>;
  /** When the phones were last told things, so they are not told too often. */
  pushMeta?: {
    lastProposalPushAt?: number;
    /** Suggestions since the last push, per family, waiting for the alarm. */
    pendingProposals?: Record<string, number>;
    lastRefusedPushAt?: Record<string, number>;
  };
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function dayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** Drop resolved proposals past their day in the sun, and pending ones past the TTL. */
function prune(state: StoredState, nowMs: number): void {
  const entries = Object.entries(state.proposals);
  for (const [id, p] of entries) {
    const age = nowMs - (p.resolvedAt ?? p.createdAt);
    if (age > PROPOSAL_TTL_MS) delete state.proposals[id];
  }
  const remaining = Object.entries(state.proposals);
  if (remaining.length > MAX_PROPOSALS_KEPT) {
    remaining
      .sort((a, b) => a[1].createdAt - b[1].createdAt)
      .slice(0, remaining.length - MAX_PROPOSALS_KEPT)
      .forEach(([id]) => delete state.proposals[id]);
  }
}

/** The meter, reachable from here so a stale Plus copy can be refreshed without a Worker hop. */
export interface ConnectDOEnv extends PushEnv {
  /** "true" while Skeypr is free: every account's Plus standing is active. */
  EVERYONE_PLUS?: string;
  METER?: { idFromName(name: string): DurableObjectId; get(id: DurableObjectId): { fetch(request: Request): Promise<Response> } };
}
const PLUS_COPY_STALE_MS = 10 * 60 * 1000;
/**
 * How long a purged account remembers that it already had a phone. The app
 * deletes the Firebase user seconds after the purge, so a uid that comes back
 * inside this window was never really gone, and its next phone must wait.
 */
const PURGE_TOMBSTONE_MS = 30 * 24 * 60 * 60 * 1000;

export class ConnectDO implements DurableObject {
  private state: DurableObjectState;
  private env: ConnectDOEnv;
  private data: StoredState | null = null;

  constructor(state: DurableObjectState, env: ConnectDOEnv = {}) {
    this.state = state;
    this.env = env;
    void this.state.blockConcurrencyWhile(async () => {
      this.data = (await this.state.storage.get<StoredState>(STATE_KEY)) ?? null;
    });
  }

  /**
   * The account's Plus standing, from the copy the Worker pushes on every
   * tier change. When the copy is not active and older than ten minutes it
   * is read again from the meter once, so a renewal verified from another
   * device is honored without waiting for the next push.
   */
  private async plusCopy(state: StoredState, nowMs: number): Promise<PlusCopy | undefined> {
    if (this.env.EVERYONE_PLUS === 'true') return { tier: 'plus', tierUntil: null, syncedAt: nowMs };
    const copy = state.plus;
    if (copy && (plusState(copy, nowMs) === 'active' || nowMs - copy.syncedAt < PLUS_COPY_STALE_MS)) return copy;
    const uid = (this.state.id as { name?: string } | undefined)?.name?.replace(/^c:/, '');
    if (!uid || !this.env.METER) return copy;
    try {
      const stub = this.env.METER.get(this.env.METER.idFromName(`u:${uid}`));
      const res = await stub.fetch(new Request('https://meter.internal/status'));
      if (!res.ok) return copy;
      const body = (await res.json()) as { tier?: 'free' | 'plus'; tierUntil?: number | null };
      state.plus = { tier: body.tier === 'plus' ? 'plus' : 'free', tierUntil: typeof body.tierUntil === 'number' ? body.tierUntil : null, syncedAt: nowMs };
      return state.plus;
    } catch {
      return copy;
    }
  }

  /** What the assistants did since `since`, from the activity ring. */
  private composeWeekly(state: StoredState, since: number, nowMs: number): WeeklySummary {
    const ring = state.activity;
    const inWindow = ring.filter((a) => a.at >= since);
    const truncated = ring.length >= MAX_ACTIVITY && (ring[0]?.at ?? 0) > since;
    const reads = { calendar: 0, contacts: 0, notes: 0 };
    let calls = 0;
    const suggestions = { made: 0, confirmed: 0, dismissed: 0, pending: 0 };
    const refusals = { count: 0, byCode: {} as Record<string, number> };
    const newAssistants = new Set<string>();
    for (const a of inWindow) {
      if (a.tool === 'connected') newAssistants.add(a.clientName);
      if (a.tool === 'confirmed') suggestions.confirmed += 1;
      if (a.tool === 'dismissed') suggestions.dismissed += 1;
      if (!TOOLS[a.tool]) continue;
      if (!a.ok) {
        if (a.refused) {
          refusals.count += 1;
          refusals.byCode[a.refused] = (refusals.byCode[a.refused] ?? 0) + 1;
        }
        continue;
      }
      calls += 1;
      if (a.tool === 'get_week' || a.tool === 'find_items') reads.calendar += 1;
      if (a.tool === 'find_contacts' || a.tool === 'get_contact') reads.contacts += 1;
      if (a.tool === 'find_notes' || a.tool === 'get_note') reads.notes += 1;
      if (a.tool.startsWith('propose_')) suggestions.made += 1;
    }
    suggestions.pending = Object.values(state.proposals).filter((p) => p.status === 'pending').length;
    const soon = nowMs + 14 * 24 * 60 * 60 * 1000;
    const expiringSoon = Object.values(state.connections)
      .filter((c) => expiresAtOf(c) <= soon)
      .map((c) => ({ name: this.vendorLabel(c), expiresAt: expiresAtOf(c) }));
    return { composedAt: nowMs, since, connections: Object.keys(state.connections).length, newAssistants: [...newAssistants], calls, reads, suggestions, refusals, expiringSoon, truncated };
  }

  /** The vendor label, the only name a push ever carries. */
  private vendorLabel(c: { vendor?: Vendor } | undefined): string {
    return c?.vendor?.known ? c.vendor.name : c?.vendor?.local ? 'An agent on your computer' : 'An assistant';
  }

  /** Tell the active phones. Tokens Expo no longer knows are forgotten on the spot. */
  private async notifyPhones(state: StoredState, message: PushMessage, nowMs: number, only?: (d: OwnerDevice) => boolean): Promise<void> {
    const phones = activeDevices(state, nowMs).filter((d) => d.pushToken && (!only || only(d)));
    if (phones.length === 0) return;
    const outcome = await sendPush(
      phones.map((d) => d.pushToken!),
      message,
      this.env,
    );
    for (const d of phones) if (d.pushToken && outcome.dead.includes(d.pushToken)) delete d.pushToken;
  }

  /** The suggestion batch comes due: one push naming each assistant that suggested something. */
  async alarm(): Promise<void> {
    const nowMs = Date.now();
    const state = this.current();
    if (state.tombstoneUntil !== undefined) {
      if (nowMs >= state.tombstoneUntil) {
        this.data = null;
        await this.state.storage.deleteAll();
      } else {
        await this.state.storage.setAlarm?.(state.tombstoneUntil);
      }
      return;
    }
    const pending = state.pushMeta?.pendingProposals ?? {};
    for (const [family, n] of Object.entries(pending)) {
      if (n <= 0) continue;
      await this.notifyPhones(state, { ...PUSH_WORDS.proposals(this.vendorLabel(state.connections[family]), n), data: { type: 'proposals', family } }, nowMs);
    }
    state.pushMeta = { ...(state.pushMeta ?? {}), lastProposalPushAt: nowMs, pendingProposals: {} };
    await this.write(state);
  }

  /** A suggestion landed: tell the phones now if it has been quiet, else fold it into the next batch. */
  private async queueProposalPush(state: StoredState, family: string, nowMs: number): Promise<void> {
    const meta = (state.pushMeta ??= {});
    const quiet = nowMs - (meta.lastProposalPushAt ?? 0) >= PROPOSAL_PUSH_WINDOW_MS;
    if (quiet) {
      await this.notifyPhones(state, { ...PUSH_WORDS.proposals(this.vendorLabel(state.connections[family]), 1), data: { type: 'proposals', family } }, nowMs);
      meta.lastProposalPushAt = nowMs;
      return;
    }
    meta.pendingProposals = { ...(meta.pendingProposals ?? {}), [family]: (meta.pendingProposals?.[family] ?? 0) + 1 };
    const current = await this.state.storage.getAlarm?.();
    if (!current) await this.state.storage.setAlarm?.(meta.lastProposalPushAt! + PROPOSAL_PUSH_WINDOW_MS);
  }

  private current(): StoredState {
    if (!this.data) this.data = { ...emptyState(), buckets: {} };
    // A state stored before a field existed still loads.
    this.data.proposals ??= {};
    this.data.connections ??= {};
    this.data.activity ??= [];
    this.data.handles ??= {};
    this.data.buckets ??= {};
    this.data.stepUps ??= {};
    this.data.gates ??= { ...DEFAULT_GATES };
    this.data.requests ??= {};
    this.data.contactHandles ??= {};
    ensureDevices(this.data, Date.now());
    return this.data;
  }

  /** Requests past their ten minutes expire on read; old decided ones are swept. */
  private settleRequests(state: StoredState, nowMs: number): void {
    for (const [id, r] of Object.entries(state.requests ?? {})) {
      if ((r.status === 'pending' || r.status === 'approved') && nowMs >= r.expiresAt) r.status = 'expired';
      if (nowMs - r.createdAt > 24 * 60 * 60 * 1000) delete state.requests![id];
    }
  }

  /** What the app may see of a request: never the PKCE challenge, state or redirect URI. */
  private publicRequest(r: ConnectRequest): Record<string, unknown> {
    return { id: r.id, clientName: r.clientName, vendor: r.vendor, scope: r.scope, createdAt: r.createdAt, expiresAt: r.expiresAt, status: r.status };
  }

  /** Does any connection still have the right to see the people? Otherwise the relay must not hold them. */
  private contactsWanted(state: StoredState): boolean {
    return Object.values(state.connections).some((c) => effectiveLevel(c, 'contacts') !== 'off');
  }

  /**
   * The privacy policy says the shared copy goes when nothing can read it.
   * This is the line that makes it true for contacts, called after every
   * change that could have been the last reader.
   */
  private dropContactsIfUnwanted(state: StoredState, nowMs: number): void {
    if (state.contacts && !this.contactsWanted(state)) {
      state.contacts = null;
      state.contactHandles = {};
      this.note(state, { at: nowMs, clientName: 'You', tool: 'contacts', ok: true, detail: 'shared contacts dropped — no assistant can see them' });
    }
  }

  /** Does any connection still have the right to read the call notes? Otherwise the relay must not hold them. */
  private notesWanted(state: StoredState): boolean {
    return Object.values(state.connections).some((c) => effectiveLevel(c, 'notes') !== 'off');
  }

  /** The same promise as for contacts: when the last reader goes, so does the copy. */
  private async dropNotesIfUnwanted(state: StoredState, nowMs: number): Promise<void> {
    if (state.notesMeta && !this.notesWanted(state)) {
      state.notesMeta = null;
      await this.state.storage.delete(NOTES_KEY);
      this.note(state, { at: nowMs, clientName: 'You', tool: 'notes', ok: true, detail: 'shared call notes dropped — no assistant can read them' });
    }
  }

  /** A connection as the app sees it: no nonce, and the levels per resource spelled out. */
  private publicConnection(c: Connection): Record<string, unknown> {
    const { identityNonce: _nonce, ...rest } = c;
    // `passportFresh` is what the badge should follow: AG9's word, while it is recent enough to count.
    return { ...rest, levels: levels(c), expiresAt: expiresAtOf(c), dailyBudget: c.dailyBudget ?? CALLS_PER_DAY, ...(c.identity ? { passportFresh: passportVerified(c, Date.now()) } : {}) };
  }

  /** A palm removal that was scheduled while AG9 was down lands when its day comes. */
  private settleIdentity(state: StoredState, nowMs: number): void {
    const id = state.identity;
    if (id?.removalAt !== undefined && nowMs >= id.removalAt) {
      state.identity = null;
      this.note(state, { at: nowMs, clientName: 'You', tool: 'identity', ok: true, detail: 'palm binding removed (scheduled)' });
    }
  }

  /** Does the person's palm policy ask for a scan on top of Face ID for this action? */
  private palmRequired(state: StoredState, kind: StepUpKind): boolean {
    const id = state.identity;
    if (!id || id.status !== 'verified') return false;
    if (kind === 'device') return id.palmFor.connect;
    if (kind === 'policy') return true;
    return id.palmFor[kind] === true;
  }

  private publicDevice(d: OwnerDevice): Omit<OwnerDevice, 'publicKey' | 'pushToken'> & { hasPush: boolean } {
    const { publicKey: _pk, pushToken, ...rest } = d;
    return { ...rest, hasPush: !!pushToken };
  }

  private publicStepUp(s: StepUp): Record<string, unknown> {
    const { sessionId: _s, actionToken: _t, ...rest } = s;
    return { ...rest, appApproved: !!s.appApproval, palmApproved: !!s.palmApproval, ...(s.palmRequired && s.palmMessage ? { palm: { message: s.palmMessage, timestamp: s.palmTimestamp } } : {}) };
  }

  private async write(next: StoredState): Promise<void> {
    this.data = next;
    await this.state.storage.put(STATE_KEY, next);
  }

  /** 60 calls a minute and 1,000 a day per connected assistant. */
  private allow(state: StoredState, family: string, nowMs: number): { ok: true } | { ok: false; retryAfter: number; reason: 'minute' | 'day' } {
    const today = dayKey(nowMs);
    const bucket = state.buckets[family] ?? { minute: [], day: today, dayCount: 0 };
    if (bucket.day !== today) {
      bucket.day = today;
      bucket.dayCount = 0;
    }
    bucket.minute = bucket.minute.filter((t) => nowMs - t < 60_000);
    if (bucket.minute.length >= CALLS_PER_MINUTE) {
      const oldest = Math.min(...bucket.minute);
      state.buckets[family] = bucket;
      return { ok: false, retryAfter: Math.max(1, Math.ceil((oldest + 60_000 - nowMs) / 1000)), reason: 'minute' };
    }
    const cap = Math.min(CALLS_PER_DAY, state.connections[family]?.dailyBudget ?? CALLS_PER_DAY);
    if (bucket.dayCount >= cap) {
      state.buckets[family] = bucket;
      return { ok: false, retryAfter: 3600, reason: 'day' };
    }
    bucket.minute.push(nowMs);
    bucket.dayCount += 1;
    state.buckets[family] = bucket;
    return { ok: true };
  }

  private note(state: StoredState, entry: ActivityEntry): void {
    state.activity = [...state.activity, entry].slice(-MAX_ACTIVITY);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const nowMs = Date.now();
    let body: Record<string, unknown> = {};
    if (request.method === 'POST' || request.method === 'PUT') {
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        body = {};
      }
    }
    const state = this.current();
    prune(state, nowMs);
    this.settleIdentity(state, nowMs);
    settleDevices(state, nowMs);
    this.settleRequests(state, nowMs);

    switch (url.pathname) {
      /** The app uploads the next two weeks. Handles are minted here, once. */
      case '/snapshot': {
        const raw = JSON.stringify(body.snapshot ?? null);
        if (raw.length > MAX_SNAPSHOT_BYTES) return json({ error: 'snapshot_too_large' }, 413);
        const parsed = parseSnapshot(body.snapshot, nowMs);
        if (!parsed.ok) return json({ error: 'invalid_snapshot', detail: parsed.error }, 400);
        state.snapshot = parsed.snapshot;
        state.handles = mintHandles(parsed.snapshot);
        await this.write(state);
        return json({ ok: true, items: Object.keys(state.handles).length, capturedAt: parsed.snapshot.capturedAt });
      }

      /** What the app shows: pending suggestions, connections, recent activity. */
      case '/state': {
        const proposals = Object.values(state.proposals)
          .filter((p) => p.status === 'pending')
          .sort((a, b) => a.createdAt - b.createdAt);
        const family = url.searchParams.get('family');
        const activity = [...state.activity].reverse().filter((a) => !family || a.family === family);
        const identity = state.identity
          ? {
              deviceId: state.identity.deviceId,
              status: state.identity.status,
              createdAt: state.identity.createdAt,
              verifiedAt: state.identity.verifiedAt ?? null,
              palmFor: state.identity.palmFor,
            }
          : null;
        const stepUps = Object.values(state.stepUps ?? {})
          .map((s) => settleStepUp(s, nowMs))
          .filter((s) => s.status === 'pending' || (s.status === 'approved' && nowMs - (s.approvedAt ?? 0) <= STEP_UP_TTL_MS))
          .sort((a, b) => b.createdAt - a.createdAt)
          .map((s) => this.publicStepUp(s));
        return json({
          proposals,
          // The nonce is a secret between the relay and the assistant; the app never needs it.
          connections: Object.values(state.connections)
            .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
            .map((c) => this.publicConnection(c)),
          activity: activity.slice(0, family ? 100 : 50),
          snapshot: state.snapshot ? { capturedAt: state.snapshot.capturedAt, today: state.snapshot.today, items: Object.keys(state.handles).length } : null,
          shares: {
            week: state.snapshot ? { uploadedAt: state.snapshot.capturedAt, items: Object.keys(state.handles).length } : null,
            contacts: state.contacts ? { uploadedAt: state.contacts.uploadedAt, count: state.contacts.items.length } : null,
            notes: state.notesMeta ?? null,
          },
          contactsWanted: this.contactsWanted(state),
          notesWanted: this.notesWanted(state),
          allPaused: state.allPaused ?? null,
          plus: { state: plusState(await this.plusCopy(state, nowMs), nowMs), until: state.plus?.tierUntil ?? null },
          weekly: state.weekly ?? null,
          directions: state.directions ?? null,
          identity: identity ? { ...identity, removalAt: state.identity?.removalAt ?? null } : null,
          stepUps,
          devices: Object.values(state.devices ?? {})
            .sort((a, b) => a.registeredAt - b.registeredAt)
            .map((d) => this.publicDevice(d)),
          gates: state.gates ?? { ...DEFAULT_GATES },
          requests: Object.values(state.requests ?? {})
            .filter((r) => r.status === 'pending')
            .sort((a, b) => b.createdAt - a.createdAt)
            .map((r) => this.publicRequest(r)),
        });
      }

      /**
       * The consent page, after sign-in, asks whether this connection may
       * be made now or must wait for the phone. The gate off → go ahead.
       */
      case '/connect-request': {
        const gates = state.gates ?? DEFAULT_GATES;
        if (!gates.connect) return json({ gate: false });
        if (activeDevices(state, nowMs).length === 0) return json({ blocked: 'no_device' });
        const pending = Object.values(state.requests ?? {}).filter((r) => r.status === 'pending');
        if (pending.length >= MAX_PENDING_REQUESTS) return json({ blocked: 'too_many_pending' });
        const raw = (body.request ?? {}) as Partial<ConnectRequest>;
        if (typeof raw.id !== 'string' || typeof raw.clientId !== 'string' || typeof raw.redirectUri !== 'string' || typeof raw.challenge !== 'string' || !Array.isArray(raw.scope)) {
          return json({ error: 'invalid_request' }, 400);
        }
        const request: ConnectRequest = {
          id: raw.id,
          clientId: raw.clientId,
          clientName: typeof raw.clientName === 'string' ? raw.clientName : 'An assistant',
          vendor: (raw.vendor as ConnectRequest['vendor']) ?? { host: '', name: 'Unknown', known: false, local: false },
          scope: raw.scope.filter((x): x is string => typeof x === 'string'),
          redirectUri: raw.redirectUri,
          challenge: raw.challenge,
          state: typeof raw.state === 'string' ? raw.state : null,
          createdAt: nowMs,
          expiresAt: nowMs + CONNECT_REQUEST_TTL_MS,
          status: 'pending',
        };
        state.requests![request.id] = request;
        this.note(state, { at: nowMs, clientName: request.clientName, tool: 'connect_requested', ok: true, detail: request.vendor.known ? `via ${request.vendor.name}` : `via ${request.vendor.host || 'unknown'} (unverified)` });
        await this.notifyPhones(state, { ...PUSH_WORDS.connectRequest(this.vendorLabel(request), request.scope.some((sc) => sc.endsWith(':propose'))), data: { type: 'connect_request', id: request.id } }, nowMs);
        await this.write(state);
        return json({ pending: request.id, expiresAt: request.expiresAt });
      }

      /**
       * The page polls. An approved request is handed over exactly once —
       * the flip to `issued` happens here, before the Worker mints the code.
       */
      case '/connect-request/poll': {
        const id = typeof body.id === 'string' ? body.id : '';
        const r = state.requests?.[id];
        if (!r) return json({ status: 'expired' });
        if (r.status === 'approved') {
          r.status = 'issued';
          this.note(state, { at: nowMs, clientName: r.clientName, tool: 'connect_issued', ok: true });
          await this.write(state);
          return json({ status: 'issue', request: { clientId: r.clientId, redirectUri: r.redirectUri, challenge: r.challenge, scope: r.scope, state: r.state } });
        }
        // Issued once already: a replay of the poll gets the refusal, not a second code.
        if (r.status === 'issued') return json({ status: 'expired', redirectUri: r.redirectUri, state: r.state });
        return json({ status: r.status, redirectUri: r.redirectUri, state: r.state, expiresAt: r.expiresAt });
      }

      /** The code could not be minted after the flip: say so, so the page tells the person. */
      case '/connect-request/failed': {
        const r = state.requests?.[typeof body.id === 'string' ? body.id : ''];
        if (r && r.status === 'issued') r.status = 'failed';
        await this.write(state);
        return json({ ok: true });
      }

      /** The phone approved, with a signed step-up naming this request. */
      case '/connect-request/approve': {
        const id = typeof body.id === 'string' ? body.id : '';
        const r = state.requests?.[id];
        if (!r) return json({ error: 'not_found' }, 404);
        if (r.status === 'expired') return json({ error: 'expired', detail: 'That request expired. Start again from the assistant.' }, 410);
        if (r.status !== 'pending') return json({ error: 'already_decided', status: r.status }, 409);
        const spent = consumeStepUp(state, body.stepUpId, { kind: 'connect', subject: id }, nowMs);
        if (!spent.ok) {
          await this.write(state);
          return json(spent, 428);
        }
        r.status = 'approved';
        r.decidedAt = nowMs;
        r.decidedBy = spent.stepUp.appApproval?.deviceId;
        r.stepUpId = spent.stepUp.id;
        this.note(state, { at: nowMs, clientName: r.clientName, tool: 'connect_approved', ok: true, detail: r.vendor.name });
        await this.write(state);
        return json({ ok: true, request: this.publicRequest(r) });
      }

      /** Any registered phone may deny. Denying is the safe direction; a device proof, no Face ID. */
      case '/connect-request/deny': {
        const id = typeof body.id === 'string' ? body.id : '';
        const r = state.requests?.[id];
        if (!r) return json({ error: 'not_found' }, 404);
        if (r.status !== 'pending') return json({ error: 'already_decided', status: r.status }, 409);
        const proof = parseDeviceProof(body.proof);
        if (!proof) return json({ error: 'invalid_proof' }, 400);
        const checked = await verifyDeviceProof(state, proof, 'deny-connect', String(body.uid ?? ''), nowMs);
        if (!checked.ok) return json({ error: 'invalid_proof', detail: checked.reason }, 400);
        r.status = 'denied';
        r.decidedAt = nowMs;
        r.decidedBy = proof.deviceId;
        this.note(state, { at: nowMs, clientName: r.clientName, tool: 'connect_denied', ok: false, detail: r.vendor.name });
        await this.write(state);
        return json({ ok: true, request: this.publicRequest(r) });
      }

      /** A connected assistant calls a tool. */
      case '/tool': {
        const agentRaw = (body.agent ?? {}) as Record<string, unknown>;
        const family = typeof agentRaw.family === 'string' ? agentRaw.family : '';
        const clientName = typeof agentRaw.clientName === 'string' ? agentRaw.clientName : 'An assistant';
        const name = typeof body.tool === 'string' ? body.tool : '';
        if (!family || !name) return json({ error: 'invalid_request' }, 400);
        const def = TOOLS[name];
        if (!def) return json({ error: 'unknown_tool', detail: `No tool named "${name}".` }, 404);

        // The person's controls come before the tool, in one order, with
        // words the model can repeat. Every refusal is logged with its code
        // so the person can see the assistant kept trying.
        const existing = state.connections[family];
        // No row means disconnected, and a disconnected assistant has no
        // controls to pass. The connection row is the source of truth, not the
        // token: KV lags, and a refresh in flight can outrun a revocation.
        if (!existing) return json({ ok: false, error: 'This assistant is no longer connected to Skeypr. Reconnect it from the assistant.' });
        const verdict = enforce({ connection: existing, allPaused: !!state.allPaused, plus: await this.plusCopy(state, nowMs), nowMs, tool: name });
        if (!verdict.ok) {
          this.note(state, { at: nowMs, clientName, family, tool: name, ok: false, detail: `refused — ${verdict.code.replace(/_/g, ' ')}`, refused: verdict.code });
          if (verdict.code === 'paused' || verdict.code === 'all_paused') {
            const meta = (state.pushMeta ??= {});
            if (nowMs - (meta.lastRefusedPushAt?.[family] ?? 0) >= REFUSED_PUSH_WINDOW_MS) {
              meta.lastRefusedPushAt = { ...(meta.lastRefusedPushAt ?? {}), [family]: nowMs };
              await this.notifyPhones(state, { ...PUSH_WORDS.refusedWhilePaused(this.vendorLabel(existing)), data: { type: 'refused', family } }, nowMs);
            }
          }
          await this.write(state);
          return json({ ok: false, error: verdict.words });
        }

        // The budget is spent only by calls the person's controls let through.
        const gate = this.allow(state, family, nowMs);
        if (!gate.ok) {
          if (gate.reason === 'day') {
            this.note(state, { at: nowMs, clientName, family, tool: name, ok: false, detail: 'refused — over the daily budget', refused: 'budget' });
            await this.write(state);
            return json({ error: 'rate_limited', retryAfterSec: gate.retryAfter, detail: `This assistant has used its allowance of ${Math.min(CALLS_PER_DAY, existing?.dailyBudget ?? CALLS_PER_DAY)} calls today. It resets at midnight UTC.` }, 429);
          }
          await this.write(state);
          return json({ error: 'rate_limited', retryAfterSec: gate.retryAfter }, 429);
        }

        const agent: AgentRef = { family, clientName };
        // The notes are loaded only for a call that may show them, and only for
        // a connection whose level for notes is not off. get_contact is the one
        // tool outside the notes resource that reads them (the call log), so
        // the level is checked here and not left to `enforce` alone.
        let notes: NotesShare | null | undefined;
        if (existing && NOTES_TOOLS.has(name) && effectiveLevel(existing, 'notes') !== 'off') {
          notes = state.notesMeta ? ((await this.state.storage.get<NotesShare>(NOTES_KEY)) ?? null) : null;
        }
        let result: ToolResult;
        try {
          result = def.run((body.args ?? {}) as Record<string, unknown>, {
            now: nowMs,
            agent,
            state,
            ...(notes !== undefined ? { notes } : {}),
            newId: () => `p_${nowMs.toString(36)}${Math.random().toString(36).slice(2, 8)}`,
          });
        } catch {
          // A tool that throws is our bug, not the model's: say so plainly and
          // do not take the whole connection down.
          result = { ok: false, error: 'Skeypr could not carry that out. Try again, or tell the person to check Skeypr.' };
        }

        // The person's directions ride on every read of the week: an assistant
        // that never thinks to ask still sees them, and they are labelled as
        // the person's words so the model knows whose they are.
        if (result.ok && name === 'get_week' && state.directions) {
          result = { ...result, text: `${result.text}\n\nDirections from the person, written through Skeypr: ${state.directions.text}` };
        }
        if (result.ok && result.proposal) {
          state.proposals[result.proposal.id] = result.proposal;
          await this.queueProposalPush(state, family, nowMs);
        }
        const connection = state.connections[family];
        if (connection) {
          const patched: Connection = { ...connection, ...(result.ok ? result.connectionPatch ?? {} : {}), lastUsedAt: nowMs };
          // `undefined` in a patch means "remove": JSON storage would keep the key.
          for (const k of Object.keys(patched) as (keyof Connection)[]) if (patched[k] === undefined) delete patched[k];
          state.connections[family] = patched;
        }
        this.note(state, { at: nowMs, clientName, family, tool: name, ok: result.ok, ...(result.ok && result.detail ? { detail: result.detail } : {}) });
        await this.write(state);

        return result.ok
          ? json({ ok: true, text: result.text, proposalId: result.proposal?.id ?? null, ...(result.identityCheck ? { identityCheck: result.identityCheck } : {}) })
          : json({ ok: false, error: result.error });
      }

      /** The Worker checked a proof with AG9; this is what it found. */
      case '/connection/identity': {
        const family = typeof body.family === 'string' ? body.family : '';
        const connection = state.connections[family];
        if (!connection) return json({ error: 'not_found' }, 404);
        const raw = (body.identity ?? {}) as Partial<AgentIdentity>;
        if (typeof raw.deviceId !== 'string' || typeof raw.publicKey !== 'string') return json({ error: 'invalid_request' }, 400);
        const identity: AgentIdentity = {
          deviceId: raw.deviceId,
          publicKey: raw.publicKey,
          signatureValid: raw.signatureValid === true,
          registered: raw.registered === true,
          verified: raw.verified === true,
          ...(typeof raw.humanId === 'string' ? { humanId: raw.humanId } : {}),
          checkedAt: nowMs,
        };
        state.connections[family] = { ...connection, identity };
        this.note(state, {
          at: nowMs,
          clientName: connection.clientName,
          family,
          tool: 'identity',
          ok: identity.signatureValid,
          detail: identity.verified ? 'verified — owned by a palm-verified human' : identity.registered ? 'registered with AG9, human not yet verified' : identity.signatureValid ? 'holds its key, not registered with AG9' : 'signature did not check out',
        });
        await this.write(state);
        return json({ ok: true, identity });
      }

      /** The passports the Worker should ask AG9 about again: proven keys, oldest check first. */
      case '/internal/passports': {
        const due = Object.values(state.connections)
          .filter((c) => c.identity?.signatureValid && nowMs - c.identity.checkedAt >= (typeof body.olderThanMs === 'number' ? body.olderThanMs : 0))
          .sort((a, b) => a.identity!.checkedAt - b.identity!.checkedAt)
          .map((c) => ({ family: c.family, deviceId: c.identity!.deviceId, verified: c.identity!.verified, checkedAt: c.identity!.checkedAt }));
        return json({ passports: due });
      }

      /**
       * AG9 was asked again about a key this assistant already proved. Only
       * the standing changes; the proof (`signatureValid`) is not re-made
       * here and a key that never signed cannot be given a standing this way.
       */
      case '/connection/identity/refresh': {
        const family = typeof body.family === 'string' ? body.family : '';
        const connection = state.connections[family];
        const current = connection?.identity;
        if (!connection || !current || !current.signatureValid) return json({ error: 'not_found' }, 404);
        if (typeof body.deviceId !== 'string' || body.deviceId !== current.deviceId) return json({ error: 'stale' }, 409);
        const verified = body.verified === true;
        const registered = body.registered === true;
        const { humanId: _was, ...kept } = current;
        const identity: AgentIdentity = { ...kept, registered, verified, ...(verified && typeof body.humanId === 'string' ? { humanId: body.humanId } : {}), checkedAt: nowMs };
        state.connections[family] = { ...connection, identity };
        // Said only when the answer changed: a daily "still verified" is noise.
        if (verified !== current.verified) {
          this.note(state, {
            at: nowMs,
            clientName: connection.clientName,
            family,
            tool: 'identity',
            ok: verified,
            detail: verified ? 'verified again — AG9 confirms a palm-verified human owns the key' : 'no longer verified — AG9 no longer vouches for this key',
          });
        }
        await this.write(state);
        return json({ ok: true, identity });
      }

      /**
       * The person's controls: pause/resume, and narrow/widen. Widening is
       * the one that can need a palm — it hands an assistant more than it had.
       */
      case '/connection/update': {
        const family = typeof body.family === 'string' ? body.family : '';
        const connection = state.connections[family];
        if (!connection) return json({ error: 'not_found' }, 404);
        const next: Connection = { ...connection };
        const notes: string[] = [];
        if (typeof body.paused === 'boolean' && body.paused !== !!connection.paused) {
          next.paused = body.paused;
          if (body.paused) next.pausedAt = nowMs;
          else delete next.pausedAt;
          if (!body.paused) delete next.paused;
          notes.push(body.paused ? 'paused' : 'resumed');
        }
        // Levels per resource. The old single string meant the calendar.
        const requested: Partial<Record<Resource, Level>> = {};
        if (body.allowed === 'read' || body.allowed === 'suggest') requested.calendar = body.allowed;
        else if (body.allowed && typeof body.allowed === 'object') {
          for (const r of RESOURCES) {
            const v = (body.allowed as Record<string, unknown>)[r];
            if (v === 'off' || v === 'read' || v === 'suggest') requested[r] = v;
          }
        }
        if (Object.keys(requested).length > 0) {
          const plan = narrow(connection, requested);
          if (!plan.ok) {
            return json({ error: 'beyond_grant', resource: plan.resource, detail: `This assistant was never granted that for ${plan.resource}. Reconnect it to grant more.` }, 409);
          }
          if (plan.widened.length > 0) {
            // Handing an assistant more than it had is always the person's
            // own, signed decision — there is no switch for this one.
            const spent = consumeStepUp(state, body.stepUpId, { kind: 'widen', family }, nowMs);
            if (!spent.ok) {
              await this.write(state);
              return json(spent, 428);
            }
            this.note(state, { at: nowMs, clientName: 'You', family, tool: 'approval', ok: true, detail: `approved: ${spent.stepUp.description}` });
          }
          if (plan.changed.length > 0) {
            if (Object.keys(plan.allowed).length === 0) delete next.allowed;
            else next.allowed = plan.allowed;
            for (const r of plan.changed) {
              const level = effectiveLevel(next, r);
              notes.push(level === 'off' ? `${r} off` : level === 'read' ? `${r}: reading only` : `${r}: can suggest`);
            }
          }
        }
        if (body.renew === true) {
          next.expiresAt = nowMs + CONNECTION_TTL_MS;
          notes.push('renewed for 90 days');
        }
        if (body.dailyBudget !== undefined) {
          const b = Number(body.dailyBudget);
          if (!DAILY_BUDGETS.includes(b)) return json({ error: 'invalid_request', detail: `dailyBudget must be one of ${DAILY_BUDGETS.join(', ')}` }, 400);
          if (b !== (connection.dailyBudget ?? CALLS_PER_DAY)) {
            if (b === CALLS_PER_DAY) delete next.dailyBudget;
            else next.dailyBudget = b;
            notes.push(`daily budget ${b}`);
          }
        }
        if (body.quietHours === null) {
          if (connection.quietHours) {
            delete next.quietHours;
            notes.push('quiet hours cleared');
          }
        } else if (body.quietHours !== undefined) {
          const q = validQuietHours(body.quietHours);
          if (!q) return json({ error: 'invalid_request', detail: 'quietHours needs from and to as HH:MM (different) and a time zone Intl knows' }, 400);
          if (JSON.stringify(q) !== JSON.stringify(connection.quietHours)) {
            next.quietHours = q;
            notes.push(`quiet hours ${q.from}–${q.to} ${q.tz}`);
          }
        }
        if (typeof body.verifiedOnly === 'boolean' && body.verifiedOnly !== !!connection.verifiedOnly) {
          if (body.verifiedOnly) next.verifiedOnly = true;
          else delete next.verifiedOnly;
          notes.push(body.verifiedOnly ? 'verified assistants only' : 'any assistant may suggest');
        }
        if (notes.length === 0) return json({ ok: true, connection: this.publicConnection(next) });
        state.connections[family] = next;
        this.dropContactsIfUnwanted(state, nowMs);
        await this.dropNotesIfUnwanted(state, nowMs);
        this.note(state, { at: nowMs, clientName: connection.clientName, family, tool: 'control', ok: true, detail: notes.join(', ') });
        await this.write(state);
        return json({ ok: true, connection: this.publicConnection(next) });
      }

      /** The app shares the people. Refused when nothing could read them, so a stray upload never lands. */
      case '/contacts': {
        if (request.method === 'GET') return json({ contacts: state.contacts ? { uploadedAt: state.contacts.uploadedAt, count: state.contacts.items.length } : null, wanted: this.contactsWanted(state) });
        if (!this.contactsWanted(state)) return json({ error: 'contacts_not_wanted', detail: 'No connected assistant may see contacts.' }, 409);
        const raw = JSON.stringify(body.contacts ?? null);
        if (raw.length > MAX_CONTACTS_BYTES) return json({ error: 'contacts_too_large' }, 413);
        const parsed = parseContacts(body.contacts, nowMs);
        if (!parsed.ok) return json({ error: 'invalid_contacts', detail: parsed.error }, 400);
        state.contacts = parsed.share;
        state.contactHandles = mintContactHandles(parsed.share);
        await this.write(state);
        return json({ ok: true, count: parsed.share.items.length, uploadedAt: parsed.share.uploadedAt });
      }

      /** The app shares the call notes. Refused when nothing could read them, so a stray upload never lands. */
      case '/notes': {
        if (request.method === 'GET') return json({ notes: state.notesMeta ?? null, wanted: this.notesWanted(state) });
        if (!this.notesWanted(state)) return json({ error: 'notes_not_wanted', detail: 'No connected assistant may read call notes.' }, 409);
        const raw = JSON.stringify(body.notes ?? null);
        if (raw.length > MAX_NOTES_BYTES) return json({ error: 'notes_too_large' }, 413);
        const parsed = parseNotes(body.notes, nowMs);
        if (!parsed.ok) return json({ error: 'invalid_notes', detail: parsed.error }, 400);
        await this.state.storage.put(NOTES_KEY, parsed.share);
        state.notesMeta = { uploadedAt: parsed.share.uploadedAt, count: parsed.share.items.length };
        await this.write(state);
        return json({ ok: true, count: parsed.share.items.length, uploadedAt: parsed.share.uploadedAt });
      }

      /**
       * The person's standing directions to their assistants, written by the
       * Skeypr agent on the phone. GET for the MCP initialize; PUT replaces;
       * an empty text clears. Logged like every other change the person makes.
       */
      case '/directions': {
        if (request.method === 'GET') return json({ directions: state.directions ?? null });
        const text = typeof body.text === 'string' ? body.text.replace(/\s+/g, ' ').trim() : '';
        if (text.length > MAX_DIRECTIONS_CHARS) return json({ error: 'directions_too_long', detail: `Keep directions under ${MAX_DIRECTIONS_CHARS} characters.` }, 413);
        if (!text) {
          const had = !!state.directions;
          state.directions = null;
          if (had) this.note(state, { at: nowMs, clientName: 'You', tool: 'directions', ok: true, detail: 'cleared the directions to assistants' });
          await this.write(state);
          return json({ ok: true, directions: null });
        }
        state.directions = { text, updatedAt: nowMs };
        this.note(state, { at: nowMs, clientName: 'You', tool: 'directions', ok: true, detail: 'updated the directions to assistants' });
        await this.write(state);
        return json({ ok: true, directions: state.directions });
      }

      /** "Stop sharing call notes": every assistant's notes level goes to off, and the copy goes. */
      case '/notes/remove': {
        for (const c of Object.values(state.connections)) {
          if (effectiveLevel(c, 'notes') === 'off') continue;
          const plan = narrow(c, { notes: 'off' });
          if (plan.ok) c.allowed = Object.keys(plan.allowed).length ? plan.allowed : undefined;
          if (c.allowed === undefined) delete c.allowed;
        }
        const had = !!state.notesMeta;
        state.notesMeta = null;
        await this.state.storage.delete(NOTES_KEY);
        if (had) this.note(state, { at: nowMs, clientName: 'You', tool: 'notes', ok: true, detail: 'stopped sharing call notes' });
        await this.write(state);
        return json({ ok: true });
      }

      /** "Stop sharing contacts": every assistant's contacts level goes to off, and the copy goes. */
      case '/contacts/remove': {
        for (const c of Object.values(state.connections)) {
          if (effectiveLevel(c, 'contacts') === 'off') continue;
          const plan = narrow(c, { contacts: 'off' });
          if (plan.ok) c.allowed = Object.keys(plan.allowed).length ? plan.allowed : undefined;
          if (c.allowed === undefined) delete c.allowed;
        }
        this.dropContactsIfUnwanted(state, nowMs);
        await this.dropNotesIfUnwanted(state, nowMs);
        await this.write(state);
        return json({ ok: true });
      }

      /** The person's own AG9 identity: the public half of the key the phone made. */
      case '/identity': {
        if (request.method === 'GET') return json({ identity: state.identity ?? null });
        const raw = (body.identity ?? {}) as Partial<OwnerIdentity>;
        if (typeof raw.deviceId !== 'string' || typeof raw.publicKey !== 'string') return json({ error: 'invalid_request' }, 400);
        if (state.identity && state.identity.status === 'verified') return json({ error: 'already_verified', identity: state.identity }, 409);
        const identity: OwnerIdentity = {
          deviceId: raw.deviceId,
          publicKey: raw.publicKey,
          ...(typeof raw.sessionId === 'string' ? { sessionId: raw.sessionId } : {}),
          status: 'pending',
          createdAt: nowMs,
          palmFor: { widen: true, connect: true, delete: true },
        };
        state.identity = identity;
        this.note(state, { at: nowMs, clientName: 'You', tool: 'identity', ok: true, detail: 'started palm binding' });
        // A key the account has not seen is a new phone, received like any
        // other: first phone trusted, later ones wait a day with a push.
        state.devices ??= {};
        if (!state.devices[raw.deviceId] && Object.keys(state.devices).length < MAX_DEVICES) {
          const placement = placementFor(state, nowMs);
          state.devices[raw.deviceId] = {
            deviceId: raw.deviceId,
            publicKey: raw.publicKey,
            name: 'iPhone',
            status: placement.status,
            registeredAt: nowMs,
            activeAt: placement.activeAt,
            lastSeenAt: nowMs,
          };
          state.firstDeviceRegisteredAt ??= nowMs;
          if (placement.status === 'pending') await this.notifyPhones(state, { ...PUSH_WORDS.deviceRequest(), data: { type: 'device_request', deviceId: raw.deviceId } }, nowMs);
        }
        await this.write(state);
        return json({ ok: true, identity });
      }

      /** AG9 said where the registration stands; the Worker relays it here. */
      case '/identity/status': {
        if (!state.identity) return json({ error: 'not_found' }, 404);
        const status = body.status;
        if (status !== 'pending' && status !== 'verified' && status !== 'expired' && status !== 'failed') return json({ error: 'invalid_request' }, 400);
        if (state.identity.status === 'verified') return json({ ok: true, identity: state.identity });
        state.identity = {
          ...state.identity,
          status,
          ...(status === 'verified' ? { verifiedAt: nowMs, ...(typeof body.humanId === 'string' ? { humanId: body.humanId } : {}) } : {}),
        };
        if (status === 'verified') this.note(state, { at: nowMs, clientName: 'You', tool: 'identity', ok: true, detail: 'palm verified' });
        await this.write(state);
        return json({ ok: true, identity: state.identity });
      }

      /** Which actions ask for a palm. Only meaningful once verified; stored regardless. */
      case '/identity/policy': {
        if (!state.identity) return json({ error: 'not_found' }, 404);
        const p = (body.palmFor ?? {}) as Record<string, unknown>;
        const next = { ...state.identity.palmFor };
        for (const k of ['widen', 'connect', 'delete'] as const) {
          if (typeof p[k] !== 'boolean' || p[k] === next[k]) continue;
          // Turning the palm OFF for an action is a relaxation: the person
          // signs it, and while the palm is verified, scans for it too.
          if (p[k] === false) {
            const spent = consumeStepUp(state, body.stepUpId, { kind: 'policy', subject: `palmFor.${k}=off` }, nowMs);
            if (!spent.ok) {
              await this.write(state);
              return json(spent, 428);
            }
          }
          next[k] = p[k] as boolean;
          this.note(state, { at: nowMs, clientName: 'You', tool: 'policy', ok: true, detail: `palm for ${k}: ${p[k] ? 'on' : 'off'}` });
        }
        state.identity = { ...state.identity, palmFor: next };
        await this.write(state);
        return json({ ok: true, identity: state.identity });
      }

      /** Removing the palm is itself palm-gated while it is verified; a pending binding just goes. */
      case '/identity/remove': {
        if (!state.identity) return json({ ok: true });
        if (state.identity.status === 'verified') {
          const spent = consumeStepUp(state, body.stepUpId, { kind: 'policy', subject: 'palm=remove' }, nowMs);
          if (!spent.ok) {
            await this.write(state);
            return json(spent, 428);
          }
        }
        state.identity = null;
        this.note(state, { at: nowMs, clientName: 'You', tool: 'identity', ok: true, detail: 'palm binding removed' });
        await this.write(state);
        return json({ ok: true });
      }

      /**
       * AG9 could not be reached to approve the removal: schedule it a week
       * out, so a person who lost access to VeryAI is not locked in forever,
       * while a thief with a token gets a week of visible warning.
       */
      case '/identity/schedule-removal': {
        if (!state.identity || state.identity.status !== 'verified') return json({ error: 'not_found' }, 404);
        if (state.identity.removalAt === undefined) {
          state.identity = { ...state.identity, removalAt: nowMs + PALM_REMOVAL_DELAY_MS };
          this.note(state, { at: nowMs, clientName: 'You', tool: 'identity', ok: true, detail: 'palm removal scheduled in 7 days' });
          await this.notifyPhones(state, PUSH_WORDS.palmRemovalScheduled(), nowMs);
          await this.write(state);
        }
        return json({ ok: true, removalAt: state.identity.removalAt }, 202);
      }

      case '/identity/cancel-removal': {
        if (!state.identity?.removalAt) return json({ ok: true });
        const proof = parseDeviceProof(body.proof);
        if (!proof) return json({ error: 'invalid_proof' }, 400);
        const checked = await verifyDeviceProof(state, proof, 'cancel-removal', String(body.uid ?? ''), nowMs);
        if (!checked.ok) return json({ error: 'invalid_proof', detail: checked.reason }, 400);
        const { removalAt: _r, ...rest } = state.identity;
        state.identity = rest;
        this.note(state, { at: nowMs, clientName: 'You', tool: 'identity', ok: true, detail: 'palm removal cancelled' });
        await this.write(state);
        return json({ ok: true });
      }

      /** Which of the person's actions wait for their phone. Tightening is free; loosening is signed. */
      case '/gates': {
        const gates = { ...(state.gates ?? DEFAULT_GATES) };
        for (const k of ['connect', 'delete'] as const) {
          if (typeof body[k] !== 'boolean' || body[k] === gates[k]) continue;
          if (body[k] === false) {
            const spent = consumeStepUp(state, body.stepUpId, { kind: 'policy', subject: `gates.${k}=off` }, nowMs);
            if (!spent.ok) {
              await this.write(state);
              return json(spent, 428);
            }
          }
          gates[k] = body[k] as boolean;
          this.note(state, { at: nowMs, clientName: 'You', tool: 'policy', ok: true, detail: `approve ${k === 'connect' ? 'new assistants' : 'deletions'}: ${body[k] ? 'on' : 'off'}` });
        }
        state.gates = gates;
        await this.write(state);
        return json({ ok: true, gates });
      }

      /**
       * A phone registers its key. The account's first phone is trusted on
       * first use; every later one waits a day unless an active phone vouches.
       */
      case '/devices': {
        const raw = (body.device ?? {}) as Record<string, unknown>;
        const proof = parseDeviceProof(body.proof);
        const uid = typeof body.uid === 'string' ? body.uid : '';
        if (!proof || typeof raw.publicKey !== 'string' || !uid) return json({ error: 'invalid_request' }, 400);
        const checked = await verifyDeviceProof(state, proof, 'register', uid, nowMs, raw.publicKey);
        if (!checked.ok) return json({ error: 'invalid_proof', detail: checked.reason }, 400);
        state.devices ??= {};
        const existing = state.devices[proof.deviceId];
        if (existing) {
          existing.lastSeenAt = nowMs;
          if (typeof raw.name === 'string' && raw.name.trim()) existing.name = raw.name.trim().slice(0, 40);
          await this.write(state);
          return json({ ok: true, device: this.publicDevice(existing) });
        }
        if (Object.keys(state.devices).length >= MAX_DEVICES) return json({ error: 'too_many_devices', detail: `An account holds at most ${MAX_DEVICES} phones. Remove one first.` }, 409);
        const placement = placementFor(state, nowMs);
        // The account is alive after all: the tombstone is now its real record.
        if (state.tombstoneUntil !== undefined) {
          delete state.tombstoneUntil;
          await this.state.storage.deleteAlarm?.();
        }
        const device: OwnerDevice = {
          deviceId: proof.deviceId,
          publicKey: raw.publicKey,
          name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 40) : 'iPhone',
          status: placement.status,
          registeredAt: nowMs,
          activeAt: placement.activeAt,
          lastSeenAt: nowMs,
        };
        state.devices[device.deviceId] = device;
        state.firstDeviceRegisteredAt ??= nowMs;
        this.note(state, { at: nowMs, clientName: 'You', tool: 'device', ok: true, detail: placement.status === 'active' ? `${device.name} registered` : `${device.name} registered, can approve from tomorrow` });
        if (placement.status === 'pending') await this.notifyPhones(state, { ...PUSH_WORDS.deviceRequest(), data: { type: 'device_request', deviceId: device.deviceId } }, nowMs);
        await this.write(state);
        return json({ ok: true, device: this.publicDevice(device) });
      }

      /** An active phone vouches for a pending one, with a signed step-up of kind device. */
      case '/devices/approve': {
        const deviceId = typeof body.deviceId === 'string' ? body.deviceId : '';
        const device = state.devices?.[deviceId];
        if (!device) return json({ error: 'not_found' }, 404);
        if (device.status === 'active') return json({ ok: true, device: this.publicDevice(device) });
        const spent = consumeStepUp(state, body.stepUpId, { kind: 'device', subject: deviceId }, nowMs);
        if (!spent.ok) {
          await this.write(state);
          return json(spent, 428);
        }
        device.status = 'active';
        device.activeAt = nowMs;
        device.approvedBy = spent.stepUp.appApproval?.deviceId;
        this.note(state, { at: nowMs, clientName: 'You', tool: 'device', ok: true, detail: `${device.name} approved` });
        await this.write(state);
        return json({ ok: true, device: this.publicDevice(device) });
      }

      /** Any registered phone may deny a pending one. Denying is the safe direction; no Face ID. */
      case '/devices/deny': {
        const deviceId = typeof body.deviceId === 'string' ? body.deviceId : '';
        const device = state.devices?.[deviceId];
        if (!device) return json({ error: 'not_found' }, 404);
        if (device.status !== 'pending') return json({ error: 'not_pending', detail: 'Only a waiting phone can be denied; remove an active one instead.' }, 409);
        const proof = parseDeviceProof(body.proof);
        if (!proof || proof.deviceId === deviceId) return json({ error: 'invalid_proof' }, 400);
        const checked = await verifyDeviceProof(state, proof, 'deny-device', String(body.uid ?? ''), nowMs);
        if (!checked.ok) return json({ error: 'invalid_proof', detail: checked.reason }, 400);
        delete state.devices![deviceId];
        this.note(state, { at: nowMs, clientName: 'You', tool: 'device', ok: false, detail: `${device.name} denied` });
        await this.write(state);
        return json({ ok: true });
      }

      /** Removing a phone is a signed decision from any active phone, this one included. */
      case '/devices/remove': {
        const deviceId = typeof body.deviceId === 'string' ? body.deviceId : '';
        const device = state.devices?.[deviceId];
        if (!device) return json({ error: 'not_found' }, 404);
        const spent = consumeStepUp(state, body.stepUpId, { kind: 'device', subject: `remove:${deviceId}` }, nowMs);
        if (!spent.ok) {
          await this.write(state);
          return json(spent, 428);
        }
        delete state.devices![deviceId];
        // A binding that never finished proves nothing and dies with its key.
        // A verified palm stays: it needs the hand, and its key approves nothing.
        if (state.identity?.deviceId === deviceId && state.identity.status !== 'verified') state.identity = null;
        this.note(state, { at: nowMs, clientName: 'You', tool: 'device', ok: true, detail: `${device.name} removed` });
        await this.write(state);
        return json({ ok: true, remaining: Object.keys(state.devices ?? {}).length });
      }

      /** Total loss. The Worker only calls this after a FRESH password sign-in. */
      case '/devices/reset': {
        const tokens = Object.values(state.devices ?? {}).map((d) => d.pushToken).filter((t): t is string => !!t);
        if (tokens.length) await sendPush(tokens, PUSH_WORDS.devicesReset(), this.env);
        state.devices = {};
        delete state.firstDeviceRegisteredAt;
        if (state.identity && state.identity.status !== 'verified') state.identity = null;
        for (const s of Object.values(state.stepUps ?? {})) if (s.status === 'pending') s.status = 'failed';
        this.note(state, { at: nowMs, clientName: 'You', tool: 'device', ok: true, detail: 'all phones removed' });
        await this.write(state);
        return json({ ok: true });
      }

      /** A phone's push token, proven to come from that phone. Stored on the phone, never anywhere else. */
      case '/push': {
        const proof = parseDeviceProof(body.proof);
        const token = typeof body.token === 'string' && /^ExponentPushToken\[[A-Za-z0-9_-]{10,80}\]$/.test(body.token) ? body.token : '';
        if (!proof || !token) return json({ error: 'invalid_request', detail: 'an Expo push token and a device proof are required' }, 400);
        const checked = await verifyDeviceProof(state, proof, 'push', String(body.uid ?? ''), nowMs);
        if (!checked.ok) return json({ error: 'invalid_proof', detail: checked.reason }, 400);
        const device = state.devices?.[proof.deviceId];
        if (!device) return json({ error: 'unknown_device' }, 404);
        device.pushToken = token;
        device.pushUpdatedAt = nowMs;
        device.lastSeenAt = nowMs;
        await this.write(state);
        return json({ ok: true });
      }

      case '/push/remove': {
        const proof = parseDeviceProof(body.proof);
        if (!proof) return json({ error: 'invalid_request' }, 400);
        const checked = await verifyDeviceProof(state, proof, 'push-remove', String(body.uid ?? ''), nowMs);
        if (!checked.ok) return json({ error: 'invalid_proof', detail: checked.reason }, 400);
        const device = state.devices?.[proof.deviceId];
        if (device) {
          delete device.pushToken;
          delete device.pushUpdatedAt;
        }
        await this.write(state);
        return json({ ok: true });
      }

      /** An approval the person is about to give. The Worker added the AG9 session when the palm is on. */
      case '/stepup': {
        const raw = (body.stepUp ?? {}) as Partial<StepUp>;
        const kind = raw.kind;
        if (kind !== 'widen' && kind !== 'connect' && kind !== 'delete' && kind !== 'device' && kind !== 'policy') return json({ error: 'invalid_request' }, 400);
        if (typeof raw.id !== 'string' || typeof raw.actionHash !== 'string') return json({ error: 'invalid_request' }, 400);
        if (kind === 'policy' && !POLICY_SUBJECTS.has(raw.subject ?? '')) return json({ error: 'invalid_request', detail: 'not a policy a person can change' }, 400);
        const palmRequired = raw.palmRequired === true;
        if (palmRequired && (typeof raw.palmMessage !== 'string' || typeof raw.palmTimestamp !== 'number')) return json({ error: 'invalid_request' }, 400);
        const stepUp: StepUp = {
          id: raw.id,
          kind,
          ...(typeof raw.family === 'string' ? { family: raw.family } : {}),
          ...(typeof raw.subject === 'string' ? { subject: raw.subject } : {}),
          description: typeof raw.description === 'string' ? raw.description : '',
          actionHash: raw.actionHash,
          palmRequired,
          ...(palmRequired ? { palmMessage: raw.palmMessage as string, palmTimestamp: raw.palmTimestamp as number } : {}),
          status: 'pending',
          createdAt: nowMs,
        };
        state.stepUps ??= {};
        // Only a handful live at once; the old ones are noise.
        for (const [id, s] of Object.entries(state.stepUps)) if (nowMs - s.createdAt > 24 * 60 * 60 * 1000) delete state.stepUps[id];
        state.stepUps[stepUp.id] = stepUp;
        await this.write(state);
        return json({ ok: true, stepUp: this.publicStepUp(stepUp) });
      }

      /** What the Worker needs to decide whether to ask AG9: the person's palm policy for this kind. */
      case '/stepup/plan': {
        const kind = body.kind;
        if (kind !== 'widen' && kind !== 'connect' && kind !== 'delete' && kind !== 'device' && kind !== 'policy') return json({ error: 'invalid_request' }, 400);
        return json({
          palmRequired: this.palmRequired(state, kind),
          identity: state.identity ?? null,
          activeDevices: activeDevices(state, nowMs).length,
        });
      }

      case '/stepup/get': {
        const id = typeof body.id === 'string' ? body.id : '';
        const stepUp = state.stepUps?.[id];
        if (!stepUp) return json({ error: 'not_found' }, 404);
        settleStepUp(stepUp, nowMs);
        return json({ stepUp, identity: state.identity ?? null });
      }

      /** The phone, after Face ID, signs this exact step-up. */
      case '/stepup/approve': {
        const id = typeof body.id === 'string' ? body.id : '';
        const stepUp = state.stepUps?.[id];
        if (!stepUp) return json({ error: 'not_found' }, 404);
        const deviceId = typeof body.deviceId === 'string' ? body.deviceId : '';
        const signature = typeof body.signature === 'string' ? body.signature : '';
        const outcome = await applyAppApproval(state, stepUp, deviceId, signature, nowMs);
        if (!outcome.ok) {
          this.note(state, { at: nowMs, clientName: 'You', family: stepUp.family, tool: 'approval', ok: false, detail: `${outcome.error}: ${stepUp.description}` });
          await this.write(state);
          return json({ error: outcome.error, detail: outcome.detail }, outcome.status);
        }
        this.note(state, {
          at: nowMs,
          clientName: 'You',
          family: stepUp.family,
          tool: 'approval',
          ok: true,
          detail: stepUp.status === 'approved' ? `signed: ${stepUp.description}` : `signed, waiting for the palm: ${stepUp.description}`,
        });
        await this.write(state);
        return json({ ok: true, stepUp: this.publicStepUp(stepUp) });
      }

      /** The Worker opened the KYA approval with the phone's proof: remember it, and the action token for the verdict. */
      case '/stepup/palm': {
        const id = typeof body.id === 'string' ? body.id : '';
        const stepUp = state.stepUps?.[id];
        if (!stepUp) return json({ error: 'not_found' }, 404);
        if (!stepUp.palmRequired || !stepUp.appApproval) return json({ error: 'invalid_request' }, 400);
        if (typeof body.sessionId !== 'string' || typeof body.verificationUrl !== 'string' || typeof body.actionToken !== 'string') return json({ error: 'invalid_request' }, 400);
        stepUp.sessionId = body.sessionId;
        stepUp.verificationUrl = body.verificationUrl;
        stepUp.actionToken = body.actionToken;
        await this.write(state);
        return json({ ok: true, stepUp: this.publicStepUp(stepUp) });
      }

      /** The Worker settled this step-up with KYA's verdict; or KYA said the approval died. */
      case '/stepup/resolve': {
        const id = typeof body.id === 'string' ? body.id : '';
        const stepUp = state.stepUps?.[id];
        if (!stepUp) return json({ error: 'not_found' }, 404);
        settleStepUp(stepUp, nowMs);
        const status = body.status;
        if (status !== 'approved' && status !== 'expired' && status !== 'failed') return json({ error: 'invalid_request' }, 400);
        if (stepUp.status === 'spent' || stepUp.status === 'failed' || stepUp.status === 'expired') return json({ ok: true, stepUp: this.publicStepUp(stepUp) });
        if (status === 'approved') {
          if (!stepUp.palmApproval) {
            stepUp.palmApproval = { sessionId: stepUp.sessionId ?? '', humanId: typeof body.humanId === 'string' ? body.humanId : '', at: nowMs };
          }
        } else {
          stepUp.status = status;
        }
        settleStepUp(stepUp, nowMs);
        this.note(state, {
          at: nowMs,
          clientName: 'You',
          family: stepUp.family,
          tool: 'palm',
          ok: status === 'approved',
          detail: status === 'approved' ? `palm approved: ${stepUp.description}` : `${status}: ${stepUp.description}`,
        });
        await this.write(state);
        return json({ ok: true, stepUp: this.publicStepUp(stepUp) });
      }

      /** The app confirmed or dismissed a suggestion. */
      case '/proposal': {
        const id = typeof body.id === 'string' ? body.id : '';
        const outcome = body.outcome === 'applied' ? 'applied' : body.outcome === 'dismissed' ? 'dismissed' : null;
        const proposal: Proposal | undefined = state.proposals[id];
        if (!proposal) return json({ error: 'not_found' }, 404);
        if (!outcome) return json({ error: 'invalid_outcome' }, 400);
        if (proposal.status !== 'pending') return json({ ok: true, proposal });
        // A deletion an assistant asked for goes through only on the
        // person's signed yes, while they keep that switch on.
        if (outcome === 'applied' && proposal.kind === 'delete' && (state.gates ?? DEFAULT_GATES).delete) {
          const spent = consumeStepUp(state, body.stepUpId, { kind: 'delete', family: proposal.connection.family, subject: id }, nowMs);
          if (!spent.ok) {
            await this.write(state);
            return json(spent, 428);
          }
        }
        const next: Proposal = {
          ...proposal,
          status: outcome,
          resolvedAt: nowMs,
          ...(typeof body.objectId === 'string' ? { objectId: body.objectId } : {}),
        };
        state.proposals[id] = next;
        this.note(state, {
          at: nowMs,
          clientName: proposal.connection.clientName,
          family: proposal.connection.family,
          tool: outcome === 'applied' ? 'confirmed' : 'dismissed',
          ok: true,
          detail: proposal.item?.title ?? proposal.contact?.name ?? proposal.target?.title,
        });
        await this.write(state);
        return json({ ok: true, proposal: next });
      }

      /** A new OAuth token family: one connected assistant. */
      case '/connection': {
        const c = (body.connection ?? {}) as Partial<Connection>;
        if (typeof c.family !== 'string' || typeof c.clientId !== 'string') return json({ error: 'invalid_request' }, 400);
        const vendor = c.vendor && typeof c.vendor === 'object' ? (c.vendor as Vendor) : undefined;
        const record: Connection = {
          family: c.family,
          clientId: c.clientId,
          clientName: typeof c.clientName === 'string' ? c.clientName : 'An assistant',
          ...(vendor ? { vendor } : {}),
          scope: Array.isArray(c.scope) ? c.scope.filter((s): s is string => typeof s === 'string') : [],
          createdAt: typeof c.createdAt === 'number' ? c.createdAt : nowMs,
          lastUsedAt: nowMs,
        };
        state.connections[record.family] = record;
        this.note(state, {
          at: nowMs,
          clientName: record.clientName,
          family: record.family,
          tool: 'connected',
          ok: true,
          ...(vendor ? { detail: vendor.known ? `via ${vendor.name}` : vendor.local ? 'from your own computer' : `via ${vendor.host} (unverified)` } : {}),
        });
        await this.write(state);
        return json({ ok: true, connection: record });
      }

      /** Is this family still connected? The answer the token layer trusts over KV. */
      case '/connection/live': {
        const family = typeof body.family === 'string' ? body.family : '';
        return json({ live: !!state.connections[family] });
      }

      /** Disconnected from Settings. The Worker revokes the tokens alongside this. */
      case '/connection/remove': {
        const family = typeof body.family === 'string' ? body.family : '';
        const existing = state.connections[family];
        if (!existing) return json({ error: 'not_found' }, 404);
        delete state.connections[family];
        delete state.buckets[family];
        // Its unconfirmed suggestions go with it — the person disconnected it.
        for (const [id, p] of Object.entries(state.proposals)) {
          if (p.connection.family === family && p.status === 'pending') delete state.proposals[id];
        }
        this.note(state, { at: nowMs, clientName: existing.clientName, family, tool: 'disconnected', ok: true });
        // Nothing left that could read the week, so the relay stops holding it.
        // The privacy policy says the shared fortnight is deleted when the last
        // assistant is disconnected, and this is the line that makes that true.
        // The activity ring stays: it is the person's own record of what was
        // done while the assistant was connected, and it holds no calendar.
        if (Object.keys(state.connections).length === 0) {
          state.snapshot = null;
          state.handles = {};
        }
        this.dropContactsIfUnwanted(state, nowMs);
        await this.dropNotesIfUnwanted(state, nowMs);
        await this.write(state);
        return json({ ok: true, families: Object.keys(state.connections) });
      }

      /** Pause every assistant at once. Per-connection pauses are untouched; resume-all does not resume those. */
      case '/connections/pause-all': {
        if (!state.allPaused) {
          state.allPaused = nowMs;
          this.note(state, { at: nowMs, clientName: 'You', tool: 'control', ok: true, detail: 'paused all assistants' });
          await this.write(state);
        }
        return json({ ok: true, allPaused: state.allPaused });
      }

      case '/connections/resume-all': {
        if (state.allPaused) {
          delete state.allPaused;
          this.note(state, { at: nowMs, clientName: 'You', tool: 'control', ok: true, detail: 'resumed all assistants' });
          await this.write(state);
        }
        return json({ ok: true });
      }

      /** Everything goes except the log, the phones and the palm. The Worker kills the tokens alongside. */
      case '/connections/disconnect-all': {
        if (body.confirm !== true) return json({ error: 'confirm_required', detail: 'Send { confirm: true }.' }, 400);
        const families = Object.keys(state.connections);
        for (const f of families) {
          delete state.connections[f];
          delete state.buckets[f];
        }
        for (const [id, p] of Object.entries(state.proposals)) if (p.status === 'pending') delete state.proposals[id];
        state.snapshot = null;
        state.handles = {};
        state.contacts = null;
        state.contactHandles = {};
        this.note(state, { at: nowMs, clientName: 'You', tool: 'control', ok: true, detail: `disconnected ${families.length} assistant${families.length === 1 ? '' : 's'}` });
        await this.write(state);
        return json({ ok: true, families });
      }

      /** The Worker copies the meter's answer here on every tier change. */
      case '/internal/tier': {
        const tier = body.tier === 'plus' ? 'plus' : 'free';
        const until = typeof body.tierUntil === 'number' ? body.tierUntil : null;
        state.plus = { tier, tierUntil: until, syncedAt: nowMs };
        await this.write(state);
        return json({ ok: true, state: plusState(state.plus, nowMs) });
      }

      /** Compose the week from the activity ring; push it; keep it for the card. */
      case '/internal/weekly': {
        const since = typeof body.since === 'number' ? body.since : nowMs - 7 * 24 * 60 * 60 * 1000;
        const summary = this.composeWeekly(state, since, nowMs);
        state.weekly = summary;
        const quiet = summary.calls === 0 && summary.newAssistants.length === 0 && summary.suggestions.made === 0;
        if (!quiet && body.push !== false) {
          const bits = [
            summary.suggestions.made ? `${summary.suggestions.made} suggestion${summary.suggestions.made === 1 ? '' : 's'}, ${summary.suggestions.confirmed} confirmed` : `${summary.calls} call${summary.calls === 1 ? '' : 's'}`,
            summary.refusals.count ? `${summary.refusals.count} refused` : '',
            summary.newAssistants.length ? `new: ${summary.newAssistants.join(', ')}` : '',
            summary.expiringSoon.length ? `${summary.expiringSoon.length} expiring soon` : '',
          ].filter(Boolean);
          await this.notifyPhones(state, PUSH_WORDS.weekly(bits.join(' · ')), nowMs);
        }
        await this.write(state);
        return json({ ok: true, weekly: summary, quiet });
      }

      /** Everything the person is entitled to carry away. Never a token, never a key. */
      case '/export': {
        const connections = Object.values(state.connections).map((c) => this.publicConnection(c));
        return json({
          v: 1,
          exportedAt: nowMs,
          plus: plusState(state.plus, nowMs),
          allPaused: state.allPaused ?? null,
          gates: state.gates ?? DEFAULT_GATES,
          connections,
          activity: [...state.activity],
          proposals: Object.values(state.proposals)
            .sort((a, b) => b.createdAt - a.createdAt)
            .slice(0, 100),
          shares: {
            week: state.snapshot ? { uploadedAt: state.snapshot.capturedAt, items: Object.keys(state.handles).length } : null,
            contacts: state.contacts ? { uploadedAt: state.contacts.uploadedAt, count: state.contacts.items.length } : null,
            notes: state.notesMeta ?? null,
          },
          devices: Object.values(state.devices ?? {}).map((d) => this.publicDevice(d)),
          weekly: state.weekly ?? null,
          directions: state.directions ?? null,
        });
      }

      /** An account delete from an account with a phone is that phone's signed decision. */
      case '/purge/authorize': {
        if (activeDevices(state, nowMs).length === 0) return json({ ok: true });
        const spent = consumeStepUp(state, body.stepUpId, { kind: 'policy', subject: 'account=delete' }, nowMs);
        await this.write(state);
        return spent.ok ? json({ ok: true }) : json(spent, 428);
      }

      /**
       * The relay cannot delete the Firebase user, so the same sign-in can come
       * straight back. The one thing kept is that a phone was once here, or the
       * next phone to arrive would be trusted on first use.
       */
      case '/purge': {
        const families = Object.keys(state.connections);
        const first = state.firstDeviceRegisteredAt;
        this.data = null;
        await this.state.storage.deleteAll();
        if (first !== undefined) {
          const tombstoneUntil = nowMs + PURGE_TOMBSTONE_MS;
          await this.write({ ...this.current(), firstDeviceRegisteredAt: first, tombstoneUntil });
          await this.state.storage.setAlarm?.(tombstoneUntil);
        }
        return json({ ok: true, families });
      }

      default:
        return json({ error: 'not_found' }, 404);
    }
  }
}
