/**
 * The connector's data, in one place.
 *
 * A connected assistant never reaches the user's calendar directly. It reads
 * a SNAPSHOT the Skeypr app uploads (the next two weeks, titles and times),
 * and it writes PROPOSALS that appear in the app for the person to confirm.
 * That is the whole trust model: the relay holds a copy to read and a queue
 * of suggestions, and the phone remains the only thing that writes.
 */

/** One event or reminder as the app uploaded it. */
export interface SnapshotItem {
  id: string;
  title: string;
  /** 'HH:mm' local, absent for an all-day or untimed item. */
  time?: string;
  durationHours?: number;
  completed?: boolean;
  /** A word the app already computed, e.g. "every 2 weeks" — never parsed here. */
  repeats?: string;
}

export interface SnapshotDay {
  /** yyyy-mm-dd, local to the person. */
  date: string;
  events: SnapshotItem[];
  reminders: SnapshotItem[];
}

export interface Snapshot {
  capturedAt: number;
  today: string;
  timezone: string;
  days: SnapshotDay[];
}

/** What a short handle (`e3`, `r1`) points at. Minted when a snapshot is stored. */
export interface HandleTarget {
  store: 'events' | 'reminders';
  id: string;
  title: string;
  date: string;
  time?: string;
}

/** A create proposal's payload: exactly the shape the app's normalizeCloudItems() eats. */
export interface CaptureItem {
  kind: 'event' | 'reminder';
  title: string;
  date: string;
  time?: string;
  durationHours?: number;
  recurrence?: { every: number; unit: string; until?: string; weekdays?: string[] };
  tone?: 'alarm' | 'default';
}

export type ProposalKind = 'create' | 'move' | 'delete' | 'complete' | 'contact.create' | 'contact.update';

/** What an assistant may suggest about a person. Exactly the fields the app's scan card confirms. */
export interface ContactDraft {
  name: string;
  company?: string;
  title?: string;
  emails?: string[];
  phones?: string[];
  tags?: string[];
}

/** An edit to one contact: only the fields given change. */
export interface ContactChanges {
  name?: string;
  company?: string;
  title?: string;
  emails?: string[];
  phones?: string[];
  addTags?: string[];
  removeTags?: string[];
}
export type ProposalStatus = 'pending' | 'applied' | 'dismissed';

export interface Proposal {
  id: string;
  kind: ProposalKind;
  status: ProposalStatus;
  createdAt: number;
  /** Which connected assistant suggested it — the app shows this name. */
  connection: { family: string; clientName: string };
  /** kind 'create' */
  item?: CaptureItem;
  /** kind 'move' | 'delete' | 'complete' | 'contact.update' */
  target?: { store: 'events' | 'reminders' | 'contacts'; id: string; title: string };
  to?: { date?: string; time?: string; durationHours?: number };
  done?: boolean;
  /** kind 'contact.create' */
  contact?: ContactDraft;
  /** kind 'contact.update' */
  changes?: ContactChanges;
  reason?: string;
  resolvedAt?: number;
  /** Set by the app when it applied the proposal, so the assistant can be told. */
  objectId?: string;
}

/**
 * What an assistant has proved about itself through AG9 (Know Your Agent):
 * it holds an Ed25519 key, and whether that key is registered under a human
 * who passed VeryAI palm verification. Written only by the relay after it
 * asked AG9 itself — never from anything the assistant sent.
 */
export interface AgentIdentity {
  deviceId: string;
  /** Ed25519 public key, base64 DER SPKI, as AG9 stores it. */
  publicKey: string;
  /** The key signed our challenge. */
  signatureValid: boolean;
  /** AG9 knows this device. */
  registered: boolean;
  /** AG9 says a verified human owns it. The badge the app shows. */
  verified: boolean;
  /** AG9's id for that human — an opaque uuid, never a name. */
  humanId?: string;
  checkedAt: number;
}

/** What an assistant can reach: the calendar (events + reminders), the people, or the call notes. */
export type Resource = 'calendar' | 'contacts' | 'notes';
export const RESOURCES: readonly Resource[] = ['calendar', 'contacts', 'notes'] as const;

/** How much of a resource the person currently lets this assistant use. Granted scope is the ceiling. */
export type Level = 'off' | 'read' | 'suggest';

/** @deprecated the pre-contacts shape, still accepted and normalized on read. */
export type Allowed = 'read' | 'suggest';

/** One person as the app shares them: name, where they work, how to reach them, and tags. Never notes, logs or files. */
export interface ContactItem {
  id: string;
  name: string;
  company?: string;
  title?: string;
  email?: string;
  phone?: string;
  tags?: string[];
  /** yyyy-mm-dd of the last interaction, if any. */
  lastTouched?: string;
  /** The list it sits in, by name. */
  list?: string;
}

export interface ContactsShare {
  uploadedAt: number;
  items: ContactItem[];
}

export const MAX_CONTACTS_BYTES = 48 * 1024;
export const MAX_CONTACTS_ITEMS = 300;

/**
 * One call note as the app shares it: what the person typed while on a call,
 * and who the call was with. Shared only while some connection holds
 * `notes:read`, which the person ticks separately — it starts unticked.
 */
export interface NoteItem {
  id: string;
  title?: string;
  body: string;
  /** The contact the note is filed under, by the app's id, and their name as the app had it. */
  contactId?: string;
  contactName?: string;
  /** ISO datetime the call (the note) began. */
  startedAt: string;
  updatedAt?: string;
}

/** One entry of a person's touch log: a call, text, email or meeting, how it went, and the short note with it. */
export interface TouchItem {
  kind: 'call' | 'text' | 'email' | 'meet';
  outcome: string;
  at: string;
  note?: string;
}

export interface NotesShare {
  uploadedAt: number;
  items: NoteItem[];
  /** The touch log, per contact id — it rides with the notes scope, never with contacts alone. */
  touches: Record<string, TouchItem[]>;
}

/** What the main state keeps about the notes, so the app can be told without loading them. */
export interface NotesMeta {
  uploadedAt: number;
  count: number;
}

export const MAX_NOTES_ITEMS = 200;
export const MAX_NOTE_BODY = 8_000;
export const MAX_NOTE_TITLE = 120;
/** The whole upload, serialized. The notes live under their own storage key, well inside its 2 MiB value limit. */
export const MAX_NOTES_BYTES = 1_000_000;
export const MAX_TOUCHES_PER_CONTACT = 20;
export const MAX_TOUCH_NOTE = 500;

/** One assistant that has been connected, i.e. one live OAuth token family. */
export interface Connection {
  family: string;
  clientId: string;
  /** What the registrant called itself. A label, not an identity. */
  clientName: string;
  /** Where its authorization code was delivered — the identity. */
  vendor?: import('./vendors').Vendor;
  scope: string[];
  createdAt: number;
  lastUsedAt: number;
  /** Paused in Settings: the token lives, every call is refused with words. */
  paused?: boolean;
  pausedAt?: number;
  /**
   * Narrowed in Settings, per resource. The granted scope is the ceiling;
   * this is the current level. A missing key means "whatever was granted".
   * (A connection stored before contacts existed may still hold the old
   * string form; `normalizeAllowed` reads both.)
   */
  allowed?: Partial<Record<Resource, Level>> | Allowed;
  /** Set once the assistant proved a key through AG9. */
  identity?: AgentIdentity;
  /** A one-shot challenge handed out by identity_challenge, awaiting prove_identity. */
  identityNonce?: { value: string; issuedAt: number };
  /** When this connection stops answering unless renewed (90 days from connection, by default). */
  expiresAt?: number;
  /** Calls per day the person allows; the relay's own cap is the ceiling. */
  dailyBudget?: number;
  /** A window, in the person's zone, during which the assistant is refused. May wrap midnight. */
  quietHours?: { from: string; to: string; tz: string };
  /** Refuse suggestions unless the vendor is known or the key is AG9-verified. */
  verifiedOnly?: boolean;
}

export const CONNECTION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const DAILY_BUDGETS: readonly number[] = [100, 500, 1000] as const;

/** The account's standing with Skeypr Plus, as copied from the meter. */
export interface PlusCopy {
  tier: 'free' | 'plus';
  tierUntil: number | null;
  syncedAt: number;
}

export type PlusState = 'active' | 'grace' | 'lapsed' | 'none';
export const PLUS_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

/** What the person's assistants did in a week, composed from the activity ring. */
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
  /** The ring wrapped: counts are "at least". */
  truncated: boolean;
}

/** A line in the per-account audit ring the Settings screen shows. */
export interface ActivityEntry {
  at: number;
  clientName: string;
  /** Which connection, so the app can show one assistant's own log. */
  family?: string;
  tool: string;
  ok: boolean;
  /** Short, already-worded detail, e.g. "suggested moving Dentist". */
  detail?: string;
  /** Why a call was refused, when the person's controls refused it. */
  refused?: string;
}

/**
 * The person's own AG9 identity: one Ed25519 key the Skeypr app made on the
 * phone and the person bound to their palm once. The relay keeps only the
 * public half. It is what lets Skeypr ask AG9 "did this person really
 * approve this exact action" and get back a signed answer.
 */
export interface OwnerIdentity {
  deviceId: string;
  publicKey: string;
  /** The AG9 registration session, while the palm step is still pending. */
  sessionId?: string;
  status: 'pending' | 'verified' | 'expired' | 'failed';
  humanId?: string;
  createdAt: number;
  verifiedAt?: number;
  /** Which actions the person wants their palm asked for ON TOP of Face ID. All on once verified. */
  palmFor: { widen: boolean; connect: boolean; delete: boolean };
  /**
   * Set when the person asked to remove the palm while AG9 could not be
   * reached: the binding dies at this time unless a device cancels it. The
   * one timed escape in the whole gate, and it is slow, visible and cancellable.
   */
  removalAt?: number;
}

/**
 * One of the person's phones. The thing that approves. Its Ed25519 key lives
 * in that phone's Keychain behind Face ID; the relay keeps the public half and
 * accepts a signature from it as "the person, on their phone, said yes".
 *
 * The first phone of an account is trusted on first use. Every later one
 * waits 24 hours (or is approved sooner from an active phone), so a stolen
 * sign-in cannot quietly add a key that approves.
 */
export interface OwnerDevice {
  deviceId: string;
  /** Ed25519 public key, base64 DER SPKI. */
  publicKey: string;
  /** "Eli's iPhone", from the phone. A label, never trusted for anything. */
  name: string;
  status: 'active' | 'pending';
  registeredAt: number;
  /** When it became, or will become, active. */
  activeAt: number;
  approvedBy?: string;
  lastSeenAt: number;
  pushToken?: string;
  pushUpdatedAt?: number;
}

/** What the person's own phone must approve. Widening is always gated and has no switch. */
export interface Gates {
  connect: boolean;
  delete: boolean;
}

export const DEFAULT_GATES: Gates = { connect: true, delete: true };

export type StepUpKind = 'widen' | 'connect' | 'delete' | 'device' | 'policy';

/**
 * One approval in flight or spent. The phone's Face ID signature is always
 * required; the palm is required on top when the person turned it on for
 * this kind of action. Status is derived from what has been presented.
 */
export interface StepUp {
  id: string;
  kind: StepUpKind;
  /** Which connection it is about, for widen/delete. */
  family?: string;
  /** connect: the request id · delete: the proposal id · device: the new deviceId · policy: the setting, e.g. "gates.connect=off". */
  subject?: string;
  /** What the person is asked to approve, in words — the same words AG9 shows. */
  description: string;
  /** sha256 base64url over the canonical action; what both the signature and the palm scan bind to. */
  actionHash: string;
  /** Fixed at creation from the person's palm policy. */
  palmRequired: boolean;
  /**
   * KYA (VeryAI): the approval message the phone signs after Face ID, fixed
   * when the step up opens (`kya-approve:v2:<device>:<kid>:<ts>:<binding>`),
   * then the approval KYA opened with that proof, the link that opens the Very
   * app, and the action token the phone minted for the final verdict.
   */
  palmMessage?: string;
  palmTimestamp?: number;
  sessionId?: string;
  verificationUrl?: string;
  actionToken?: string;
  appApproval?: { deviceId: string; signedAt: number };
  palmApproval?: { sessionId: string; humanId: string; at: number };
  status: 'pending' | 'approved' | 'expired' | 'failed' | 'spent';
  createdAt: number;
  approvedAt?: number;
  spentAt?: number;
}

/**
 * An assistant that signed in on the consent page and is waiting for the
 * person to say yes on their phone. The code is minted only from this
 * record, only once, only after a signed approval — never from the page.
 */
export interface ConnectRequest {
  id: string;
  clientId: string;
  clientName: string;
  vendor: import('./vendors').Vendor;
  scope: string[];
  redirectUri: string;
  challenge: string;
  state: string | null;
  createdAt: number;
  expiresAt: number;
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'issued' | 'failed';
  decidedAt?: number;
  decidedBy?: string;
  stepUpId?: string;
}

export const CONNECT_REQUEST_TTL_MS = 10 * 60 * 1000;
export const MAX_PENDING_REQUESTS = 3;

export interface ConnectState {
  snapshot: Snapshot | null;
  handles: Record<string, HandleTarget>;
  proposals: Record<string, Proposal>;
  connections: Record<string, Connection>;
  activity: ActivityEntry[];
  identity?: OwnerIdentity | null;
  stepUps?: Record<string, StepUp>;
  devices?: Record<string, OwnerDevice>;
  /** Set once, the first time any phone registers. Decides trust-on-first-use vs cooling-off. */
  firstDeviceRegisteredAt?: number;
  /** The one shot palm-to-phone migration has run; see ensureDevices. */
  identityDeviceMigrated?: boolean;
  /** Set on what survives an account purge; the object wipes itself at this time. */
  tombstoneUntil?: number;
  gates?: Gates;
  requests?: Record<string, ConnectRequest>;
  /** The people the app shared, and their handles (c1, c2…). */
  contacts?: ContactsShare | null;
  contactHandles?: Record<string, { id: string; name: string }>;
  /**
   * That call notes are held, and how many. The notes themselves are NOT in
   * this blob: they sit under their own storage key and are loaded only for
   * a tool call that may read them.
   */
  notesMeta?: NotesMeta | null;
  /** Pause all: when pressed. Per-connection pauses are untouched by it. */
  allPaused?: number;
  plus?: PlusCopy;
  weekly?: WeeklySummary;
  /**
   * Standing directions the person gave their connected assistants, written
   * through the Skeypr agent ("tell my assistants to keep mornings free").
   * Direction flows one way: this is read by assistants, never written by
   * them, and nothing an assistant says ever becomes an instruction to Skeypr.
   */
  directions?: Directions | null;
}

/** What the person told every connected assistant, through Skeypr. */
export interface Directions {
  text: string;
  updatedAt: number;
}
export const MAX_DIRECTIONS_CHARS = 2_000;

/** A later phone waits this long before it may approve, unless an active phone vouches for it. */
export const DEVICE_COOLING_OFF_MS = 24 * 60 * 60 * 1000;
/** A device proof's clock may be this far off. */
export const DEVICE_PROOF_SKEW_MS = 5 * 60 * 1000;
/** How many phones one account may hold. */
export const MAX_DEVICES = 5;
/** A palm removal asked for while AG9 was unreachable lands after this long. */
export const PALM_REMOVAL_DELAY_MS = 7 * 24 * 60 * 60 * 1000;

/** A passport older than this is asked about again on the next cron run. */
export const PASSPORT_RECHECK_MS = 24 * 60 * 60 * 1000;
/**
 * A "verified" nobody could re-confirm for this long stops counting. Longer
 * than the re-check so a healthy relay never trips it; short enough that an
 * AG9 outage, or a registration AG9 has since revoked, cannot leave a badge
 * standing for good.
 */
export const PASSPORT_STALE_MS = 8 * 24 * 60 * 60 * 1000;

/** A nonce lives this long between identity_challenge and prove_identity. */
export const IDENTITY_NONCE_TTL_MS = 10 * 60 * 1000;
/** A palm approval must be used within this window of being granted. */
export const STEP_UP_TTL_MS = 10 * 60 * 1000;

export const MAX_PENDING_PROPOSALS = 50;
export const PROPOSAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_ACTIVITY = 200;
export const MAX_SNAPSHOT_BYTES = 16_384;
export const MAX_SNAPSHOT_DAYS = 14;
export const MAX_SNAPSHOT_ITEMS = 200;
/** Per connection. A tool call is a storage read or write, so these are generous. */
export const CALLS_PER_MINUTE = 60;
export const CALLS_PER_DAY = 1_000;

export function emptyState(): ConnectState {
  return { snapshot: null, handles: {}, proposals: {}, connections: {}, activity: [] };
}
