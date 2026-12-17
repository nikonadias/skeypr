import { RELAY_URL } from './cloudCapture';
import { normalizeProposals, type Proposal } from './proposalSchema';
import { requireConsent } from './privacy';
import type { CalendarSnapshot } from './snapshot';

/**
 * The app's half of the connector: it uploads the week a connected assistant
 * may read, fetches the suggestions those assistants have made, and reports
 * back what the person decided.
 *
 * Every call carries the Firebase ID token. The upload is gated on the same
 * `skeyprCloud` consent as cloud capture — sharing a week with an assistant
 * is the same promise, so it is the same switch.
 */

export const CONNECT_TIMEOUT_MS = 10_000;

export class ConnectUnavailableError extends Error {}

/** Who the assistant really is: the host its OAuth code was delivered to. */
export interface ConnectionVendor {
  host: string;
  name: string;
  known: boolean;
  local: boolean;
}

/** What the assistant proved about itself through AG9, as the relay recorded it. */
export interface AgentIdentity {
  deviceId: string;
  signatureValid: boolean;
  registered: boolean;
  verified: boolean;
  humanId?: string;
  checkedAt: number;
}

export type Allowed = 'read' | 'suggest';
export type Resource = 'calendar' | 'contacts' | 'notes';
export type Level = 'off' | 'read' | 'suggest';

export interface ConnectionSummary {
  family: string;
  clientId: string;
  clientName: string;
  vendor?: ConnectionVendor;
  scope: string[];
  createdAt: number;
  lastUsedAt: number;
  paused?: boolean;
  pausedAt?: number;
  allowed?: Allowed | Partial<Record<Resource, Level>>;
  /** The relay's answer per resource: the granted ceiling and the level in force. */
  levels?: Record<Resource, { ceiling: Level; level: Level }>;
  identity?: AgentIdentity;
  expiresAt?: number;
  dailyBudget?: number;
  quietHours?: QuietHours;
  verifiedOnly?: boolean;
}

export interface ConnectActivity {
  at: number;
  clientName: string;
  family?: string;
  tool: string;
  ok: boolean;
  detail?: string;
}

/** The person's own palm binding, as the relay shows it. */
export interface OwnerIdentitySummary {
  deviceId: string;
  status: 'pending' | 'verified' | 'expired' | 'failed';
  createdAt: number;
  verifiedAt: number | null;
  palmFor: { widen: boolean; connect: boolean; delete: boolean };
  /** Set while a removal asked for without VeryAI is counting down. */
  removalAt: number | null;
}

export type StepUpKind = 'widen' | 'connect' | 'delete' | 'device' | 'policy';

/** One approval the person is giving: Face ID on this phone, plus the palm when they turned it on. */
export interface StepUpSummary {
  id: string;
  kind: StepUpKind;
  family: string | null;
  subject: string | null;
  description: string;
  actionHash: string;
  palmRequired: boolean;
  appApproved: boolean;
  palmApproved: boolean;
  /** The Very app link, once the phone has signed and the relay opened the KYA approval. */
  verificationUrl: string | null;
  /** When the palm is wanted: what this phone signs after Face ID, and the audience its action token names. */
  palm: { message: string; timestamp: number | null; audience: string | null } | null;
  status: 'pending' | 'approved' | 'expired' | 'failed' | 'spent';
  createdAt: number;
  approvedAt: number | null;
}

/** One of the person's phones, as the relay lists it (never the key). */
export interface DeviceSummary {
  deviceId: string;
  name: string;
  status: 'active' | 'pending';
  registeredAt: number;
  activeAt: number;
  approvedBy?: string;
  lastSeenAt: number;
  hasPush: boolean;
}

export interface Gates {
  connect: boolean;
  delete: boolean;
}

export interface ConnectState {
  proposals: Proposal[];
  connections: ConnectionSummary[];
  activity: ConnectActivity[];
  sharedAt: number | null;
  sharedItems: number;
  identity: OwnerIdentitySummary | null;
  devices: DeviceSummary[];
  gates: Gates;
  requests: ConnectRequestSummary[];
  /** What the relay holds right now, for the Connect tab's "Sharing…" lines. */
  shares: {
    week: { uploadedAt: number; items: number } | null;
    contacts: { uploadedAt: number; count: number } | null;
    notes: { uploadedAt: number; count: number } | null;
  };
  /** True while at least one assistant may see contacts — the only time an upload is accepted. */
  contactsWanted: boolean;
  /** True while at least one assistant may read call notes — the only time they are built or sent. */
  notesWanted: boolean;
  /** Pause all: when pressed, or null. */
  allPaused: number | null;
  /** The account's standing with Skeypr Plus, as the relay sees it. */
  plus: { state: 'active' | 'grace' | 'lapsed' | 'none'; until: number | null };
  weekly: WeeklySummary | null;
  /** What the person told every connected assistant, through Skeypr. Read by them, written only here. */
  directions: { text: string; updatedAt: number } | null;
}

export interface WeeklySummary {
  composedAt: number;
  since: number;
  connections: number;
  newAssistants: string[];
  calls: number;
  reads: { calendar: number; contacts: number; notes: number };
  suggestions: { made: number; confirmed: number; dismissed: number; pending: number };
  refusals: { count: number; byCode: Record<string, number> };
  expiringSoon: { name: string; expiresAt: number }[];
  truncated: boolean;
}

export const DAILY_BUDGETS = [100, 500, 1000] as const;
export type DailyBudget = (typeof DAILY_BUDGETS)[number];
export interface QuietHours {
  from: string;
  to: string;
  tz: string;
}

/** What `canSuggest` an assistant currently can: the grant, narrowed by the person. */
export function effectiveAllowed(c: Pick<ConnectionSummary, 'scope' | 'allowed'>): Allowed {
  const granted: Allowed = c.scope.includes('calendar:propose') ? 'suggest' : 'read';
  return c.allowed === 'read' ? 'read' : granted;
}

async function request(
  path: string,
  token: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONNECT_TIMEOUT_MS);
  try {
    return await fetchImpl(`${RELAY_URL}${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
      signal: controller.signal,
    });
  } catch (error) {
    throw new ConnectUnavailableError(error instanceof Error ? error.message : 'network error');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Share the next two weeks. Refuses without consent, so turning Skeypr AI off
 * stops the sharing at the send, not merely in the UI.
 */
export async function uploadSnapshot(
  snapshot: CalendarSnapshot,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ items: number }> {
  await requireConsent('skeyprCloud');
  const response = await request('/me/snapshot', token, { method: 'PUT', body: JSON.stringify(snapshot) }, fetchImpl);
  if (!response.ok) throw new ConnectUnavailableError(`relay PUT /me/snapshot returned ${response.status}`);
  const body = (await response.json()) as { items?: number };
  return { items: Number(body.items) || 0 };
}

export async function fetchConnectState(
  token: string,
  fetchImpl: typeof fetch = fetch,
  now: Date = new Date(),
): Promise<ConnectState> {
  const response = await request('/me/connect', token, {}, fetchImpl);
  if (!response.ok) throw new ConnectUnavailableError(`relay GET /me/connect returned ${response.status}`);
  const body = (await response.json()) as Record<string, unknown>;
  const connections = Array.isArray(body.connections) ? (body.connections as ConnectionSummary[]) : [];
  const activity = Array.isArray(body.activity) ? (body.activity as ConnectActivity[]) : [];
  const snapshot = body.snapshot as { capturedAt?: number; items?: number } | null;
  return {
    proposals: normalizeProposals(body.proposals, now),
    connections: connections.filter((c) => typeof c?.family === 'string'),
    activity: activity.filter((a) => typeof a?.tool === 'string'),
    sharedAt: snapshot && Number.isFinite(Number(snapshot.capturedAt)) ? Number(snapshot.capturedAt) : null,
    sharedItems: snapshot ? Number(snapshot.items) || 0 : 0,
    identity: readIdentity(body.identity),
    devices: Array.isArray(body.devices) ? (body.devices as DeviceSummary[]).filter((d) => typeof d?.deviceId === 'string') : [],
    gates: readGates(body.gates),
    requests: Array.isArray(body.requests) ? (body.requests as ConnectRequestSummary[]).filter((r) => typeof r?.id === 'string' && r.status === 'pending') : [],
    shares: readShares(body.shares),
    contactsWanted: body.contactsWanted === true,
    notesWanted: body.notesWanted === true,
    allPaused: typeof body.allPaused === 'number' ? body.allPaused : null,
    plus: readPlus(body.plus),
    weekly: readWeekly(body.weekly),
    directions: readDirections(body.directions),
  };
}

function readDirections(raw: unknown): ConnectState['directions'] {
  const d = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!d || typeof d.text !== 'string' || !d.text) return null;
  return { text: d.text, updatedAt: typeof d.updatedAt === 'number' ? d.updatedAt : 0 };
}

/**
 * The person's standing directions to their assistants. An empty text clears
 * them. Only the account can write these; that is what makes the Skeypr agent
 * the one voice an assistant hears, and never the other way round.
 */
export async function updateDirections(text: string, token: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  await requireConsent('skeyprCloud');
  const response = await request('/me/directions', token, { method: 'PUT', body: JSON.stringify({ text }) }, fetchImpl);
  return response.ok;
}

function readPlus(raw: unknown): ConnectState['plus'] {
  const p = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const state = p.state === 'active' || p.state === 'grace' || p.state === 'lapsed' ? p.state : 'none';
  return { state, until: typeof p.until === 'number' ? p.until : null };
}

function readWeekly(raw: unknown): WeeklySummary | null {
  const w = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!w || typeof w.composedAt !== 'number') return null;
  const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const s = (w.suggestions ?? {}) as Record<string, unknown>;
  const r = (w.reads ?? {}) as Record<string, unknown>;
  const f = (w.refusals ?? {}) as Record<string, unknown>;
  return {
    composedAt: w.composedAt,
    since: n(w.since),
    connections: n(w.connections),
    newAssistants: Array.isArray(w.newAssistants) ? w.newAssistants.filter((x): x is string => typeof x === 'string') : [],
    calls: n(w.calls),
    reads: { calendar: n(r.calendar), contacts: n(r.contacts), notes: n(r.notes) },
    suggestions: { made: n(s.made), confirmed: n(s.confirmed), dismissed: n(s.dismissed), pending: n(s.pending) },
    refusals: { count: n(f.count), byCode: (f.byCode && typeof f.byCode === 'object' ? (f.byCode as Record<string, number>) : {}) },
    expiringSoon: Array.isArray(w.expiringSoon) ? (w.expiringSoon as { name: string; expiresAt: number }[]).filter((e) => typeof e?.name === 'string') : [],
    truncated: w.truncated === true,
  };
}

/** The whole set at once. */
export async function pauseAll(on: boolean, token: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const response = await request(on ? '/me/connections/pause-all' : '/me/connections/resume-all', token, { method: 'POST', body: '{}' }, fetchImpl);
  return response.ok;
}

export async function disconnectAll(token: string, fetchImpl: typeof fetch = fetch): Promise<number> {
  const response = await request('/me/connections/disconnect-all', token, { method: 'POST', body: JSON.stringify({ confirm: true }) }, fetchImpl);
  if (!response.ok) throw new ConnectUnavailableError(`relay POST disconnect-all returned ${response.status}`);
  const body = (await response.json()) as { disconnected?: number };
  return Number(body.disconnected) || 0;
}

/** The whole record, as the relay writes it for a file. */
export async function fetchExport(token: string, fetchImpl: typeof fetch = fetch): Promise<{ text: string; filename: string }> {
  const response = await request('/me/connections/export', token, {}, fetchImpl);
  if (!response.ok) throw new ConnectUnavailableError(`relay GET export returned ${response.status}`);
  const disposition = response.headers.get('content-disposition') ?? '';
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'skeypr-assistants.json';
  return { text: await response.text(), filename };
}

function readShares(raw: unknown): ConnectState['shares'] {
  const s = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const week = s.week && typeof s.week === 'object' ? (s.week as Record<string, unknown>) : null;
  const contacts = s.contacts && typeof s.contacts === 'object' ? (s.contacts as Record<string, unknown>) : null;
  const notes = s.notes && typeof s.notes === 'object' ? (s.notes as Record<string, unknown>) : null;
  return {
    week: week ? { uploadedAt: Number(week.uploadedAt) || 0, items: Number(week.items) || 0 } : null,
    contacts: contacts ? { uploadedAt: Number(contacts.uploadedAt) || 0, count: Number(contacts.count) || 0 } : null,
    notes: notes ? { uploadedAt: Number(notes.uploadedAt) || 0, count: Number(notes.count) || 0 } : null,
  };
}

/** The level in force for a resource, from the relay's answer or, failing that, the grant. */
export function levelOf(c: Pick<ConnectionSummary, 'scope' | 'allowed' | 'levels'>, resource: Resource): { ceiling: Level; level: Level } {
  if (c.levels?.[resource]) return c.levels[resource];
  const ceiling: Level = c.scope.includes(`${resource}:propose`) ? 'suggest' : c.scope.includes(`${resource}:read`) ? 'read' : 'off';
  const set = typeof c.allowed === 'string' ? (resource === 'calendar' ? c.allowed : undefined) : c.allowed?.[resource];
  const order = { off: 0, read: 1, suggest: 2 };
  const level = set && order[set] < order[ceiling] ? set : ceiling;
  return { ceiling, level };
}

/**
 * Share the people. Same consent as the week; the relay refuses it while no
 * assistant may see contacts, which the caller checks first anyway.
 */
export async function uploadContacts(share: { uploadedAt: number; items: unknown[] }, token: string, fetchImpl: typeof fetch = fetch): Promise<{ count: number } | 'not_wanted'> {
  await requireConsent('skeyprCloud');
  const response = await request('/me/contacts', token, { method: 'PUT', body: JSON.stringify({ contacts: share }) }, fetchImpl);
  if (response.status === 409) return 'not_wanted';
  if (!response.ok) throw new ConnectUnavailableError(`relay PUT /me/contacts returned ${response.status}`);
  const body = (await response.json()) as { count?: number };
  return { count: Number(body.count) || 0 };
}

/**
 * Share the call notes and the touch log. Same consent as everything else
 * sent to the relay; refused there while no assistant may read notes.
 */
export async function uploadNotes(share: { uploadedAt: number; items: unknown[]; touches: unknown }, token: string, fetchImpl: typeof fetch = fetch): Promise<{ count: number } | 'not_wanted'> {
  await requireConsent('skeyprCloud');
  const response = await request('/me/notes', token, { method: 'PUT', body: JSON.stringify({ notes: share }) }, fetchImpl);
  if (response.status === 409) return 'not_wanted';
  if (!response.ok) throw new ConnectUnavailableError(`relay PUT /me/notes returned ${response.status}`);
  const body = (await response.json()) as { count?: number };
  return { count: Number(body.count) || 0 };
}

/** Stop sharing call notes: every assistant's notes level goes to off and the relay drops its copy. */
export async function stopSharingNotes(token: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const response = await request('/me/notes', token, { method: 'DELETE' }, fetchImpl);
  if (!response.ok) throw new ConnectUnavailableError(`relay DELETE /me/notes returned ${response.status}`);
}

/** Stop sharing contacts: every assistant's contacts level goes to off and the relay drops its copy. */
export async function stopSharingContacts(token: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const response = await request('/me/contacts', token, { method: 'DELETE' }, fetchImpl);
  if (!response.ok) throw new ConnectUnavailableError(`relay DELETE /me/contacts returned ${response.status}`);
}

function readGates(raw: unknown): Gates {
  const g = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return { connect: g.connect !== false, delete: g.delete !== false };
}

function readIdentity(raw: unknown): OwnerIdentitySummary | null {
  const id = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!id || typeof id.deviceId !== 'string') return null;
  const status = id.status;
  if (status !== 'pending' && status !== 'verified' && status !== 'expired' && status !== 'failed') return null;
  const p = id.palmFor && typeof id.palmFor === 'object' ? (id.palmFor as Record<string, unknown>) : {};
  return {
    deviceId: id.deviceId,
    status,
    createdAt: Number(id.createdAt) || 0,
    verifiedAt: Number.isFinite(Number(id.verifiedAt)) && id.verifiedAt !== null ? Number(id.verifiedAt) : null,
    palmFor: { widen: p.widen !== false, connect: p.connect !== false, delete: p.delete !== false },
    removalAt: Number.isFinite(Number(id.removalAt)) && id.removalAt !== null && id.removalAt !== undefined ? Number(id.removalAt) : null,
  };
}

/** 428 from the relay: this needs the person's signed approval first. */
export interface ApprovalRequired {
  ok: false;
  reason: 'approval_required';
  kind: StepUpKind;
  family?: string;
  subject?: string;
}

export type UpdateOutcome =
  | { ok: true; connection: ConnectionSummary }
  | ApprovalRequired
  | { ok: false; reason: 'beyond_grant' | 'not_found' };

function approvalRequired(body: Record<string, unknown>, fallbackKind: StepUpKind): ApprovalRequired {
  return {
    ok: false,
    reason: 'approval_required',
    kind: (body.kind as StepUpKind) ?? fallbackKind,
    ...(typeof body.family === 'string' ? { family: body.family } : {}),
    ...(typeof body.subject === 'string' ? { subject: body.subject } : {}),
  };
}

/**
 * Pause/resume, narrow/widen one assistant. Widening always comes back
 * `approval_required` until a signed step-up of kind widen is named.
 */
export async function updateConnection(
  family: string,
  patch: {
    paused?: boolean;
    allowed?: Allowed | Partial<Record<Resource, Level>>;
    stepUpId?: string;
    renew?: true;
    dailyBudget?: DailyBudget;
    quietHours?: QuietHours | null;
    verifiedOnly?: boolean;
  },
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<UpdateOutcome> {
  const response = await request(`/me/connections/${encodeURIComponent(family)}`, token, { method: 'PATCH', body: JSON.stringify(patch) }, fetchImpl);
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (response.ok && body.connection) return { ok: true, connection: body.connection as ConnectionSummary };
  if (response.status === 428) return approvalRequired(body, 'widen');
  if (response.status === 409) return { ok: false, reason: 'beyond_grant' };
  if (response.status === 404) return { ok: false, reason: 'not_found' };
  throw new ConnectUnavailableError(`relay PATCH /me/connections returned ${response.status}`);
}

/** This phone tells the relay its key. The first phone is trusted now; later ones wait a day. */
export async function registerDevice(
  device: { deviceId: string; publicKey: string; name: string },
  proof: { deviceId: string; ts: number; signature: string },
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<DeviceSummary> {
  const response = await request('/me/devices', token, { method: 'POST', body: JSON.stringify({ ...device, proof }) }, fetchImpl);
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok || !body.device) throw new ConnectUnavailableError(`relay POST /me/devices returned ${response.status}${body.error ? ` (${String(body.error)})` : ''}`);
  return body.device as DeviceSummary;
}

/** This phone's push token, with a device proof. */
export async function registerPush(pushToken: string, proof: { deviceId: string; ts: number; signature: string }, token: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const response = await request('/me/push', token, { method: 'POST', body: JSON.stringify({ token: pushToken, proof }) }, fetchImpl);
  return response.ok;
}

export async function removePush(proof: { deviceId: string; ts: number; signature: string }, token: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const response = await request('/me/push', token, { method: 'DELETE', body: JSON.stringify({ proof }) }, fetchImpl);
  return response.ok;
}

export async function approveDevice(deviceId: string, stepUpId: string, token: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const response = await request(`/me/devices/${encodeURIComponent(deviceId)}/approve`, token, { method: 'POST', body: JSON.stringify({ stepUpId }) }, fetchImpl);
  return response.ok;
}

export async function denyDevice(deviceId: string, proof: { deviceId: string; ts: number; signature: string }, token: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const response = await request(`/me/devices/${encodeURIComponent(deviceId)}/deny`, token, { method: 'POST', body: JSON.stringify({ proof }) }, fetchImpl);
  return response.ok;
}

export async function removeDevice(deviceId: string, stepUpId: string, token: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const response = await request(`/me/devices/${encodeURIComponent(deviceId)}`, token, { method: 'DELETE', body: JSON.stringify({ stepUpId }) }, fetchImpl);
  return response.ok;
}

/** Approve new assistants / approve deletions. Off needs a signed policy step-up (428 otherwise). */
export async function setGates(
  patch: { connect?: boolean; delete?: boolean; stepUpId?: string },
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; gates: Gates } | ApprovalRequired> {
  const response = await request('/me/gates', token, { method: 'POST', body: JSON.stringify(patch) }, fetchImpl);
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (response.ok) return { ok: true, gates: readGates(body.gates) };
  if (response.status === 428) return approvalRequired(body, 'policy');
  throw new ConnectUnavailableError(`relay POST /me/gates returned ${response.status}`);
}

/** One assistant's own log, newest first. */
export async function fetchConnectionActivity(family: string, token: string, fetchImpl: typeof fetch = fetch): Promise<ConnectActivity[]> {
  const response = await request(`/me/connections/${encodeURIComponent(family)}/activity`, token, {}, fetchImpl);
  if (!response.ok) throw new ConnectUnavailableError(`relay GET activity returned ${response.status}`);
  const body = (await response.json()) as { activity?: unknown };
  return Array.isArray(body.activity) ? (body.activity as ConnectActivity[]).filter((a) => typeof a?.tool === 'string') : [];
}

/**
 * Bind this phone's key to the person's palm. The relay returns the link that
 * opens the Very app (and a page another phone can scan when this one has no
 * Very app); the binding becomes `verified` once the approval is done there.
 */
export async function startPalmBinding(
  challenge: { deviceId: string; publicKey: string; message: string; signature: string; timestamp: number },
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ registrationUrl: string | null; qrUrl: string | null; alreadyRegistered: boolean }> {
  const response = await request('/me/identity', token, { method: 'POST', body: JSON.stringify(challenge) }, fetchImpl);
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (response.status === 409) return { registrationUrl: null, qrUrl: null, alreadyRegistered: true };
  if (!response.ok) throw new ConnectUnavailableError(`relay POST /me/identity returned ${response.status}`);
  return {
    registrationUrl: typeof body.registrationUrl === 'string' ? body.registrationUrl : null,
    qrUrl: typeof body.qrUrl === 'string' ? body.qrUrl : null,
    alreadyRegistered: body.alreadyRegistered === true,
  };
}

/** Where the binding stands now (the relay asks AG9 while it is pending). */
export async function fetchPalmBinding(token: string, fetchImpl: typeof fetch = fetch): Promise<OwnerIdentitySummary | null> {
  const response = await request('/me/identity', token, {}, fetchImpl);
  if (!response.ok) throw new ConnectUnavailableError(`relay GET /me/identity returned ${response.status}`);
  const body = (await response.json()) as { identity?: unknown };
  return readIdentity(body.identity);
}

/**
 * Remove the palm. While verified this needs a signed (and scanned) step-up;
 * `schedule` is the escape when AG9 cannot be reached: a week's notice.
 */
export async function removePalmBinding(
  token: string,
  opts: { stepUpId?: string; schedule?: boolean } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; scheduled: boolean } | ApprovalRequired> {
  const response = await request('/me/identity', token, { method: 'DELETE', body: JSON.stringify(opts) }, fetchImpl);
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (response.ok) return { ok: true, scheduled: response.status === 202 };
  if (response.status === 428) return approvalRequired(body, 'policy');
  throw new ConnectUnavailableError(`relay DELETE /me/identity returned ${response.status}`);
}

export async function cancelPalmRemoval(proof: { deviceId: string; ts: number; signature: string }, token: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const response = await request('/me/identity/cancel-removal', token, { method: 'POST', body: JSON.stringify({ proof }) }, fetchImpl);
  return response.ok;
}

/** Which actions ask for the palm on top. Turning one OFF needs a signed policy step-up (428 otherwise). */
export async function setPalmPolicy(
  palmFor: Partial<OwnerIdentitySummary['palmFor']>,
  token: string,
  stepUpId?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; identity: OwnerIdentitySummary | null } | ApprovalRequired> {
  const response = await request('/me/identity/policy', token, { method: 'POST', body: JSON.stringify({ palmFor, ...(stepUpId ? { stepUpId } : {}) }) }, fetchImpl);
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (response.ok) return { ok: true, identity: readIdentity(body.identity) };
  if (response.status === 428) return approvalRequired(body, 'policy');
  throw new ConnectUnavailableError(`relay POST /me/identity/policy returned ${response.status}`);
}

export class NoDeviceError extends Error {}

/**
 * Open one approval for one exact action. The relay says whether the palm
 * is wanted too (and gives the VeryAI URL) and the hash this phone signs.
 */
export async function startStepUp(
  kind: StepUpKind,
  target: { family?: string; subject?: string },
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<StepUpSummary> {
  const response = await request('/me/stepup', token, { method: 'POST', body: JSON.stringify({ kind, ...target }) }, fetchImpl);
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (response.status === 409 && body.error === 'no_device') throw new NoDeviceError(String(body.detail ?? 'This phone is not registered yet.'));
  if (!response.ok || typeof body.id !== 'string' || typeof body.actionHash !== 'string') {
    throw new ConnectUnavailableError(`relay POST /me/stepup returned ${response.status}${body.error ? ` (${String(body.error)})` : ''}`);
  }
  return readStepUp(body);
}

function readStepUp(body: Record<string, unknown>): StepUpSummary {
  const s = body.status;
  return {
    id: String(body.id),
    kind: body.kind as StepUpKind,
    family: typeof body.family === 'string' ? body.family : null,
    subject: typeof body.subject === 'string' ? body.subject : null,
    description: String(body.description ?? ''),
    actionHash: String(body.actionHash ?? ''),
    palmRequired: body.palmRequired === true,
    appApproved: body.appApproved === true,
    palmApproved: body.palmApproved === true,
    verificationUrl: typeof body.verificationUrl === 'string' ? body.verificationUrl : null,
    palm: readPalm(body.palm),
    status: s === 'approved' || s === 'expired' || s === 'failed' || s === 'spent' ? s : 'pending',
    createdAt: Number(body.createdAt) || 0,
    approvedAt: Number.isFinite(Number(body.approvedAt)) && body.approvedAt !== null ? Number(body.approvedAt) : null,
  };
}

function readPalm(raw: unknown): StepUpSummary['palm'] {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.message !== 'string' || !p.message) return null;
  return { message: p.message, timestamp: typeof p.timestamp === 'number' ? p.timestamp : null, audience: typeof p.audience === 'string' ? p.audience : null };
}

/**
 * This phone, after Face ID, hands the relay its signature for the step-up,
 * and, when the palm is wanted, its signature over the KYA approval message
 * plus the action token KYA will judge. The relay opens the approval and
 * answers with the Very app link.
 */
export async function approveStepUp(
  id: string,
  signed: { deviceId: string; signature: string; palm?: { signature: string; actionToken: string } },
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<StepUpSummary> {
  const response = await request(`/me/stepup/${encodeURIComponent(id)}/approve`, token, { method: 'POST', body: JSON.stringify(signed) }, fetchImpl);
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok || !body.stepUp) throw new ConnectUnavailableError(`relay POST /me/stepup/approve returned ${response.status}${body.error ? ` (${String(body.error)})` : ''}`);
  return readStepUp(body.stepUp as Record<string, unknown>);
}

export async function pollStepUp(id: string, token: string, fetchImpl: typeof fetch = fetch): Promise<StepUpSummary> {
  const response = await request(`/me/stepup/${encodeURIComponent(id)}`, token, {}, fetchImpl);
  if (!response.ok) throw new ConnectUnavailableError(`relay GET /me/stepup returned ${response.status}`);
  const body = (await response.json()) as { stepUp?: Record<string, unknown> };
  return readStepUp(body.stepUp ?? {});
}

/**
 * Tell the relay what the person decided, so the assistant can be told too.
 * A deletion an assistant asked for comes back `approval_required` until a
 * signed step-up of kind delete naming it is passed along.
 */
export async function resolveProposal(
  id: string,
  outcome: 'applied' | 'dismissed',
  token: string,
  objectId?: string,
  fetchImpl: typeof fetch = fetch,
  stepUpId?: string,
): Promise<{ ok: true } | ApprovalRequired> {
  const response = await request(
    `/me/proposals/${encodeURIComponent(id)}`,
    token,
    { method: 'POST', body: JSON.stringify({ outcome, ...(objectId ? { objectId } : {}), ...(stepUpId ? { stepUpId } : {}) }) },
    fetchImpl,
  );
  if (response.status === 428) return approvalRequired((await response.json().catch(() => ({}))) as Record<string, unknown>, 'delete');
  // A suggestion that is already gone is not an error: the person's decision
  // stands either way, and the card is leaving the screen regardless.
  if (!response.ok && response.status !== 404) {
    throw new ConnectUnavailableError(`relay POST /me/proposals returned ${response.status}`);
  }
  return { ok: true };
}

/** An assistant waiting on the consent page for the person's yes. */
export interface ConnectRequestSummary {
  id: string;
  clientName: string;
  vendor: ConnectionVendor;
  scope: string[];
  createdAt: number;
  expiresAt: number;
  status: 'pending';
}

export async function approveConnectRequest(id: string, stepUpId: string, token: string, fetchImpl: typeof fetch = fetch): Promise<{ ok: true } | ApprovalRequired | { ok: false; reason: 'gone' }> {
  const response = await request(`/me/connect-requests/${encodeURIComponent(id)}/approve`, token, { method: 'POST', body: JSON.stringify({ stepUpId }) }, fetchImpl);
  if (response.ok) return { ok: true };
  if (response.status === 428) return approvalRequired((await response.json().catch(() => ({}))) as Record<string, unknown>, 'connect');
  if (response.status === 404 || response.status === 409 || response.status === 410) return { ok: false, reason: 'gone' };
  throw new ConnectUnavailableError(`relay POST /me/connect-requests/approve returned ${response.status}`);
}

export async function denyConnectRequest(id: string, proof: { deviceId: string; ts: number; signature: string }, token: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const response = await request(`/me/connect-requests/${encodeURIComponent(id)}/deny`, token, { method: 'POST', body: JSON.stringify({ proof }) }, fetchImpl);
  return response.ok || response.status === 404 || response.status === 409;
}

export async function disconnectAssistant(family: string, token: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const response = await request(`/me/connections/${encodeURIComponent(family)}`, token, { method: 'DELETE' }, fetchImpl);
  if (!response.ok && response.status !== 404) {
    throw new ConnectUnavailableError(`relay DELETE /me/connections returned ${response.status}`);
  }
}

/**
 * The address a person pastes into an assistant that takes a custom MCP server.
 *
 * Deliberately NOT derived from RELAY_URL. This one is public: it goes on the
 * website, into directory listings, and into other people's assistants, and a
 * listing pins it for good — so it is a Skeypr hostname, not the workers.dev
 * one the app happens to call its own API on. Both reach the same Worker, and
 * each serves OAuth metadata for whichever origin the request arrived on.
 */
export const MCP_SERVER_URL = process.env.EXPO_PUBLIC_MCP_SERVER_URL ?? 'https://mcp.skeypr.com/mcp';
