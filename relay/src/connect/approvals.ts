/**
 * Approvals — how "the person said yes, on their phone" becomes a fact the
 * relay can act on, without any separate app.
 *
 * The phone holds an Ed25519 key behind Face ID. Two message shapes exist and
 * they can never be confused for one another:
 *
 *   skeypr-approve:v1:<deviceId>:<stepUpId>:<actionHash>
 *     Signed only after Face ID, only for ONE step-up, which names ONE exact
 *     action. This is what a stolen Firebase token cannot produce.
 *
 *   skeypr-device:v1:<purpose>:<uid>:<deviceId>:<ts>
 *     Signed without Face ID. Proves "from a registered phone" for the safe
 *     direction only — registering, denying, push tokens — never approving.
 *
 * Everything here is pure: given state and inputs it says yes or no and why.
 * The Durable Object applies the answer. Nothing in this file can be told to
 * skip a check; there is no option bag.
 */
import { verifyEd25519 } from './ag9';
import {
  DEVICE_COOLING_OFF_MS,
  DEVICE_PROOF_SKEW_MS,
  STEP_UP_TTL_MS,
  type ConnectState,
  type OwnerDevice,
  type StepUp,
  type StepUpKind,
} from './types';

export const APPROVAL_PREFIX = 'skeypr-approve:v1:';
export const DEVICE_PROOF_PREFIX = 'skeypr-device:v1:';

export type DeviceProofPurpose = 'register' | 'push' | 'push-remove' | 'deny-connect' | 'deny-device' | 'cancel-removal';
const PURPOSES: ReadonlySet<string> = new Set<DeviceProofPurpose>(['register', 'push', 'push-remove', 'deny-connect', 'deny-device', 'cancel-removal']);

export const approvalMessage = (deviceId: string, stepUpId: string, actionHash: string): string =>
  `${APPROVAL_PREFIX}${deviceId}:${stepUpId}:${actionHash}`;

export const deviceProofMessage = (purpose: DeviceProofPurpose, uid: string, deviceId: string, ts: number): string =>
  `${DEVICE_PROOF_PREFIX}${purpose}:${uid}:${deviceId}:${ts}`;

export interface DeviceProof {
  deviceId: string;
  ts: number;
  signature: string;
}

const DEVICE_ID = /^[A-Za-z0-9._:-]{3,128}$/;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

export function parseDeviceProof(raw: unknown): DeviceProof | null {
  const p = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!p) return null;
  const deviceId = typeof p.deviceId === 'string' ? p.deviceId : '';
  const ts = typeof p.ts === 'number' ? p.ts : NaN;
  const signature = typeof p.signature === 'string' ? p.signature : '';
  if (!DEVICE_ID.test(deviceId) || !Number.isFinite(ts) || !B64.test(signature) || signature.length !== 88) return null;
  return { deviceId, ts, signature };
}

/** A pending phone past its cooling-off is active; evaluated on read, never by a cron. */
export function settleDevices(state: ConnectState, nowMs: number): Record<string, OwnerDevice> {
  const devices = state.devices ?? {};
  for (const d of Object.values(devices)) {
    if (d.status === 'pending' && nowMs >= d.activeAt) d.status = 'active';
  }
  return devices;
}

export function activeDevices(state: ConnectState, nowMs: number): OwnerDevice[] {
  return Object.values(settleDevices(state, nowMs)).filter((d) => d.status === 'active');
}

/**
 * A one shot migration. A palm identity verified before phones existed as a
 * concept IS the first phone: nothing else can approve for that account.
 * It runs once per account and only for that case, because any wider test
 * lets a stolen sign-in mint an active phone by starting a palm binding, and
 * brings a removed key back on the next load. Every other key goes through
 * placementFor like any phone.
 */
export function ensureDevices(state: ConnectState, nowMs: number): void {
  state.devices ??= {};
  if (state.identityDeviceMigrated) return;
  state.identityDeviceMigrated = true;
  const id = state.identity;
  const predatesPhones = state.firstDeviceRegisteredAt === undefined && Object.keys(state.devices).length === 0;
  if (id && id.status === 'verified' && predatesPhones) {
    state.devices[id.deviceId] = {
      deviceId: id.deviceId,
      publicKey: id.publicKey,
      name: 'This iPhone',
      status: 'active',
      registeredAt: id.createdAt,
      activeAt: id.createdAt,
      lastSeenAt: nowMs,
    };
    state.firstDeviceRegisteredAt ??= id.createdAt;
  }
}

/** How a device registration is received: trusted now, or waiting. */
export function placementFor(state: ConnectState, nowMs: number): { status: 'active' | 'pending'; activeAt: number } {
  return state.firstDeviceRegisteredAt === undefined ? { status: 'active', activeAt: nowMs } : { status: 'pending', activeAt: nowMs + DEVICE_COOLING_OFF_MS };
}

export type ProofOutcome = { ok: true; device: OwnerDevice } | { ok: false; reason: string };

/**
 * Verify a device proof against a phone this account knows. The phone need
 * not be active — a pending phone may register its own push token or cancel
 * its own things — but it must exist, and the purpose and clock must fit.
 */
export async function verifyDeviceProof(
  state: ConnectState,
  proof: DeviceProof,
  purpose: DeviceProofPurpose,
  uid: string,
  nowMs: number,
  publicKeyOverride?: string,
): Promise<ProofOutcome> {
  if (!PURPOSES.has(purpose)) return { ok: false, reason: 'unknown purpose' };
  if (Math.abs(nowMs - proof.ts) > DEVICE_PROOF_SKEW_MS) return { ok: false, reason: 'proof is stale' };
  const device = settleDevices(state, nowMs)[proof.deviceId];
  const publicKey = publicKeyOverride ?? device?.publicKey;
  if (!publicKey) return { ok: false, reason: 'unknown device' };
  const message = deviceProofMessage(purpose, uid, proof.deviceId, proof.ts);
  if (!(await verifyEd25519(publicKey, message, proof.signature))) return { ok: false, reason: 'signature does not verify' };
  return { ok: true, device: device ?? { deviceId: proof.deviceId, publicKey, name: '', status: 'pending', registeredAt: nowMs, activeAt: nowMs, lastSeenAt: nowMs } };
}

/** What a step-up's status is, given what has been presented and the clock. */
export function deriveStatus(s: StepUp, nowMs: number): StepUp['status'] {
  if (s.status === 'spent' || s.status === 'failed') return s.status;
  if (nowMs - s.createdAt > STEP_UP_TTL_MS) return 'expired';
  const app = !!s.appApproval;
  const palm = !s.palmRequired || !!s.palmApproval;
  return app && palm ? 'approved' : 'pending';
}

export function settleStepUp(s: StepUp, nowMs: number): StepUp {
  const status = deriveStatus(s, nowMs);
  if (status !== s.status) {
    s.status = status;
    if (status === 'approved' && !s.approvedAt) s.approvedAt = nowMs;
  }
  return s;
}

export type ApprovalOutcome = { ok: true } | { ok: false; status: number; error: string; detail: string };

/**
 * The phone presents its signature for one step-up. The device must be
 * active (a phone in cooling-off cannot approve), the signature must be over
 * exactly this step-up's id and hash, and the step-up must still be pending.
 */
export async function applyAppApproval(
  state: ConnectState,
  stepUp: StepUp,
  deviceId: string,
  signature: string,
  nowMs: number,
): Promise<ApprovalOutcome> {
  settleStepUp(stepUp, nowMs);
  if (stepUp.status === 'expired') return { ok: false, status: 410, error: 'expired', detail: 'That request expired. Start it again.' };
  if (stepUp.status !== 'pending') return { ok: false, status: 409, error: 'not_pending', detail: `This request is already ${stepUp.status}.` };
  if (stepUp.appApproval) return { ok: false, status: 409, error: 'already_signed', detail: 'This phone, or another, already approved this.' };
  const device = settleDevices(state, nowMs)[deviceId];
  if (!device) return { ok: false, status: 400, error: 'unknown_device', detail: 'This phone is not registered to the account.' };
  if (device.status !== 'active') return { ok: false, status: 403, error: 'device_not_active', detail: 'This phone cannot approve yet.' };
  if (!B64.test(signature) || signature.length !== 88) return { ok: false, status: 400, error: 'bad_signature', detail: 'The signature is not an Ed25519 signature.' };
  if (!(await verifyEd25519(device.publicKey, approvalMessage(deviceId, stepUp.id, stepUp.actionHash), signature))) {
    return { ok: false, status: 400, error: 'bad_signature', detail: 'The signature does not verify for this request.' };
  }
  stepUp.appApproval = { deviceId, signedAt: nowMs };
  device.lastSeenAt = nowMs;
  settleStepUp(stepUp, nowMs);
  return { ok: true };
}

export interface ConsumeTarget {
  kind: StepUpKind;
  family?: string;
  subject?: string;
}

export type ConsumeOutcome = { ok: true; stepUp: StepUp } | { ok: false; status: 428; error: 'approval_required'; kind: StepUpKind; family?: string; subject?: string };

/**
 * Spend an approval on the one action it names. The caller always names the
 * step-up; the relay never searches for "any approved one", so two pending
 * approvals can never be swapped. A mismatch of any field is a refusal.
 */
export function consumeStepUp(state: ConnectState, stepUpId: unknown, target: ConsumeTarget, nowMs: number): ConsumeOutcome {
  const refuse = (): ConsumeOutcome => ({
    ok: false,
    status: 428,
    error: 'approval_required',
    kind: target.kind,
    ...(target.family ? { family: target.family } : {}),
    ...(target.subject ? { subject: target.subject } : {}),
  });
  const id = typeof stepUpId === 'string' ? stepUpId : '';
  const s = id ? state.stepUps?.[id] : undefined;
  if (!s) return refuse();
  settleStepUp(s, nowMs);
  if (s.status !== 'approved') return refuse();
  if (s.kind !== target.kind || (s.family ?? '') !== (target.family ?? '') || (s.subject ?? '') !== (target.subject ?? '')) return refuse();
  if (nowMs - (s.approvedAt ?? 0) > STEP_UP_TTL_MS) return refuse();
  s.status = 'spent';
  s.spentAt = nowMs;
  return { ok: true, stepUp: s };
}

/** The policy subjects a relaxation may name; anything else is not a policy change. */
export const POLICY_SUBJECTS: ReadonlySet<string> = new Set([
  'gates.connect=off',
  'gates.delete=off',
  'palmFor.widen=off',
  'palmFor.connect=off',
  'palmFor.delete=off',
  'palm=remove',
  'account=delete',
]);
