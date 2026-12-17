import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { documentDirectory, writeAsStringAsync } from 'expo-file-system/legacy';
import { AppState, Linking, Share } from 'react-native';

import {
  approveConnectRequest,
  approveDevice,
  approveStepUp,
  cancelPalmRemoval,
  denyConnectRequest,
  denyDevice,
  disconnectAll,
  disconnectAssistant,
  fetchExport,
  fetchConnectionActivity,
  fetchConnectState,
  fetchPalmBinding,
  NoDeviceError,
  pauseAll,
  pollStepUp,
  registerDevice,
  registerPush,
  removeDevice,
  removePalmBinding,
  resolveProposal,
  setGates,
  setPalmPolicy,
  startPalmBinding,
  startStepUp,
  stopSharingContacts,
  stopSharingNotes,
  updateConnection,
  updateDirections,
  uploadContacts,
  uploadNotes,
  uploadSnapshot,
  type Allowed,
  type ApprovalRequired,
  type ConnectActivity,
  type ConnectionSummary,
  type ConnectRequestSummary,
  type DeviceSummary,
  type Level,
  type Resource,
  type Gates,
  type OwnerIdentitySummary,
  type StepUpKind,
  type ConnectState,
  type DailyBudget,
  type QuietHours,
  type StepUpSummary,
  type UpdateOutcome,
} from '@/ai/connectClient';
import { contactsFingerprint, type ContactsShare } from '@/ai/contactsShare';
import { notesFingerprint, type NotesShare } from '@/ai/notesShare';
import { deviceName, forgetOwnerKey, loadOrCreateOwnerKey, signApproval,
  signKyaAction,
  signPalmApproval, signDeviceProof, signRegistration } from '@/ai/ownerIdentity';
import { getConsent } from '@/ai/privacy';
import { requireBiometric } from '@/services/biometric';
import { expoPushToken } from '@/services/notifications';
import type { Proposal } from '@/ai/proposalSchema';
import { noteOutcome, noteProposals } from '@/lib/agentLog';
import { buildSnapshot, snapshotFingerprint } from '@/ai/snapshot';
import { registerAccountPurge, useAuth } from '@/state/AuthContext';
import { useCalendar } from '@/state/CalendarContext';
import { useReminders } from '@/state/RemindersContext';

/**
 * Connected assistants: the app's side of the connector.
 *
 * Two jobs, both quiet. It shares the next two weeks with the relay whenever
 * that window actually changes, so an assistant reads something current; and
 * it carries back what those assistants have suggested, so the Add tab can
 * show them and the person can confirm or dismiss.
 *
 * Nothing happens until someone is signed in AND Skeypr AI is on AND at least
 * one assistant is connected. Sharing a week is the same promise as sending a
 * phrase to be understood, so it is the same switch — and the upload itself
 * re-checks consent at the send.
 */

/**
 * How an approval ended. `approved` carries the step-up id the gated action
 * then names. `cancelled` is the person's decision at the Face ID prompt —
 * not an error, nothing happened. `no_device` means this phone is not
 * registered (or is still waiting its day).
 */
export type ApproveOutcome =
  | { status: 'approved'; id: string }
  | { status: 'cancelled' | 'unavailable' | 'no_device' | 'expired' | 'failed' | 'timeout' };

/** What a gated setting change came back with. */
export type GatedOutcome = 'done' | ApproveOutcome['status'];

interface ConnectContextType {
  proposals: Proposal[];
  connections: ConnectionSummary[];
  activity: ConnectActivity[];
  /** When the relay last received a week from this device. */
  sharedAt: number | null;
  /** The person's own palm binding, or null before they set one up. */
  identity: OwnerIdentitySummary | null;
  /** The person's phones — the things that approve. */
  devices: DeviceSummary[];
  /** This phone's id on that list, once it has registered. */
  thisDeviceId: string | null;
  gates: Gates;
  loading: boolean;
  /** Pull suggestions and connections now. */
  refresh: () => Promise<void>;
  /** Assistants waiting on the consent page for the person's yes. */
  requests: ConnectRequestSummary[];
  /** Report what the person decided. Removes the card locally straight away. */
  resolve: (id: string, outcome: 'applied' | 'dismissed', objectId?: string) => Promise<void>;
  /**
   * A deletion an assistant asked for: the person's signed yes first (while
   * their switch is on), then the relay, and only then the caller deletes
   * locally. 'done' means the relay accepted it.
   */
  confirmDelete: (proposal: Proposal) => Promise<GatedOutcome>;
  /** The person says yes (Face ID) or no (a device proof) to an assistant waiting to connect. */
  approveRequest: (id: string) => Promise<GatedOutcome | 'gone'>;
  denyRequest: (id: string) => Promise<void>;
  disconnect: (family: string) => Promise<void>;
  /** Pause keeps the token and refuses every call; resume needs no reconnect. */
  setPaused: (family: string, paused: boolean) => Promise<void>;
  /** Narrow to reading, or widen back with a signed approval. (The calendar; see setLevel for either resource.) */
  setAllowed: (family: string, allowed: Allowed, stepUpId?: string) => Promise<UpdateOutcome>;
  /** One resource of one assistant: off, reading only, or can suggest — widening asks. */
  setLevel: (family: string, resource: Resource, level: Level, stepUpId?: string) => Promise<UpdateOutcome>;
  /** What the relay holds, and whether any assistant may see contacts. */
  shares: ConnectState['shares'];
  contactsWanted: boolean;
  notesWanted: boolean;
  allPaused: number | null;
  plus: ConnectState['plus'];
  weekly: ConnectState['weekly'];
  /** The person's standing controls on one assistant. None of these asks for an approval. */
  /** What the person told every connected assistant, through Skeypr. */
  directions: ConnectState['directions'];
  /** Replace the directions; an empty text clears them. True when the relay took it. */
  setDirections: (text: string) => Promise<boolean>;
  renew: (family: string) => Promise<boolean>;
  setBudget: (family: string, budget: DailyBudget) => Promise<boolean>;
  setQuietHours: (family: string, quiet: QuietHours | null) => Promise<boolean>;
  setVerifiedOnly: (family: string, on: boolean) => Promise<boolean>;
  /** The whole set at once. */
  pauseAll: (on: boolean) => Promise<boolean>;
  disconnectAll: () => Promise<number>;
  /** Write the whole record to a file and hand it to the share sheet. */
  exportLog: () => Promise<boolean>;
  /** The bridge hands the people here; the upload happens only while wanted, debounced, consent re-checked at the send. */
  shareContacts: (share: ContactsShare) => void;
  /** Turn contacts off for every assistant and drop the relay's copy. */
  stopSharingContacts: () => Promise<void>;
  /** Hand in the call notes; sent only while `notesWanted`, on change, debounced. */
  shareNotes: (share: NotesShare) => void;
  /** Turn call notes off for every assistant and drop the relay's copy. */
  stopSharingNotes: () => Promise<void>;
  /**
   * The person's yes for one exact action: Face ID on this phone, signed;
   * then, when their palm policy covers it, the VeryAI scan as well.
   */
  approve: (kind: StepUpKind, target: { family?: string; subject?: string }) => Promise<ApproveOutcome>;
  /** One assistant's own log. */
  activityFor: (family: string) => Promise<ConnectActivity[]>;
  /** Approve new assistants / deletions. Turning one off is a signed decision. */
  setGate: (gate: keyof Gates, on: boolean) => Promise<GatedOutcome>;
  /** Vouch for a waiting phone, deny it, or remove one. */
  approvePhone: (deviceId: string) => Promise<GatedOutcome>;
  denyPhone: (deviceId: string) => Promise<void>;
  removePhone: (deviceId: string) => Promise<GatedOutcome>;
  /**
   * Ask for notification permission (once, iOS's own sheet) and tell the
   * relay this phone's push token with a device proof. Safe to call often;
   * false when there is no token to have (simulator, no permission).
   */
  enablePush: () => Promise<boolean>;
  /** Make this phone's key and open the VeryAI registration; waits for the scan. */
  bindPalm: () => Promise<'verified' | 'pending' | 'expired' | 'failed' | 'unavailable'>;
  /** Remove the palm: signed + scanned while verified; scheduled a week out when VeryAI is unreachable. */
  removePalm: () => Promise<GatedOutcome | 'scheduled'>;
  cancelPalmRemoval: () => Promise<void>;
  setPalmFor: (palmFor: Partial<OwnerIdentitySummary['palmFor']>) => Promise<GatedOutcome>;
}

const ConnectContext = createContext<ConnectContextType | null>(null);

/**
 * Everything the relay told us, stamped with WHOSE it is.
 *
 * Carrying the uid inside the state is what lets sign-out and account
 * switching be derived rather than cleaned up afterwards: there is no render
 * in which the previous person's week is still on screen, and no effect
 * racing the next account's first fetch.
 */
interface RemoteState {
  uid: string | null;
  proposals: Proposal[];
  connections: ConnectionSummary[];
  activity: ConnectActivity[];
  sharedAt: number | null;
  identity: OwnerIdentitySummary | null;
  devices: DeviceSummary[];
  gates: Gates;
  requests: ConnectRequestSummary[];
  shares: ConnectState['shares'];
  contactsWanted: boolean;
  notesWanted: boolean;
  allPaused: number | null;
  plus: ConnectState['plus'];
  weekly: ConnectState['weekly'];
  directions: ConnectState['directions'];
}

const EMPTY: RemoteState = {
  uid: null,
  proposals: [],
  connections: [],
  activity: [],
  sharedAt: null,
  identity: null,
  devices: [],
  gates: { connect: true, delete: true },
  requests: [],
  shares: { week: null, contacts: null, notes: null },
  contactsWanted: false,
  notesWanted: false,
  allPaused: null,
  plus: { state: 'none', until: null },
  weekly: null,
  directions: null,
};

/** A palm scan is a trip to another app: poll gently, give up after five minutes. */
export const PALM_POLL_MS = 2_000;
export const PALM_WAIT_MS = 5 * 60 * 1000;
/** Tests shorten the wait and catch the hand-off to VeryAI; nothing else writes here. */
export const palmTiming = { pollMs: PALM_POLL_MS, waitMs: PALM_WAIT_MS, openUrl: (url: string) => Linking.openURL(url) };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Long enough that a burst of edits is one upload, short enough to feel live. */
export const UPLOAD_DEBOUNCE_MS = 5_000;
/** Call notes change with every pause in typing; their upload waits longer. */
const NOTES_UPLOAD_DEBOUNCE_MS = 20_000;
const POLL_MS = 60_000;

export function ConnectProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const { events, ready: calendarReady } = useCalendar();
  const { reminders, ready: remindersReady } = useReminders();

  const [remote, setRemote] = useState<RemoteState>(EMPTY);
  const [loading, setLoading] = useState(false);

  const uid = auth.status === 'signedIn' ? (auth.user?.uid ?? null) : null;
  const hydrated = calendarReady && remindersReady;

  // Nobody signed in, or state that belongs to the account before this one:
  // show nothing until this account's own fetch lands.
  const visible = uid && remote.uid === uid ? remote : EMPTY;

  // The uploader and the poller read the newest data through refs so they do
  // not re-subscribe on every calendar edit.
  const latest = useRef({ events, reminders, getIdToken: auth.getIdToken, connections: visible.connections, uid });
  useEffect(() => {
    latest.current = { events, reminders, getIdToken: auth.getIdToken, connections: visible.connections, uid };
  });
  const lastFingerprint = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    const who = latest.current.uid;
    const token = await latest.current.getIdToken();
    if (!token || !who) return;
    setLoading(true);
    try {
      const state = await fetchConnectState(token);
      setRemote({
        uid: who,
        proposals: state.proposals,
        connections: state.connections,
        activity: state.activity,
        sharedAt: state.sharedAt,
        identity: state.identity,
        devices: state.devices,
        gates: state.gates,
        requests: state.requests,
        shares: state.shares,
        contactsWanted: state.contactsWanted,
        notesWanted: state.notesWanted,
        allPaused: state.allPaused,
        plus: state.plus,
        weekly: state.weekly,
        directions: state.directions,
      });
    } catch {
      // Offline or the relay is down: keep whatever is on screen. The Settings
      // card says when the week was last shared, which is the honest signal.
    } finally {
      setLoading(false);
    }
  }, []);

  /** Share the week, but only when it differs from what the relay already has. */
  const share = useCallback(async (force = false) => {
    const who = latest.current.uid;
    const token = await latest.current.getIdToken();
    if (!token || !who) return;
    if (!(await getConsent()).skeyprCloud) return;
    const snapshot = buildSnapshot(latest.current.events, latest.current.reminders);
    const fingerprint = snapshotFingerprint(snapshot);
    if (!force && fingerprint === lastFingerprint.current) return;
    try {
      await uploadSnapshot(snapshot, token);
      lastFingerprint.current = fingerprint;
      setRemote((prev) => (prev.uid === who ? { ...prev, sharedAt: snapshot.capturedAt } : prev));
    } catch {
      // Leave the fingerprint alone so the next change tries again.
    }
  }, []);

  // Whoever is signed in now has not shared anything from this session yet, so
  // the first change after a sign-in or a sign-out always uploads.
  useEffect(() => {
    lastFingerprint.current = null;
  }, [uid]);

  // First look after sign-in.
  useEffect(() => {
    if (!uid) return;
    void refresh();
  }, [uid, refresh]);

  // Share on change, debounced. Only worth doing once an assistant exists.
  useEffect(() => {
    if (!uid || !hydrated || visible.connections.length === 0) return;
    const timer = setTimeout(() => void share(), UPLOAD_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [uid, hydrated, visible.connections.length, events, reminders, share]);

  // A newly connected assistant has nothing to read. The relay drops the week
  // when the last assistant is disconnected, so the fingerprint guard would
  // otherwise skip the upload — the phone's calendar has not changed, but the
  // relay's copy of it is gone. A connection appearing forces one share.
  const knownConnections = useRef(0);
  useEffect(() => {
    const count = visible.connections.length;
    const grew = count > knownConnections.current;
    knownConnections.current = count;
    if (grew && uid && hydrated) void share(true);
  }, [uid, hydrated, visible.connections.length, share]);

  // Coming back to the app is when a suggestion made elsewhere should appear.
  useEffect(() => {
    if (!uid) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      void refresh();
      if (latest.current.connections.length > 0) void share();
    });
    const poll = setInterval(() => {
      if (latest.current.connections.length > 0) void refresh();
    }, POLL_MS);
    return () => {
      sub.remove();
      clearInterval(poll);
    };
  }, [uid, refresh, share]);

  const resolve = useCallback(async (id: string, outcome: 'applied' | 'dismissed', objectId?: string) => {
    // The card leaves the screen on the person's tap, not on the round trip.
    setRemote((prev) => ({ ...prev, proposals: prev.proposals.filter((p) => p.id !== id) }));
    void noteOutcome(id, outcome);
    const token = await latest.current.getIdToken();
    if (!token) return;
    try {
      await resolveProposal(id, outcome, token, objectId);
    } catch {
      // The decision stands locally; the relay learns it on the next refresh.
    }
  }, []);

  const disconnect = useCallback(
    async (family: string) => {
      setRemote((prev) => ({
        ...prev,
        connections: prev.connections.filter((c) => c.family !== family),
        proposals: prev.proposals.filter((p) => p.connection.family !== family),
      }));
      const token = await latest.current.getIdToken();
      if (!token) return;
      try {
        await disconnectAssistant(family, token);
      } finally {
        await refresh();
      }
    },
    [refresh],
  );

  const setPaused = useCallback(
    async (family: string, paused: boolean) => {
      // The switch moves on the tap; the relay's answer settles it on refresh.
      setRemote((prev) => ({ ...prev, connections: prev.connections.map((c) => (c.family === family ? { ...c, paused } : c)) }));
      const token = await latest.current.getIdToken();
      if (!token) return;
      try {
        await updateConnection(family, { paused }, token);
      } finally {
        await refresh();
      }
    },
    [refresh],
  );

  const setAllowed = useCallback(
    async (family: string, allowed: Allowed, stepUpId?: string): Promise<UpdateOutcome> => {
      const token = await latest.current.getIdToken();
      if (!token) return { ok: false, reason: 'not_found' };
      const outcome = await updateConnection(family, { allowed, ...(stepUpId ? { stepUpId } : {}) }, token);
      await refresh();
      return outcome;
    },
    [refresh],
  );

  const setLevel = useCallback(
    async (family: string, resource: Resource, level: Level, stepUpId?: string): Promise<UpdateOutcome> => {
      const token = await latest.current.getIdToken();
      if (!token) return { ok: false, reason: 'not_found' };
      const outcome = await updateConnection(family, { allowed: { [resource]: level }, ...(stepUpId ? { stepUpId } : {}) }, token);
      await refresh();
      return outcome;
    },
    [refresh],
  );

  // The people, shared the way the week is: only while some assistant may
  // see them, only when they changed, debounced, consent re-checked at the
  // send. The bridge inside OutreachProvider hands them in.
  const pendingContacts = useRef<ContactsShare | null>(null);
  const lastContactsFingerprint = useRef<string | null>(null);
  const contactsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushContacts = useCallback(async () => {
    const share = pendingContacts.current;
    const who = latest.current.uid;
    const token = await latest.current.getIdToken();
    if (!share || !token || !who) return;
    if (!(await getConsent()).skeyprCloud) return;
    const fingerprint = contactsFingerprint(share);
    if (fingerprint === lastContactsFingerprint.current) return;
    try {
      const result = await uploadContacts(share, token);
      if (result !== 'not_wanted') {
        lastContactsFingerprint.current = fingerprint;
        setRemote((prev) => (prev.uid === who ? { ...prev, shares: { ...prev.shares, contacts: { uploadedAt: share.uploadedAt, count: result.count } } } : prev));
      }
    } catch {
      // Leave the fingerprint alone so the next change tries again.
    }
  }, []);
  const shareContacts = useCallback(
    (share: ContactsShare) => {
      pendingContacts.current = share;
      if (!latest.current.uid) return;
      if (contactsTimer.current) clearTimeout(contactsTimer.current);
      contactsTimer.current = setTimeout(() => void flushContacts(), UPLOAD_DEBOUNCE_MS);
    },
    [flushContacts],
  );
  // Whoever is signed in now has shared nothing from this session yet.
  useEffect(() => {
    lastContactsFingerprint.current = null;
  }, [uid]);
  // The moment an assistant gains the right to see contacts, the relay has
  // no copy: share what the bridge last handed in.
  const wantedBefore = useRef(false);
  useEffect(() => {
    const wanted = visible.contactsWanted;
    if (wanted && !wantedBefore.current) {
      lastContactsFingerprint.current = null;
      void flushContacts();
    }
    wantedBefore.current = wanted;
  }, [visible.contactsWanted, flushContacts]);

  // Call notes, shared the same way but on a longer leash: a note being typed
  // changes every few seconds for the length of a call, and the upload is the
  // whole set. Twenty seconds after the last change is soon enough for an
  // assistant and spares the radio.
  const pendingNotes = useRef<NotesShare | null>(null);
  const lastNotesFingerprint = useRef<string | null>(null);
  const notesTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushNotes = useCallback(async () => {
    const share = pendingNotes.current;
    const who = latest.current.uid;
    const token = await latest.current.getIdToken();
    if (!share || !token || !who) return;
    if (!(await getConsent()).skeyprCloud) return;
    const fingerprint = notesFingerprint(share);
    if (fingerprint === lastNotesFingerprint.current) return;
    try {
      const result = await uploadNotes(share, token);
      if (result !== 'not_wanted') {
        lastNotesFingerprint.current = fingerprint;
        setRemote((prev) => (prev.uid === who ? { ...prev, shares: { ...prev.shares, notes: { uploadedAt: share.uploadedAt, count: result.count } } } : prev));
      }
    } catch {
      // Leave the fingerprint alone so the next change tries again.
    }
  }, []);
  const shareNotes = useCallback(
    (share: NotesShare) => {
      const first = pendingNotes.current === null;
      pendingNotes.current = share;
      if (!latest.current.uid) return;
      if (notesTimer.current) clearTimeout(notesTimer.current);
      // The first hand-in after notes became wanted goes at once: the relay holds nothing yet.
      notesTimer.current = setTimeout(() => void flushNotes(), first ? UPLOAD_DEBOUNCE_MS : NOTES_UPLOAD_DEBOUNCE_MS);
    },
    [flushNotes],
  );
  useEffect(() => {
    lastNotesFingerprint.current = null;
    pendingNotes.current = null;
  }, [uid]);
  // No assistant may read notes any more: forget what was staged, so nothing
  // lingers in memory to be sent by a stray timer.
  useEffect(() => {
    if (visible.notesWanted) return;
    pendingNotes.current = null;
    lastNotesFingerprint.current = null;
    if (notesTimer.current) clearTimeout(notesTimer.current);
  }, [visible.notesWanted]);

  /** A plain control: send the patch, refresh, say whether the relay took it. */
  const control = useCallback(
    async (family: string, patch: Parameters<typeof updateConnection>[1]): Promise<boolean> => {
      const token = await latest.current.getIdToken();
      if (!token) return false;
      try {
        const outcome = await updateConnection(family, patch, token);
        return outcome.ok;
      } catch {
        return false;
      } finally {
        await refresh();
      }
    },
    [refresh],
  );
  const renew = useCallback((family: string) => control(family, { renew: true }), [control]);
  const setBudget = useCallback((family: string, dailyBudget: DailyBudget) => control(family, { dailyBudget }), [control]);
  const setQuietHours = useCallback((family: string, quietHours: QuietHours | null) => control(family, { quietHours }), [control]);
  const setVerifiedOnly = useCallback((family: string, verifiedOnly: boolean) => control(family, { verifiedOnly }), [control]);

  const pauseEvery = useCallback(
    async (on: boolean) => {
      setRemote((prev) => ({ ...prev, allPaused: on ? Date.now() : null }));
      const token = await latest.current.getIdToken();
      if (!token) return false;
      try {
        return await pauseAll(on, token);
      } catch {
        return false;
      } finally {
        await refresh();
      }
    },
    [refresh],
  );

  const disconnectEvery = useCallback(async () => {
    const token = await latest.current.getIdToken();
    if (!token) return 0;
    try {
      const n = await disconnectAll(token);
      setRemote((prev) => ({ ...prev, connections: [], proposals: [] }));
      lastFingerprint.current = null;
      lastContactsFingerprint.current = null;
      lastNotesFingerprint.current = null;
      pendingNotes.current = null;
      return n;
    } catch {
      return 0;
    } finally {
      await refresh();
    }
  }, [refresh]);

  const exportLog = useCallback(async () => {
    const token = await latest.current.getIdToken();
    if (!token || !documentDirectory) return false;
    try {
      const { text, filename } = await fetchExport(token);
      const uri = `${documentDirectory}${filename}`;
      await writeAsStringAsync(uri, text);
      const result = await Share.share({ url: uri, title: 'Skeypr assistants' });
      return result.action !== Share.dismissedAction;
    } catch {
      return false;
    }
  }, []);

  const stopSharing = useCallback(async () => {
    const token = await latest.current.getIdToken();
    if (!token) return;
    try {
      await stopSharingContacts(token);
    } finally {
      lastContactsFingerprint.current = null;
      await refresh();
    }
  }, [refresh]);

  // The directions the Skeypr agent writes for the assistants. The relay is
  // the record; the screen re-reads it rather than guessing.
  const setDirections = useCallback(
    async (text: string) => {
      const token = await latest.current.getIdToken();
      if (!token) return false;
      try {
        const ok = await updateDirections(text, token);
        if (ok) await refresh();
        return ok;
      } catch {
        return false;
      }
    },
    [refresh],
  );

  const stopNotes = useCallback(async () => {
    const token = await latest.current.getIdToken();
    if (!token) return;
    try {
      await stopSharingNotes(token);
    } finally {
      lastNotesFingerprint.current = null;
      pendingNotes.current = null;
      await refresh();
    }
  }, [refresh]);

  // This phone registers its key with the relay once per sign-in. The first
  // phone of an account is trusted on first use; a later one waits its day.
  const [thisDeviceId, setThisDeviceId] = useState<string | null>(null);
  const registeredFor = useRef<string | null>(null);
  useEffect(() => {
    if (!uid || registeredFor.current === uid) return;
    registeredFor.current = uid;
    void (async () => {
      const token = await latest.current.getIdToken();
      if (!token) return;
      try {
        const key = await loadOrCreateOwnerKey();
        const device = await registerDevice({ ...key, name: deviceName() }, await signDeviceProof('register', uid), token);
        setThisDeviceId(device.deviceId);
        await refresh();
      } catch {
        // Offline, or the relay is down: the next sign-in tries again, and
        // every approval attempt says plainly that this phone is not registered.
        registeredFor.current = null;
      }
    })();
  }, [uid, refresh]);

  const lastPushToken = useRef<string | null>(null);
  const enablePush = useCallback(async (): Promise<boolean> => {
    const who = latest.current.uid;
    const token = await latest.current.getIdToken();
    if (!who || !token) return false;
    const pushToken = await expoPushToken();
    if (!pushToken) return false;
    if (pushToken === lastPushToken.current) return true;
    try {
      const ok = await registerPush(pushToken, await signDeviceProof('push', who), token);
      if (ok) lastPushToken.current = pushToken;
      return ok;
    } catch {
      return false;
    }
  }, []);
  // A phone that has permission already re-registers quietly on sign-in; one
  // that has not is asked from the Connect tab, where it makes sense.
  useEffect(() => {
    lastPushToken.current = null;
    if (!uid || !thisDeviceId) return;
    void enablePush();
  }, [uid, thisDeviceId, enablePush]);

  /** Wait on one AG9 session: open the URL once, then poll until it settles or the clock runs out. */
  const waitFor = useCallback(async (url: string | null, check: () => Promise<string>, settled: string[], fallbackUrl: string | null = null): Promise<string> => {
    // The Very app link first; when nothing on this phone opens it, the page
    // another phone can scan.
    if (url) {
      try {
        await palmTiming.openUrl(url);
      } catch {
        if (fallbackUrl) await palmTiming.openUrl(fallbackUrl).catch(() => undefined);
      }
    }
    const until = Date.now() + palmTiming.waitMs;
    while (Date.now() < until) {
      await sleep(palmTiming.pollMs);
      let status: string;
      try {
        status = await check();
      } catch {
        continue; // offline for a moment; the scan is happening elsewhere
      }
      if (settled.includes(status)) return status;
    }
    return 'timeout';
  }, []);

  const approve = useCallback(
    async (kind: StepUpKind, target: { family?: string; subject?: string }): Promise<ApproveOutcome> => {
      const token = await latest.current.getIdToken();
      if (!token) return { status: 'unavailable' };
      let stepUp: StepUpSummary;
      try {
        stepUp = await startStepUp(kind, target, token);
      } catch (e) {
        return { status: e instanceof NoDeviceError ? 'no_device' : 'unavailable' };
      }
      // Face ID, naming the action. Cancel is a decision: nothing is signed.
      const proof = await requireBiometric(stepUp.description);
      if (proof === 'cancelled' || proof === 'unavailable') return { status: proof };
      let signed: StepUpSummary;
      try {
        // With the palm on, KYA wants this phone's proof over the approval
        // message and the action token it will judge, both after Face ID.
        const palm =
          stepUp.palmRequired && stepUp.palm
            ? {
                signature: (await signPalmApproval(stepUp.palm.message, proof)).signature,
                actionToken: await signKyaAction({ audience: stepUp.palm.audience ?? '', actionHash: stepUp.actionHash, kind }, proof),
              }
            : undefined;
        signed = await approveStepUp(stepUp.id, { ...(await signApproval(stepUp, proof)), ...(palm ? { palm } : {}) }, token);
      } catch (e) {
        return { status: String(e).includes('device_not_active') || String(e).includes('unknown_device') ? 'no_device' : 'unavailable' };
      }
      if (signed.status === 'approved' || signed.status === 'spent') return { status: 'approved', id: stepUp.id };
      if (signed.status === 'expired' || signed.status === 'failed') return { status: signed.status };
      if (!signed.palmRequired) return { status: 'failed' };
      // The palm, on top: open the Very app and wait for the approval to land.
      const status = await waitFor(signed.verificationUrl ?? stepUp.verificationUrl, async () => (await pollStepUp(stepUp.id, (await latest.current.getIdToken()) ?? token)).status, ['approved', 'expired', 'failed']);
      if (status === 'approved') return { status: 'approved', id: stepUp.id };
      return { status: status === 'expired' || status === 'failed' ? status : 'timeout' };
    },
    [waitFor],
  );

  /** Run a gated setting change: try, and if the relay wants an approval, get one and try again. */
  const gated = useCallback(
    async (attempt: (stepUpId?: string) => Promise<{ ok: true } | ApprovalRequired | { ok: false; reason: string }>): Promise<GatedOutcome> => {
      const first = await attempt();
      if (first.ok) return 'done';
      if (first.reason !== 'approval_required') return 'failed';
      const need = first as ApprovalRequired;
      const got = await approve(need.kind, { ...(need.family ? { family: need.family } : {}), ...(need.subject ? { subject: need.subject } : {}) });
      if (got.status !== 'approved') return got.status;
      const second = await attempt(got.id);
      return second.ok ? 'done' : 'failed';
    },
    [approve],
  );

  const confirmDelete = useCallback(
    async (proposal: Proposal): Promise<GatedOutcome> => {
      const token = await latest.current.getIdToken();
      if (!token) return 'unavailable';
      const outcome = await gated(async (stepUpId) => {
        try {
          return await resolveProposal(proposal.id, 'applied', token, undefined, undefined, stepUpId);
        } catch {
          return { ok: false, reason: 'unavailable' };
        }
      });
      if (outcome === 'done') {
        setRemote((prev) => ({ ...prev, proposals: prev.proposals.filter((p) => p.id !== proposal.id) }));
        void noteOutcome(proposal.id, 'applied');
      }
      return outcome;
    },
    [gated],
  );

  const approveRequest = useCallback(
    async (id: string): Promise<GatedOutcome | 'gone'> => {
      const token = await latest.current.getIdToken();
      if (!token) return 'unavailable';
      const got = await approve('connect', { subject: id });
      if (got.status !== 'approved') return got.status;
      let result: Awaited<ReturnType<typeof approveConnectRequest>>;
      try {
        result = await approveConnectRequest(id, got.id, token);
      } catch {
        return 'unavailable';
      }
      await refresh();
      if (result.ok) return 'done';
      return result.reason === 'gone' ? 'gone' : 'failed';
    },
    [approve, refresh],
  );

  const denyRequest = useCallback(
    async (id: string) => {
      const who = latest.current.uid;
      const token = await latest.current.getIdToken();
      if (!token || !who) return;
      // The card leaves on the tap; a no is never an error.
      setRemote((prev) => ({ ...prev, requests: prev.requests.filter((r) => r.id !== id) }));
      await denyConnectRequest(id, await signDeviceProof('deny-connect', who), token).catch(() => false);
      await refresh();
    },
    [refresh],
  );

  const activityFor = useCallback(async (family: string) => {
    const token = await latest.current.getIdToken();
    if (!token) return [];
    try {
      return await fetchConnectionActivity(family, token);
    } catch {
      return [];
    }
  }, []);

  const setGate = useCallback(
    async (gate: keyof Gates, on: boolean): Promise<GatedOutcome> => {
      const token = await latest.current.getIdToken();
      if (!token) return 'unavailable';
      const outcome = await gated(async (stepUpId) => {
        try {
          const r = await setGates({ [gate]: on, ...(stepUpId ? { stepUpId } : {}) }, token);
          return r.ok ? { ok: true } : r;
        } catch {
          return { ok: false, reason: 'unavailable' };
        }
      });
      await refresh();
      return outcome;
    },
    [gated, refresh],
  );

  const approvePhone = useCallback(
    async (deviceId: string): Promise<GatedOutcome> => {
      const token = await latest.current.getIdToken();
      if (!token) return 'unavailable';
      const got = await approve('device', { subject: deviceId });
      if (got.status !== 'approved') return got.status;
      const ok = await approveDevice(deviceId, got.id, token).catch(() => false);
      await refresh();
      return ok ? 'done' : 'failed';
    },
    [approve, refresh],
  );

  const denyPhone = useCallback(
    async (deviceId: string) => {
      const token = await latest.current.getIdToken();
      const who = latest.current.uid;
      if (!token || !who) return;
      await denyDevice(deviceId, await signDeviceProof('deny-device', who), token).catch(() => false);
      await refresh();
    },
    [refresh],
  );

  const removePhone = useCallback(
    async (deviceId: string): Promise<GatedOutcome> => {
      const token = await latest.current.getIdToken();
      if (!token) return 'unavailable';
      const got = await approve('device', { subject: `remove:${deviceId}` });
      if (got.status !== 'approved') return got.status;
      const ok = await removeDevice(deviceId, got.id, token).catch(() => false);
      if (ok && deviceId === thisDeviceId) {
        await forgetOwnerKey();
        setThisDeviceId(null);
        registeredFor.current = null;
      }
      await refresh();
      return ok ? 'done' : 'failed';
    },
    [approve, refresh, thisDeviceId],
  );

  const bindPalm = useCallback(async () => {
    const token = await latest.current.getIdToken();
    if (!token) return 'unavailable' as const;
    let opened: { registrationUrl: string | null; qrUrl: string | null };
    try {
      await loadOrCreateOwnerKey();
      opened = await startPalmBinding(await signRegistration(), token);
    } catch {
      return 'unavailable' as const;
    }
    const status = await waitFor(
      opened.registrationUrl,
      async () => (await fetchPalmBinding((await latest.current.getIdToken()) ?? token))?.status ?? 'pending',
      ['verified', 'expired', 'failed'],
      opened.qrUrl,
    );
    await refresh();
    return status === 'verified' || status === 'expired' || status === 'failed' ? status : ('pending' as const);
  }, [refresh, waitFor]);

  const removePalm = useCallback(async (): Promise<GatedOutcome | 'scheduled'> => {
    const token = await latest.current.getIdToken();
    if (!token) return 'unavailable';
    let outcome: GatedOutcome | 'scheduled' = await gated(async (stepUpId) => {
      try {
        const r = await removePalmBinding(token, stepUpId ? { stepUpId } : {});
        return r.ok ? { ok: true } : r;
      } catch {
        return { ok: false, reason: 'unavailable' };
      }
    });
    // VeryAI unreachable: the relay offers the slow, visible, cancellable path.
    if (outcome === 'unavailable') {
      const scheduled = await removePalmBinding(token, { schedule: true }).catch(() => null);
      if (scheduled && scheduled.ok) outcome = 'scheduled';
    }
    await refresh();
    return outcome;
  }, [gated, refresh]);

  const cancelRemoval = useCallback(async () => {
    const token = await latest.current.getIdToken();
    const who = latest.current.uid;
    if (!token || !who) return;
    await cancelPalmRemoval(await signDeviceProof('cancel-removal', who), token).catch(() => false);
    await refresh();
  }, [refresh]);

  const setPalmFor = useCallback(
    async (palmFor: Partial<OwnerIdentitySummary['palmFor']>): Promise<GatedOutcome> => {
      const token = await latest.current.getIdToken();
      if (!token) return 'unavailable';
      const outcome = await gated(async (stepUpId) => {
        try {
          const r = await setPalmPolicy(palmFor, token, stepUpId);
          return r.ok ? { ok: true } : r;
        } catch {
          return { ok: false, reason: 'unavailable' };
        }
      });
      await refresh();
      return outcome;
    },
    [gated, refresh],
  );

  // Account deletion already purges the relay through DELETE /me; this clears
  // what is on screen so nothing lingers after it.
  useEffect(
    () =>
      registerAccountPurge(async () => {
        setRemote(EMPTY);
        lastFingerprint.current = null;
      }),
    [],
  );

  // Every suggestion that reaches the phone goes in the messages feed once (src/lib/agentLog.ts).
  useEffect(() => {
    if (visible.proposals.length > 0) void noteProposals(visible.proposals);
  }, [visible.proposals]);

  const value = useMemo<ConnectContextType>(
    () => ({
      proposals: visible.proposals,
      connections: visible.connections,
      activity: visible.activity,
      sharedAt: visible.sharedAt,
      identity: visible.identity,
      devices: visible.devices,
      thisDeviceId,
      gates: visible.gates,
      requests: visible.requests,
      shares: visible.shares,
      contactsWanted: visible.contactsWanted,
      notesWanted: visible.notesWanted,
      shareNotes,
      stopSharingNotes: stopNotes,
      allPaused: visible.allPaused,
      plus: visible.plus,
      weekly: visible.weekly,
      directions: visible.directions,
      setDirections,
      renew,
      setBudget,
      setQuietHours,
      setVerifiedOnly,
      pauseAll: pauseEvery,
      disconnectAll: disconnectEvery,
      exportLog,
      shareContacts,
      stopSharingContacts: stopSharing,
      loading,
      refresh,
      resolve,
      confirmDelete,
      approveRequest,
      denyRequest,
      disconnect,
      setPaused,
      setAllowed,
      setLevel,
      approve,
      activityFor,
      setGate,
      approvePhone,
      denyPhone,
      removePhone,
      enablePush,
      bindPalm,
      removePalm,
      cancelPalmRemoval: cancelRemoval,
      setPalmFor,
    }),
    [visible, thisDeviceId, loading, refresh, resolve, confirmDelete, approveRequest, denyRequest, disconnect, setPaused, setAllowed, setLevel, renew, setBudget, setQuietHours, setVerifiedOnly, pauseEvery, disconnectEvery, exportLog, shareContacts, stopSharing, shareNotes, stopNotes, approve, activityFor, setGate, approvePhone, denyPhone, removePhone, enablePush, bindPalm, removePalm, cancelRemoval, setPalmFor],
  );

  return <ConnectContext.Provider value={value}>{children}</ConnectContext.Provider>;
}

export function useConnect(): ConnectContextType {
  const ctx = useContext(ConnectContext);
  if (!ctx) throw new Error('useConnect must be used within a ConnectProvider');
  return ctx;
}
