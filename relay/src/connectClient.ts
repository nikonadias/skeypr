/**
 * The Worker's side of ConnectDO: typed calls over the DO's fetch interface,
 * behind the same `MeterNamespace`-shaped seam MeterDO uses so tests can
 * substitute an in-memory namespace running the real object.
 */
import type { MeterNamespace } from './meterClient';
import type { AgentChallenge } from './connect/ag9';
import type { ActivityEntry, AgentIdentity, Allowed, Connection, ConnectRequest, Directions, Gates, Level, OwnerDevice, OwnerIdentity, Proposal, Resource, Snapshot, StepUp, StepUpKind } from './connect/types';

export type ConnectNamespace = MeterNamespace;

export function connectNameFor(uid: string): string {
  return `c:${uid}`;
}

async function call<T>(ns: ConnectNamespace, uid: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const stub = ns.get(ns.idFromName(connectNameFor(uid)));
  const response = await stub.fetch(
    new Request(`https://connect.internal${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
  return { status: response.status, body: (await response.json()) as T };
}

export type PublicDevice = Omit<OwnerDevice, 'publicKey' | 'pushToken'> & { hasPush: boolean };
export type PublicStepUp = Omit<StepUp, 'sessionId' | 'actionToken'> & { appApproved: boolean; palmApproved: boolean; palm?: { message: string; timestamp?: number } };

export interface ConnectStateReply {
  proposals: Proposal[];
  connections: (Omit<Connection, 'identityNonce'> & { levels: Record<Resource, { ceiling: Level; level: Level }> })[];
  shares: {
    week: { uploadedAt: number; items: number } | null;
    contacts: { uploadedAt: number; count: number } | null;
    notes: { uploadedAt: number; count: number } | null;
  };
  contactsWanted: boolean;
  notesWanted: boolean;
  activity: ActivityEntry[];
  snapshot: { capturedAt: number; today: string; items: number } | null;
  identity: (Pick<OwnerIdentity, 'deviceId' | 'status' | 'createdAt' | 'palmFor'> & { verifiedAt: number | null; removalAt: number | null }) | null;
  stepUps: PublicStepUp[];
  devices: PublicDevice[];
  gates: Gates;
  requests: Pick<ConnectRequest, 'id' | 'clientName' | 'vendor' | 'scope' | 'createdAt' | 'expiresAt' | 'status'>[];
  directions: Directions | null;
}

type Refused = { error: string; detail?: string; kind?: StepUpKind; family?: string; subject?: string };

export type ToolReply =
  | { ok: true; text: string; proposalId: string | null; identityCheck?: AgentChallenge }
  | { ok: false; error: string }
  | { error: string; detail?: string; retryAfterSec?: number };

export const connect = {
  putSnapshot: (ns: ConnectNamespace, uid: string, snapshot: Snapshot | unknown) =>
    call<{ ok?: true; items?: number; error?: string; detail?: string }>(ns, uid, '/snapshot', { snapshot }),
  state: (ns: ConnectNamespace, uid: string, family?: string) =>
    call<ConnectStateReply>(ns, uid, family ? `/state?family=${encodeURIComponent(family)}` : '/state'),
  tool: (ns: ConnectNamespace, uid: string, tool: string, args: unknown, agent: { family: string; clientName: string }) =>
    call<ToolReply>(ns, uid, '/tool', { tool, args, agent }),
  resolveProposal: (ns: ConnectNamespace, uid: string, id: string, outcome: 'applied' | 'dismissed', objectId?: string, stepUpId?: string) =>
    call<{ ok?: true; proposal?: Proposal } & Partial<Refused>>(ns, uid, '/proposal', { id, outcome, ...(objectId ? { objectId } : {}), ...(stepUpId ? { stepUpId } : {}) }),
  askConnectRequest: (ns: ConnectNamespace, uid: string, request: Omit<ConnectRequest, 'createdAt' | 'expiresAt' | 'status'>) =>
    call<{ gate?: false; blocked?: string; pending?: string; expiresAt?: number; error?: string }>(ns, uid, '/connect-request', { request }),
  pollConnectRequest: (ns: ConnectNamespace, uid: string, id: string) =>
    call<{ status: string; request?: { clientId: string; redirectUri: string; challenge: string; scope: string[]; state: string | null }; redirectUri?: string; state?: string | null; expiresAt?: number }>(
      ns,
      uid,
      '/connect-request/poll',
      { id },
    ),
  failConnectRequest: (ns: ConnectNamespace, uid: string, id: string) => call<{ ok: true }>(ns, uid, '/connect-request/failed', { id }),
  approveConnectRequest: (ns: ConnectNamespace, uid: string, id: string, stepUpId?: string) =>
    call<{ ok?: true; request?: Record<string, unknown> } & Partial<Refused>>(ns, uid, '/connect-request/approve', { id, ...(stepUpId ? { stepUpId } : {}) }),
  denyConnectRequest: (ns: ConnectNamespace, uid: string, id: string, proof: unknown) =>
    call<{ ok?: true; request?: Record<string, unknown>; error?: string; detail?: string }>(ns, uid, '/connect-request/deny', { uid, id, proof }),
  addConnection: (ns: ConnectNamespace, uid: string, connection: Omit<Connection, 'lastUsedAt'>) =>
    call<{ ok: true; connection: Connection }>(ns, uid, '/connection', { connection }),
  removeConnection: (ns: ConnectNamespace, uid: string, family: string) =>
    call<{ ok?: true; error?: string }>(ns, uid, '/connection/remove', { family }),
  /** Pause/resume, narrow/widen. 428 approval_required until a signed step-up of kind widen is named. */
  setTier: (ns: ConnectNamespace, uid: string, tier: 'free' | 'plus', tierUntil: number | null) =>
    call<{ ok: true; state: string }>(ns, uid, '/internal/tier', { tier, tierUntil }),
  weekly: (ns: ConnectNamespace, uid: string, since: number) => call<{ ok?: true; weekly?: unknown; quiet?: boolean; error?: string }>(ns, uid, '/internal/weekly', { since }),
  pauseAll: (ns: ConnectNamespace, uid: string) => call<{ ok: true; allPaused: number }>(ns, uid, '/connections/pause-all', {}),
  resumeAll: (ns: ConnectNamespace, uid: string) => call<{ ok: true }>(ns, uid, '/connections/resume-all', {}),
  disconnectAll: (ns: ConnectNamespace, uid: string) => call<{ ok?: true; families?: string[]; error?: string }>(ns, uid, '/connections/disconnect-all', { confirm: true }),
  exportAll: (ns: ConnectNamespace, uid: string) => call<Record<string, unknown>>(ns, uid, '/export', {}),
  putContacts: (ns: ConnectNamespace, uid: string, contacts: unknown) =>
    call<{ ok?: true; count?: number; uploadedAt?: number; error?: string; detail?: string }>(ns, uid, '/contacts', { contacts }),
  removeContacts: (ns: ConnectNamespace, uid: string) => call<{ ok: true }>(ns, uid, '/contacts/remove', {}),
  putNotes: (ns: ConnectNamespace, uid: string, notes: unknown) =>
    call<{ ok?: true; count?: number; uploadedAt?: number; error?: string; detail?: string }>(ns, uid, '/notes', { notes }),
  removeNotes: (ns: ConnectNamespace, uid: string) => call<{ ok: true }>(ns, uid, '/notes/remove', {}),
  /** The person's standing directions to their assistants. An empty text clears them. */
  directions: (ns: ConnectNamespace, uid: string) => call<{ directions: Directions | null }>(ns, uid, '/directions'),
  putDirections: (ns: ConnectNamespace, uid: string, text: string) =>
    call<{ ok?: true; directions?: Directions | null; error?: string; detail?: string }>(ns, uid, '/directions', { text }),
  updateConnection: (
    ns: ConnectNamespace,
    uid: string,
    family: string,
    patch: {
      paused?: boolean;
      allowed?: Allowed | Partial<Record<Resource, Level>>;
      stepUpId?: string;
      renew?: true;
      dailyBudget?: number;
      quietHours?: { from: string; to: string; tz: string } | null;
      verifiedOnly?: boolean;
    },
  ) =>
    call<{ ok?: true; connection?: Connection } & Partial<Refused>>(ns, uid, '/connection/update', { family, ...patch }),
  setAgentIdentity: (ns: ConnectNamespace, uid: string, family: string, identity: Omit<AgentIdentity, 'checkedAt'>) =>
    call<{ ok?: true; identity?: AgentIdentity; error?: string }>(ns, uid, '/connection/identity', { family, identity }),
  ownerIdentity: (ns: ConnectNamespace, uid: string) => call<{ identity: OwnerIdentity | null }>(ns, uid, '/identity'),
  passports: (ns: ConnectNamespace, uid: string, olderThanMs: number) =>
    call<{ passports: { family: string; deviceId: string; verified: boolean; checkedAt: number }[] }>(ns, uid, '/internal/passports', { olderThanMs }),
  refreshAgentIdentity: (ns: ConnectNamespace, uid: string, family: string, standing: { deviceId: string; registered: boolean; verified: boolean; humanId?: string }) =>
    call<{ ok?: true; error?: string }>(ns, uid, '/connection/identity/refresh', { family, ...standing }),
  putOwnerIdentity: (ns: ConnectNamespace, uid: string, identity: { deviceId: string; publicKey: string; sessionId?: string }) =>
    call<{ ok?: true; identity?: OwnerIdentity; error?: string }>(ns, uid, '/identity', { identity }),
  setOwnerIdentityStatus: (ns: ConnectNamespace, uid: string, status: OwnerIdentity['status'], humanId?: string) =>
    call<{ ok?: true; identity?: OwnerIdentity; error?: string }>(ns, uid, '/identity/status', { status, ...(humanId ? { humanId } : {}) }),
  setPalmPolicy: (ns: ConnectNamespace, uid: string, palmFor: Partial<OwnerIdentity['palmFor']>, stepUpId?: string) =>
    call<{ ok?: true; identity?: OwnerIdentity } & Partial<Refused>>(ns, uid, '/identity/policy', { palmFor, ...(stepUpId ? { stepUpId } : {}) }),
  removeOwnerIdentity: (ns: ConnectNamespace, uid: string, stepUpId?: string) =>
    call<{ ok?: true } & Partial<Refused>>(ns, uid, '/identity/remove', { ...(stepUpId ? { stepUpId } : {}) }),
  scheduleIdentityRemoval: (ns: ConnectNamespace, uid: string) => call<{ ok?: true; removalAt?: number; error?: string }>(ns, uid, '/identity/schedule-removal', {}),
  cancelIdentityRemoval: (ns: ConnectNamespace, uid: string, proof: unknown) =>
    call<{ ok?: true; error?: string; detail?: string }>(ns, uid, '/identity/cancel-removal', { uid, proof }),
  setGates: (ns: ConnectNamespace, uid: string, patch: { connect?: boolean; delete?: boolean; stepUpId?: string }) =>
    call<{ ok?: true; gates?: Gates } & Partial<Refused>>(ns, uid, '/gates', patch),
  registerDevice: (ns: ConnectNamespace, uid: string, device: { deviceId: string; publicKey: string; name: string }, proof: unknown) =>
    call<{ ok?: true; device?: PublicDevice; error?: string; detail?: string }>(ns, uid, '/devices', { uid, device, proof }),
  approveDevice: (ns: ConnectNamespace, uid: string, deviceId: string, stepUpId?: string) =>
    call<{ ok?: true; device?: PublicDevice } & Partial<Refused>>(ns, uid, '/devices/approve', { deviceId, ...(stepUpId ? { stepUpId } : {}) }),
  denyDevice: (ns: ConnectNamespace, uid: string, deviceId: string, proof: unknown) =>
    call<{ ok?: true; error?: string; detail?: string }>(ns, uid, '/devices/deny', { uid, deviceId, proof }),
  removeDevice: (ns: ConnectNamespace, uid: string, deviceId: string, stepUpId?: string) =>
    call<{ ok?: true; remaining?: number } & Partial<Refused>>(ns, uid, '/devices/remove', { deviceId, ...(stepUpId ? { stepUpId } : {}) }),
  resetDevices: (ns: ConnectNamespace, uid: string) => call<{ ok: true }>(ns, uid, '/devices/reset', {}),
  registerPush: (ns: ConnectNamespace, uid: string, token: string, proof: unknown) =>
    call<{ ok?: true; error?: string; detail?: string }>(ns, uid, '/push', { uid, token, proof }),
  removePush: (ns: ConnectNamespace, uid: string, proof: unknown) => call<{ ok?: true; error?: string }>(ns, uid, '/push/remove', { uid, proof }),
  stepUpPlan: (ns: ConnectNamespace, uid: string, kind: StepUpKind) =>
    call<{ palmRequired: boolean; identity: OwnerIdentity | null; activeDevices: number; error?: string }>(ns, uid, '/stepup/plan', { kind }),
  putStepUp: (ns: ConnectNamespace, uid: string, stepUp: Omit<StepUp, 'status' | 'createdAt'>) =>
    call<{ ok?: true; stepUp?: PublicStepUp; error?: string }>(ns, uid, '/stepup', { stepUp }),
  getStepUp: (ns: ConnectNamespace, uid: string, id: string) =>
    call<{ stepUp?: StepUp; identity?: OwnerIdentity | null; error?: string }>(ns, uid, '/stepup/get', { id }),
  approveStepUp: (ns: ConnectNamespace, uid: string, id: string, deviceId: string, signature: string) =>
    call<{ ok?: true; stepUp?: PublicStepUp; error?: string; detail?: string }>(ns, uid, '/stepup/approve', { id, deviceId, signature }),
  setStepUpPalm: (ns: ConnectNamespace, uid: string, id: string, palm: { sessionId: string; verificationUrl: string; actionToken: string }) =>
    call<{ ok?: true; stepUp?: PublicStepUp; error?: string }>(ns, uid, '/stepup/palm', { id, ...palm }),
  resolveStepUp: (ns: ConnectNamespace, uid: string, id: string, status: 'approved' | 'expired' | 'failed', humanId?: string) =>
    call<{ ok?: true; stepUp?: StepUp; error?: string }>(ns, uid, '/stepup/resolve', { id, status, ...(humanId ? { humanId } : {}) }),
  purge: (ns: ConnectNamespace, uid: string) => call<{ ok: true; families: string[] }>(ns, uid, '/purge', {}),
  authorizePurge: (ns: ConnectNamespace, uid: string, stepUpId?: string) =>
    call<{ ok?: true } & Partial<Refused>>(ns, uid, '/purge/authorize', { ...(stepUpId ? { stepUpId } : {}) }),
  connectionLive: (ns: ConnectNamespace, uid: string, family: string) => call<{ live: boolean }>(ns, uid, '/connection/live', { family }),
};
