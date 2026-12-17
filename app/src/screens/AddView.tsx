import {
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
} from 'expo-audio';
import * as DocumentPicker from 'expo-document-picker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ScrollViewInstance,
  type ViewInstance,
} from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { AGENT_COMPOSER_MAX, buildAgentSystem, runAgent, type AgentAction, type AgentCall } from '@/ai/agent';
import { type CaptureIntent, type Detected, type RecurrenceType } from '@/ai/classify';
import { CloudPausedError, CloudQuotaError } from '@/ai/cloudCapture';
import { BYO_TOKEN, aiToken } from '@/ai/byoKey';
import { getConsent } from '@/ai/privacy';
import { takeQueuedSend } from '@/ai/agentHandoff';
import { useAgentExecutor, type CallSummary } from '@/ai/useAgent';
import { logAgentEvent } from '@/lib/agentLog';
import { useTimeProfileSummary } from '@/lib/timeProfile';
import { useSharedText } from '@/ai/useSharedText';
import { isEditRequest } from '@/ai/shorthand';
import { classifyForAdd, classifyForVoice, toCaptureIntent, type PolicyContext, type PolicyNotice } from '@/ai/classifyPolicy';
import { WHISPER_RECORDING } from '@/ai/recording';
import { useCaptureSaver, useSessionVoiceCommands, type CaptureAudio, type ChangeIntent, type SavedCapture } from '@/ai/useCapture';
import { CONTACT_COLOR, useSaveNetworkingContact } from '@/components/outreach/useSaveNetworkingContact';
import { useWhisperModel } from '@/ai/useWhisperModel';
import { transcribeAudio } from '@/ai/whisper';
import { VoiceNotePlayer } from '@/components/VoiceNotePlayer';
import { Screen, ScreenTitle } from '@/components/Screen';
import { SoundWave } from '@/components/SoundWave';
import { useKeyboardLift } from '@/components/useKeyboardLift';
import { groupByAssistant, type Proposal } from '@/ai/proposalSchema';
import { recordCapture } from '@/services/captureTrace';
import { extractContacts, toParsedContact, ExtractConsentError, ExtractQuotaError, type ExtractedContact, type PickedFile } from '@/ai/extractContacts';
import { describeProposal, SuggestionGroup } from '@/components/add/SuggestionCards';
import { ContactScanCard } from '@/components/add/ContactScanCard';
import { monthShort, type Language, type TransKey } from '@/lib/translations';
import { intervalOccurrenceCount, scheduleEventReminder, scheduleReminderNotification } from '@/services/notifications';
import { useAuth } from '@/state/AuthContext';
import { useCalendar } from '@/state/CalendarContext';
import { useConnect } from '@/state/ConnectContext';
import { useEntitlement } from '@/state/EntitlementContext';
import { useLanguage } from '@/state/LanguageContext';
import { useOutreach } from '@/state/OutreachContext';
import { useProfile } from '@/state/ProfileContext';
import { useRamble } from '@/state/RambleContext';
import { useReminders } from '@/state/RemindersContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/** One line of the confirm card per kind of call the agent waits on. */
const CONFIRM_LINE: Record<CallSummary['kind'], TransKey> = {
  remove: 'add.confirmRemove',
  change: 'add.confirmChange',
  brief: 'add.confirmBrief',
  disconnect: 'add.confirmDisconnect',
  schedule: 'add.confirmSchedule',
};

// Flattened, easily-editable preview row (covers all four item types).
type Preview = {
  id: string;
  include: boolean;
  type: Detected['type'];
  title: string;
  content: string;
  date: string; // yyyy-mm-dd
  startTime: number; // event, decimal hour
  duration: number; // event, hours
  time: string; // reminder, HH:mm
  recurrence: RecurrenceType; // reminder repeat cadence
  customInterval?: number; // "every 5 minutes" → 5
  customUnit?: 'minutes' | 'hours' | 'days' | 'weeks' | 'months';
  until?: string; // ISO datetime the repeat stops
  weekdays?: number[]; // 0=Sun…6=Sat for a multi-day weekly repeat
  tone?: 'alarm'; // reminder alarm tone (from "set an alarm…")
  company: string; // contact
  phone: string; // contact
  email: string; // contact
};

// One bubble in the conversation. Skeypr bubbles may carry detected items the
// user can tweak inline before confirming.
type ChatMsg = {
  id: string;
  role: 'user' | 'skeypr';
  text?: string;
  items?: Preview[];
  /** Contacts read from attachments, shown for a yes/no before anything is saved. */
  contacts?: ExtractedContact[];
  /** The contacts came from typed text, not from a file. */
  typed?: boolean;
  /** The contact list the entry named ("put them in my Miami list"); the scan list when absent. */
  listName?: string;
  /** Set once this bubble's items were saved (or dismissed) — hides the actions. */
  resolved?: boolean;
  /** What the agent did on the phone for this reply, each with its Undo while it has one. */
  actions?: (AgentAction & { undone?: boolean })[];
  /** What the agent wants to do, in words, held until the person taps. */
  confirm?: string[];
};

let _seq = 0;
const nextId = () => `p${Date.now()}_${_seq++}`;

function toPreview(d: Detected): Preview {
  const base = {
    id: nextId(), include: true, content: '', title: '', date: '', startTime: 9, duration: 1, time: '09:00',
    recurrence: 'once' as RecurrenceType, company: '', phone: '', email: '',
  };
  if (d.type === 'event') {
    return { ...base, type: 'event', title: d.title, date: d.date, startTime: d.startTime, duration: d.duration, weekdays: d.weekdays };
  }
  if (d.type === 'reminder') {
    return {
      ...base,
      type: 'reminder',
      title: d.title,
      date: d.date,
      time: d.time,
      recurrence: d.recurrence ?? 'once',
      customInterval: d.customInterval,
      customUnit: d.customUnit,
      until: clampSeriesUntil(d),
      weekdays: d.weekdays,
      tone: d.tone,
    };
  }
  // A task has no time of its own. Reminders are this app's to-do surface —
  // they already carry `completed` — so a task lands there rather than in the
  // journal, which is where it used to go.
  if (d.type === 'task') return { ...base, type: 'task', title: d.title, date: d.date ?? '' };
  if (d.type === 'contact') {
    return { ...base, type: 'contact', title: d.name, company: d.company ?? '', phone: d.phone ?? '', email: d.email ?? '', content: d.note ?? '' };
  }
  return { ...base, type: 'ramble', content: d.content };
}

/** Cadences the preview pill cycles through (custom stays an edit-sheet affair). */
const RECURRENCE_CYCLE: RecurrenceType[] = ['once', 'daily', 'weekly', 'monthly', 'yearly'];
const RECURRENCE_LABEL_KEY: Record<string, TransKey> = {
  once: 'recurrence.once',
  daily: 'recurrence.daily',
  weekly: 'recurrence.weekly',
  'bi-weekly': 'recurrence.biWeekly',
  monthly: 'recurrence.monthly',
  quarterly: 'recurrence.quarterly',
  'semi-annually': 'recurrence.semiAnnually',
  yearly: 'recurrence.yearly',
  custom: 'recurrence.custom',
};

function parseISODate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y || 2026, (m ?? 1) - 1, d ?? 1);
}
/** Today, local, as yyyy-mm-dd — the floor for a task with no date of its own. */
function todayISO(): string {
  return toISODate(new Date());
}
function toISODate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function fmtDay(iso: string, lang: Language): string {
  const d = parseISODate(iso);
  return `${monthShort(lang, d.getMonth())} ${d.getDate()}`;
}
function fmtHour(h: number): string {
  const hh = Math.floor(h);
  const mm = Math.round((h - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
function hhmmToHour(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return (h || 0) + (m || 0) / 60;
}
const clampHour = (v: number) => Math.min(23.5, Math.max(0, v));
const clampDur = (v: number) => Math.min(24, Math.max(0.5, v));

/** Past this many fires the Add tab asks before scheduling. */
const CONFIRM_FIRES_ABOVE = 20;
/** A sub-hourly series never runs longer than a day from its start. */
const MAX_SUBHOURLY_SPAN_MS = 24 * 3_600_000;

/** Local Date of a reminder-shaped item's first fire (its date + HH:mm). */
function seriesStartOf(item: { date: string; time: string }): Date {
  const d = parseISODate(item.date);
  const [h, m] = item.time.split(':').map(Number);
  d.setHours(h || 0, m || 0, 0, 0);
  return d;
}

/** Interval cadence in minutes, or null when the item is not a fan-out series. */
function seriesMinutes(item: { customInterval?: number; customUnit?: string }): number | null {
  if (!item.customInterval || (item.customUnit !== 'minutes' && item.customUnit !== 'hours')) return null;
  return item.customInterval * (item.customUnit === 'hours' ? 60 : 1);
}

/** Fires still ahead for an interval item — what the chip says and what gets scheduled. */
function seriesFireCount(item: Preview, now: Date = new Date()): number | null {
  const minutes = seriesMinutes(item);
  if (minutes === null) return null;
  return intervalOccurrenceCount(seriesStartOf(item), minutes, item.until ? new Date(item.until) : null, now);
}

/** The parser's `until`, capped to a day for sub-hourly cadences so a bad read cannot book 300 alerts. */
function clampSeriesUntil(d: Extract<Detected, { type: 'reminder' }>): string | undefined {
  if (!d.until || d.customUnit !== 'minutes') return d.until;
  const start = seriesStartOf(d).getTime();
  const until = new Date(d.until).getTime();
  if (Number.isNaN(until)) return undefined;
  return until - start > MAX_SUBHOURLY_SPAN_MS ? new Date(start + MAX_SUBHOURLY_SPAN_MS).toISOString() : d.until;
}

/** Move an item's `until` by `deltaMinutes`, never before the second fire nor past a day for sub-hourly cadences. */
function shiftUntil(item: Preview, deltaMinutes: number): string | undefined {
  const minutes = seriesMinutes(item);
  if (!item.until || minutes === null) return item.until;
  const start = seriesStartOf(item).getTime();
  const floor = start + minutes * 60_000;
  const ceiling = item.customUnit === 'minutes' ? start + MAX_SUBHOURLY_SPAN_MS : Number.POSITIVE_INFINITY;
  const next = new Date(item.until).getTime() + deltaMinutes * 60_000;
  return new Date(Math.min(ceiling, Math.max(floor, next))).toISOString();
}

function fmtUntil(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : fmtHour(d.getHours() + d.getMinutes() / 60);
}

const DAY_SHORT: Record<Language, string[]> = {
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  es: ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'],
};
function dayNames(lang: Language, days: number[]): string {
  return days.map((d) => DAY_SHORT[lang]?.[d] ?? DAY_SHORT.en[d]).join(' ');
}

/** The dates in the seven days from `fromISO` whose weekday is in the set — one event each. */
function weekdayDates(fromISO: string, weekdays: number[]): string[] {
  const start = parseISODate(fromISO);
  const out: string[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    if (weekdays.includes(d.getDay())) out.push(toISODate(d));
  }
  return out;
}

// Chip labels are translation keys, looked up at render time so the cards
// follow the active language. ("Ramble" is a product name — same in both.)
const TYPE_META: Record<Detected['type'], { labelKey: TransKey; color: string }> = {
  event: { labelKey: 'common.event', color: Palette.cyan },
  reminder: { labelKey: 'common.reminder', color: Palette.green },
  task: { labelKey: 'add.type.task', color: '#F5A623' },
  ramble: { labelKey: 'add.type.ramble', color: '#C8A2FF' },
  contact: { labelKey: 'add.type.contact', color: '#FFB86B' },
};

const KIND_META: Record<CaptureIntent['kind'], { labelKey: TransKey; color: string }> = {
  event: { labelKey: 'common.event', color: Palette.cyan },
  reminder: { labelKey: 'common.reminder', color: Palette.green },
  task: { labelKey: 'add.type.task', color: '#FFD700' },
  // Same chip colour as the typed path's Contact card — one verb, one colour,
  // whether it was spoken or written.
  contact: { labelKey: 'add.type.contact', color: CONTACT_COLOR },
  note: { labelKey: 'add.type.note', color: '#C8A2FF' },
};

function Stepper({ label, value, onDec, onInc }: { label: string; value: string; onDec: () => void; onInc: () => void }) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View style={styles.stepper}>
        <Pressable onPress={onDec} hitSlop={8}><Text style={styles.stepBtn}>−</Text></Pressable>
        <Text style={styles.stepVal}>{value}</Text>
        <Pressable onPress={onInc} hitSlop={8}><Text style={styles.stepBtn}>+</Text></Pressable>
      </View>
    </View>
  );
}

/**
 * `header` is the sheet's own chrome (src/app/add.tsx passes a SheetHeader with
 * a close). As a sheet there is no tab bar below, so the composer rests just
 * above the home indicator instead of 48 pt above the bar.
 */
export function AddView({ header }: { header?: React.ReactNode } = {}) {
  const sheet = header !== undefined;
  const insets = useSafeAreaInsets();
  const restingGap = sheet ? Math.max(insets.bottom, 12) + 8 : 48;
  const { addEvent, updateEvent, elements } = useCalendar();
  const timeType = useTimeProfileSummary();
  const { addReminder, updateReminder } = useReminders();
  const { addNote } = useRamble();
  const { saveCapture, undoCapture, saveAsNote, applyChange } = useCaptureSaver();
  const saveNetworkingContact = useSaveNetworkingContact();
  const trySessionCommand = useSessionVoiceCommands();
  const agent = useAgentExecutor();
  const { lang, locale, t } = useLanguage();
  const auth = useAuth();
  const entitlement = useEntitlement();
  const connect = useConnect();
  const outreach = useOutreach();
  const { username } = useProfile();
  // What the last cloud attempt wanted the user to know (quota, paused, offline).
  const [aiNotice, setAiNotice] = useState<PolicyNotice>(null);
  // Metering feeds the recording waveform (SoundWave) — it does not affect the audio file.
  const recorder = useAudioRecorder({ ...WHISPER_RECORDING, isMeteringEnabled: true });
  // First recording on a fresh install pulls ~190 MB; percent drives the label.
  const { ensureModel, percent: modelPercent } = useWhisperModel();

  // A short, personal opener: "What's up, <name>." when they told us a name at
  // onboarding, plain "What's up." when they did not. Built once on mount.
  const [messages, setMessages] = useState<ChatMsg[]>(() => {
    const name = username.trim();
    const greeting = name ? t('add.greetingNamed').replace('{name}', name) : t('add.greeting');
    return [{ id: nextId(), role: 'skeypr', text: greeting }];
  });
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<null | 'detecting' | 'recording' | 'transcribing' | 'reading'>(null);
  const [error, setError] = useState('');
  // Files the person attached, waiting for a command. Cleared once read.
  const [attachments, setAttachments] = useState<PickedFile[]>([]);
  // Voice capture confirmation: what the mic just created, with its transcript so
  // Undo can drop the words back into the composer instead of losing them.
  const [captured, setCaptured] = useState<{ saved: SavedCapture; transcript: string } | null>(null);
  const scrollRef = useRef<ScrollViewInstance>(null);

  // The composer row is measured in window coordinates and lifted by exactly
  // its overlap with the keyboard (see useKeyboardLift for why not
  // KeyboardAvoidingView — on iOS 26 the row vanished behind the keyboard).
  const composerRowRef = useRef<ViewInstance>(null);
  const { lift, keyboardUp, onRowLayout } = useKeyboardLift(composerRowRef, 40, restingGap);

  const defaultEventColor = elements[0]?.color ?? Palette.greenDeep;

  const append = (msg: ChatMsg) => setMessages((prev) => [...prev, msg]);
  const scrollDown = () => setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 60);

  /** Who is asking, for the capture policy: token, tier, what is left today. */
  const policyContext = async (): Promise<PolicyContext> => {
    const token = await aiToken(auth.getIdToken);
    // A key holder pays Anthropic directly: no relay allowance applies.
    const byo = token === BYO_TOKEN;
    return {
      token,
      tier: byo ? 'plus' : (entitlement.me?.tier ?? 'free'),
      remaining: byo || !entitlement.me ? null : entitlement.me.usage.remaining,
    };
  };

  /** Fold a reply's allowance in and surface what the user needs to know. */
  const afterPolicy = (result: { allowance?: { tier: 'free' | 'plus'; used: number; limit: number; remaining: number; resetsAt: number }; notice: PolicyNotice }) => {
    if (result.allowance) entitlement.applyAllowance(result.allowance);
    setAiNotice(result.notice);
    if (result.notice?.kind === 'quota') {
      if (result.notice.allowance) entitlement.applyAllowance(result.notice.allowance);
      append({ id: nextId(), role: 'skeypr', text: t('ai.quotaRow') });
    }
  };

  // The composer's one line about Skeypr AI. Nothing when signed out: the
  // parser is the product then, and there is no state to explain.
  const aiFooter = (() => {
    if (auth.status !== 'signedIn') return '';
    if (aiNotice?.kind === 'paused') {
      const at = aiNotice.resetsAt ? new Date(aiNotice.resetsAt) : null;
      return t('ai.paused').replace('{time}', at ? fmtHour(at.getHours() + at.getMinutes() / 60) : '');
    }
    // The reason rides along (Eli, 2026-10-31, after "offline, quick parse" on a move): a
    // relay 400, a timeout and a dead network are three different fixes.
    if (aiNotice?.kind === 'offline') return aiNotice.detail ? `${t('ai.offline')} (${aiNotice.detail})` : t('ai.offline');
    const me = entitlement.me;
    if (!me) return '';
    // No daily count on show while Skeypr is free; only the last few, if anyone ever gets there.
    return me.usage.remaining < 20 ? t('ai.plusLeft').replace('{n}', String(me.usage.remaining)) : t('ai.plusOn');
  })();

  // Pick files to hand the agent: photos, screenshots, PDFs, vcards. The picker
  // copies them into the app's cache so the uris survive being read.
  const pickAttachments = async () => {
    if (busy) return;
    try {
      const res = await DocumentPicker.getDocumentAsync({
        multiple: true,
        copyToCacheDirectory: true,
        type: ['image/*', 'application/pdf', 'text/vcard', 'text/x-vcard', 'text/plain'],
      });
      if (res.canceled) return;
      const picked: PickedFile[] = res.assets.map((a) => ({
        uri: a.uri,
        name: a.name ?? 'file',
        mimeType: a.mimeType ?? 'application/octet-stream',
        ...(typeof a.size === 'number' ? { size: a.size } : {}),
      }));
      setAttachments((prev) => [...prev, ...picked].slice(0, 5));
    } catch {
      setError(t('add.error'));
    }
  };

  // Send with files attached: the agent reads them and proposes contacts, which
  // the person confirms before anything is saved.
  const sendWithAttachments = async (command: string) => {
    const files = attachments;
    setError('');
    setText('');
    setAttachments([]);
    append({ id: nextId(), role: 'user', text: command || t('add.attach') });
    scrollDown();
    setBusy('reading');
    try {
      const token = await aiToken(auth.getIdToken);
      if (!token) {
        append({ id: nextId(), role: 'skeypr', text: t('connect.signInFirst') });
        return;
      }
      const { contacts } = await extractContacts(files, command, token);
      append(
        contacts.length === 0
          ? { id: nextId(), role: 'skeypr', text: t('scan.none') }
          : { id: nextId(), role: 'skeypr', contacts },
      );
    } catch (e) {
      const msg =
        e instanceof ExtractConsentError || e instanceof ExtractQuotaError
          ? e.message
          : e instanceof Error && e.message
            ? e.message
            : t('add.error');
      append({ id: nextId(), role: 'skeypr', text: msg });
    } finally {
      setBusy(null);
      scrollDown();
    }
  };

  /** The agent answers when the person is signed in and said yes to Skeypr AI. */
  const agentReady = async (): Promise<boolean> => auth.status === 'signedIn' && (await getConsent()).skeyprCloud;

  // The tap the running agent is waiting on. The sheet closing is a no.
  const pendingConfirm = useRef<((yes: boolean) => void) | null>(null);
  useEffect(() => () => pendingConfirm.current?.(false), []);

  /** Removals, bulk changes and assistant directions stop here until the person taps. */
  const askConfirm = (calls: AgentCall[]): Promise<boolean> =>
    new Promise((resolve) => {
      const id = nextId();
      const lines = calls.map((call) => {
        const { kind, title } = agent.describe(call);
        const line = t(CONFIRM_LINE[kind]);
        return line.replace('{title}', () => title);
      });
      pendingConfirm.current = (yes) => {
        pendingConfirm.current = null;
        setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, resolved: true } : m)));
        resolve(yes);
      };
      append({ id, role: 'skeypr', text: t('add.confirmAsk'), confirm: lines });
      scrollDown();
    });

  const noticeFor = (e: unknown) => {
    if (e instanceof CloudQuotaError) {
      setAiNotice({ kind: 'quota', allowance: e.allowance, upgradeable: e.upgradeable });
      if (e.allowance) entitlement.applyAllowance(e.allowance);
    } else if (e instanceof CloudPausedError) setAiNotice({ kind: 'paused', resetsAt: e.resetsAt });
    else setAiNotice({ kind: 'offline', detail: e instanceof Error ? e.message : undefined });
  };

  /**
   * One send through the agent. True when it answered; false when the
   * parser should take the entry instead (the person is told why in the
   * footer line).
   */
  const sendViaAgent = async (input: string, path: 'typed' | 'voice'): Promise<boolean> => {
    const token = await aiToken(auth.getIdToken);
    if (!token) return false;
    try {
      const run = await runAgent({
        input,
        history: agent.getHistory(),
        system: buildAgentSystem({ name: username.trim(), lang: locale, elements, timeType }),
        accessToken: token,
        execute: agent.execute,
        placeholders: agent.placeholders,
        confirm: askConfirm,
      });
      agent.setHistory(run.history);
      if (run.allowance) entitlement.applyAllowance(run.allowance);
      // Stopped partway with changes made: those are real, so they show with
      // their Undo, and the parser must not offer to save the entry a second time.
      if (run.failed) noticeFor(run.failed);
      else setAiNotice(null);
      const said = run.failed ? t('add.agentPartial') : run.text || t('add.agentDone');
      append({ id: nextId(), role: 'skeypr', text: said, actions: run.actions });
      void logAgentEvent({ from: 'skeypr', kind: 'said', text: said });
      void recordCapture({ path, input, parser: [], asked: true, model: 'skeypr-agent', source: 'cloud' });
      return true;
    } catch (e) {
      noticeFor(e);
      return false;
    }
  };

  const undoAction = async (msgId: string, index: number) => {
    const msg = messages.find((m) => m.id === msgId);
    const action = msg?.actions?.[index];
    if (!action?.undo || action.undone) return;
    await action.undo();
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId && m.actions ? { ...m, actions: m.actions.map((a, i) => (i === index ? { ...a, undone: true } : a)) } : m,
      ),
    );
  };

  const send = async (override?: string, force = false) => {
    const input = (override ?? text).trim();
    if (busy && !force) return;
    // Files present take the attachment path; the text becomes the command.
    if (attachments.length > 0) return void sendWithAttachments(input);
    if (!input) return;
    setError('');
    setCaptured(null);
    setText('');
    append({ id: nextId(), role: 'user', text: input });
    scrollDown();
    setBusy('detecting');
    try {
      // The agent first: it understands the sentence and can move, cancel and
      // complete things. The parser below is the floor when it cannot answer.
      if ((await agentReady()) && (await sendViaAgent(input, 'typed'))) return;
      // The Add tab creates; it cannot move or cancel what is already there.
      // Say so, instead of booking a new event called "cancel my".
      if (isEditRequest(input)) {
        void recordCapture({ path: 'typed', input, parser: [], asked: false, notice: 'edit-request', source: 'parser' });
        append({ id: nextId(), role: 'skeypr', text: t('add.cantEdit') });
        return;
      }
      const result = await classifyForAdd(input, await policyContext());
      void recordCapture({
        path: 'typed',
        input,
        parser: result.trace?.parser ?? [],
        asked: result.trace?.asked ?? false,
        ...(result.trace?.model ? { model: result.trace.model } : {}),
        ...(result.trace?.cloud ? { cloud: result.trace.cloud } : {}),
        ...(result.trace?.why ? { notice: result.trace.why } : result.notice ? { notice: result.notice.kind } : {}),
        source: result.source,
      });
      // Several people from one entry are one yes/no, not a stack of editable
      // cards: the same confirm card a scanned business card gets.
      const people = result.items.filter((d): d is Extract<Detected, { type: 'contact' }> => d.type === 'contact');
      if (people.length >= 2 && people.length === result.items.length) {
        const listName = people.find((p) => p.list)?.list;
        append({
          id: nextId(),
          role: 'skeypr',
          contacts: people.map((p) => ({
            name: p.name,
            ...(p.company ? { company: p.company } : {}),
            ...(p.title ? { title: p.title } : {}),
            phones: p.phone ? [p.phone] : [],
            emails: p.email ? [p.email] : [],
          })),
          typed: true,
          ...(listName ? { listName } : {}),
        });
        afterPolicy(result);
        return;
      }
      const items = result.items.map(toPreview);
      const picked = items.length === 1 ? t('add.pickedOne') : t('add.foundMany').replace('{n}', String(items.length));
      append(
        items.length === 0
          ? { id: nextId(), role: 'skeypr', text: t('add.nothing') }
          : {
              id: nextId(),
              role: 'skeypr',
              text: result.source === 'cloud' ? `${picked}, ${t('ai.viaCloud')}` : picked,
              items,
            },
      );
      afterPolicy(result);
    } catch {
      append({ id: nextId(), role: 'skeypr', text: t('add.error') });
    } finally {
      setBusy(null);
      scrollDown();
    }
  };

  // Shared text (skeyprapp://add?text=…) comes from the Share Sheet, a forwarded
  // message or any link anyone can craft, so it fills the composer and waits for
  // the person to send it. It never sends itself.
  const router = useRouter();
  const params = useLocalSearchParams<{ text?: string; voice?: string }>();
  useSharedText(params.text, setText, () => router.setParams({ text: '' }));

  // Words from the app's own Goals screen (its input line, its weekly check in)
  // send as soon as the sheet opens: the person already typed or tapped them.
  // Taken inside the timer, not the effect body: a remount in development must
  // not take the words and then drop them with the first timer.
  useEffect(() => {
    const timer = setTimeout(() => {
      const queued = takeQueuedSend();
      if (queued) void send(queued);
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startRecording = async () => {
    setError('');
    setCaptured(null);
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) {
        setError(t('add.micDenied'));
        return;
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      setBusy('recording');
    } catch (e) {
      setError(e instanceof Error ? e.message : t('add.recordFail'));
    }
  };

  const stopRecording = async () => {
    setBusy('transcribing');
    let transcript = '';
    // Read the elapsed time BEFORE stop() — the recorder zeroes currentTime, and
    // this is the only exact duration available without decoding the file.
    const recordedMs = Math.round((recorder.currentTime || 0) * 1000);
    let audio: CaptureAudio | undefined;
    try {
      await recorder.stop();
      const uri = recorder.uri;
      if (!uri) throw new Error(t('add.noAudio'));
      audio = { uri, ms: recordedMs };
      await ensureModel();
      transcript = await transcribeAudio(uri);
      if (!transcript) throw new Error(t('add.nothingTranscribed'));

      if (text.trim()) {
        // The user is dictating into a note they already started — keep composing.
        setText((prev) => (prev ? `${prev} ${transcript}` : transcript));
        return;
      }

      // Session voice commands ("start/stop tracking …") short-circuit the
      // classifier: they start/stop a study session instead of creating objects.
      const sessionMsg = trySessionCommand(transcript);
      if (sessionMsg) {
        append({ id: nextId(), role: 'skeypr', text: sessionMsg });
        scrollDown();
        return;
      }

      // Spoken words go to the agent the same as typed ones. The parser path
      // below is the floor when the agent is off or cannot answer.
      if (await agentReady()) {
        append({ id: nextId(), role: 'user', text: transcript });
        scrollDown();
        setBusy('detecting');
        if (await sendViaAgent(transcript, 'voice')) return;
      }
      // Capture-intent path: the same policy as typing — parser, or the cloud
      // when the account allows — then create the right object now. The
      // parser floor is a journal note, so a capture is never lost.
      const result = await classifyForVoice(transcript, await policyContext());
      const saved = await saveCapture(result.items, audio);
      afterPolicy(result);
      setCaptured({ saved, transcript });
    } catch (e) {
      if (transcript) {
        // We have the words — never lose a capture. Floor: journal note.
        setCaptured({ saved: await saveAsNote(transcript, audio), transcript });
      } else {
        setError(e instanceof Error ? e.message : t('add.transcribeFail'));
      }
    } finally {
      setBusy(null);
    }
  };

  // Holding the Add tab lands here with ?voice=1 — go straight into recording
  // so a long-press is one gesture from thought to captured, no second tap.
  // Guarded by a ref and the param is cleared, so coming back to this tab
  // later never re-arms the mic behind the user's back.
  const handledVoice = useRef(false);
  useEffect(() => {
    if (!params.voice) {
      handledVoice.current = false;
      return;
    }
    if (handledVoice.current || busy) return;
    handledVoice.current = true;
    // Deferred a tick: both clearing the param and opening the recorder flip
    // state, and doing that synchronously inside an effect is exactly what
    // react-hooks/set-state-in-effect exists to stop.
    const id = setTimeout(() => {
      router.setParams({ voice: '' });
      void startRecording();
    }, 0);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.voice]);

  const undoCaptured = async () => {
    if (!captured) return;
    await undoCapture(captured.saved);
    // Give the words back to the composer so the user can rephrase or hand-file them.
    setText(captured.transcript);
    setCaptured(null);
  };

  // Patch one preview row inside one message.
  const patch = (msgId: string, itemId: string, updates: Partial<Preview>) =>
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId && m.items
          ? { ...m, items: m.items.map((it) => (it.id === itemId ? { ...it, ...updates } : it)) }
          : m,
      ),
    );

  const shiftDate = (msgId: string, item: Preview, delta: number) => {
    const d = parseISODate(item.date);
    d.setDate(d.getDate() + delta);
    patch(msgId, item.id, { date: toISODate(d) });
  };

  const save = (msg: ChatMsg) => {
    const chosen = (msg.items ?? []).filter((it) => it.include);
    if (chosen.length === 0) return;
    // A big series asks first: 116 alerts is a decision, not a side effect.
    // Cancel leaves the cards exactly as they were.
    const big = chosen
      .map((it) => ({ it, n: seriesFireCount(it) ?? 0 }))
      .filter(({ n }) => Number.isFinite(n) && n > CONFIRM_FIRES_ABOVE)
      .sort((a, b) => b.n - a.n)[0];
    if (big) {
      const unit = t(big.it.customUnit === 'hours' ? 'add.unitH' : 'add.unitMin');
      Alert.alert(
        t('add.manyFiresTitle').replace('{n}', String(big.n)),
        t('add.manyFiresBody')
          .replace('{every}', String(big.it.customInterval))
          .replace('{unit}', unit)
          .replace('{time}', big.it.until ? fmtUntil(big.it.until) : ''),
        [
          { text: t('common.cancel'), style: 'cancel' },
          { text: t('add.manyFiresConfirm').replace('{n}', String(big.n)), onPress: () => commitSave(msg) },
        ],
      );
      return;
    }
    commitSave(msg);
  };

  const commitSave = (msg: ChatMsg) => {
    const chosen = (msg.items ?? []).filter((it) => it.include);
    if (chosen.length === 0) return;
    let events = 0, reminders = 0, rambles = 0, contacts = 0;
    for (const it of chosen) {
      if (it.type === 'event' && it.title.trim()) {
        // "gym mon wed fri" is one card and three events — one per named day
        // in the coming week. The calendar has no repeating event, so this is
        // the honest version rather than silently keeping only the first day.
        const dates = it.weekdays && it.weekdays.length > 1 ? weekdayDates(it.date, it.weekdays) : [it.date];
        for (const date of dates) {
          const created = addEvent({
            title: it.title.trim(),
            date,
            startTime: it.startTime,
            duration: it.duration,
            color: defaultEventColor,
            elementId: elements[0]?.id,
            source: 'ai',
          });
          // Persist the notification id so later edits/deletes can cancel the alarm.
          void scheduleEventReminder(created).then((nid) => {
            if (nid) updateEvent(created.id, { notificationId: nid });
          });
          events++;
        }
      } else if ((it.type === 'reminder' || it.type === 'task') && it.title.trim()) {
        const created = addReminder({
          title: it.title.trim(),
          date: it.date || todayISO(),
          startTime: it.type === 'task' ? '09:00' : it.time,
          recurrence:
            it.type === 'task'
              ? { type: 'once' }
              : {
                  type: it.recurrence,
                  ...(it.customInterval ? { customInterval: it.customInterval } : {}),
                  ...(it.customUnit ? { customUnit: it.customUnit } : {}),
                  ...(it.until ? { until: it.until } : {}),
                  ...(it.weekdays?.length ? { weekdays: it.weekdays } : {}),
                },
          tone: it.type === 'task' ? undefined : it.tone,
        });
        // A task is a to-do, not an alarm — it used to ping at 09:00 anyway.
        // Persist the notification id so later edits/deletes can cancel the alarm.
        if (it.type === 'reminder') {
          void scheduleReminderNotification(created).then((nid) => {
            if (nid) updateReminder(created.id, { notificationId: nid });
          });
        }
        reminders++;
      } else if (it.type === 'contact' && it.title.trim()) {
        saveNetworkingContact({ name: it.title, company: it.company, phone: it.phone, email: it.email, note: it.content });
        contacts++;
      } else if (it.type === 'ramble' && it.content.trim()) {
        addNote('note', it.content.trim());
        rambles++;
      }
    }
    setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, resolved: true } : m)));
    const parts = [
      events && `${events} ${t(events > 1 ? 'add.n.events' : 'add.n.event')}`,
      reminders && `${reminders} ${t(reminders > 1 ? 'add.n.reminders' : 'add.n.reminder')}`,
      rambles && `${rambles} ${t(rambles > 1 ? 'add.n.notes' : 'add.n.note')}`,
      contacts && `${contacts} ${t(contacts > 1 ? 'add.n.contacts' : 'add.n.contact')}`,
    ].filter(Boolean);
    append({ id: nextId(), role: 'skeypr', text: t('add.saved').replace('{items}', parts.join(' · ')) });
    scrollDown();
  };

  const dismiss = (msg: ChatMsg) => {
    setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, resolved: true } : m)));
    append({ id: nextId(), role: 'skeypr', text: t('add.tossed') });
    scrollDown();
  };

  // The person confirmed the scanned contacts: file them into one list, created
  // on first use. This is the write the confirm gate was protecting.
  const saveScanned = (msg: ChatMsg) => {
    const found = msg.contacts ?? [];
    if (found.length === 0) return;
    const listName = msg.listName?.trim() || t('scan.list');
    const existing = outreach.lists.find((l) => l.name.trim().toLowerCase() === listName.toLowerCase());
    const list = existing ?? outreach.addList(listName);
    // A typed list was not scanned from anything; only a real scan carries that tag.
    for (const c of found) outreach.addContact(list.id, { ...toParsedContact(c), ...(msg.listName !== undefined || msg.typed ? { tags: [] } : {}) });
    setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, resolved: true } : m)));
    const text =
      found.length === 1
        ? t('scan.savedOne').replace('{name}', found[0]!.name)
        : t('scan.savedMany').replace('{n}', String(found.length)).replace('{list}', listName);
    append({ id: nextId(), role: 'skeypr', text });
    scrollDown();
  };

  const dismissScanned = (msg: ChatMsg) => {
    setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, resolved: true } : m)));
    append({ id: nextId(), role: 'skeypr', text: t('scan.dismissed') });
    scrollDown();
  };

  /**
   * A suggestion from a connected assistant, carried out because the person
   * pressed Confirm. Creates go through the same registry a typed capture
   * uses; the rest go through the change handlers. Anything that refers to a
   * record that has since vanished says so rather than failing silently.
   */
  const applyProposal = async (p: Proposal): Promise<{ ok: boolean; objectId?: string }> => {
    if (p.kind === 'create') {
      const intent = toCaptureIntent(p.item as Detected);
      if (!intent) return { ok: false };
      const saved = await saveCapture(intent);
      return { ok: true, objectId: saved.objectId };
    }
    if (p.kind === 'contact.create') {
      // Filed where scanned contacts go, created on first use — behind the same write guard.
      const listName = t('scan.list');
      const existing = outreach.lists.find((l) => l.name.trim().toLowerCase() === listName.toLowerCase());
      const list = existing ?? outreach.addList(listName);
      const saved = outreach.addContact(list.id, {
        name: p.contact.name,
        phones: p.contact.phones,
        emails: p.contact.emails,
        ...(p.contact.company ? { company: p.contact.company } : {}),
        tags: p.contact.tags.length ? p.contact.tags : ['suggested'],
        custom: p.contact.title ? { title: p.contact.title } : {},
      });
      return { ok: true, objectId: saved.id };
    }
    if (p.kind === 'contact.update') {
      const current = outreach.contacts.find((c) => c.id === p.target.id);
      if (!current) return { ok: false };
      const ch = p.changes;
      const tags = [...current.tags.filter((tg) => !(ch.removeTags ?? []).includes(tg)), ...(ch.addTags ?? []).filter((tg) => !current.tags.includes(tg))];
      outreach.updateContact(current.id, {
        ...(ch.name ? { name: ch.name } : {}),
        ...(ch.company ? { company: ch.company } : {}),
        ...(ch.emails ? { emails: ch.emails } : {}),
        ...(ch.phones ? { phones: ch.phones } : {}),
        ...(ch.title ? { custom: { ...current.custom, title: ch.title } } : {}),
        tags,
      });
      return { ok: true, objectId: current.id };
    }
    const change: ChangeIntent =
      p.kind === 'move'
        ? { kind: 'move', store: p.target.store, id: p.target.id, to: p.to }
        : p.kind === 'delete'
          ? { kind: 'delete', store: p.target.store, id: p.target.id }
          : { kind: 'complete', store: p.target.store, id: p.target.id, done: p.done };
    const outcome = await applyChange(change);
    return outcome.ok ? { ok: true, objectId: outcome.applied.objectId } : { ok: false };
  };

  const confirmSuggestions = async (proposals: Proposal[]) => {
    const done: string[] = [];
    let missing = 0;
    let held = 0;
    for (const p of proposals) {
      // A deletion is the one change the relay must accept BEFORE anything
      // is removed here: the person's signed yes (Face ID, and the palm when
      // they turned it on), then the relay, then the local delete.
      if (p.kind === 'delete') {
        const gate = await connect.confirmDelete(p);
        if (gate !== 'done') {
          held += 1;
          if (gate !== 'cancelled') append({ id: nextId(), role: 'skeypr', text: t(gate === 'no_device' ? 'connect.approveNoDevice' : gate === 'unavailable' ? 'connect.approveUnavailable' : 'connect.approveExpired') });
          continue;
        }
      }
      let result: { ok: boolean; objectId?: string } = { ok: false };
      try {
        result = await applyProposal(p);
      } catch {
        result = { ok: false };
      }
      if (result.ok) done.push(describeProposal(p, t).title);
      else missing += 1;
      if (p.kind !== 'delete') await connect.resolve(p.id, result.ok ? 'applied' : 'dismissed', result.objectId);
    }
    if (done.length) append({ id: nextId(), role: 'skeypr', text: t('connect.confirmed').replace('{items}', done.join(' · ')) });
    if (missing) append({ id: nextId(), role: 'skeypr', text: t('connect.missing') });
    void held;
    scrollDown();
  };

  const dismissSuggestions = async (proposals: Proposal[]) => {
    for (const p of proposals) await connect.resolve(p.id, 'dismissed');
    append({ id: nextId(), role: 'skeypr', text: t('connect.dismissed') });
    scrollDown();
  };

  const renderItems = (msg: ChatMsg) => (
    <View style={styles.itemsWrap}>
      {msg.items!.map((it) => {
        const meta = TYPE_META[it.type];
        return (
          <View key={it.id} style={[styles.card, !it.include && styles.cardOff]}>
            <Pressable
              style={styles.cardHead}
              onPress={() => !msg.resolved && patch(msg.id, it.id, { include: !it.include })}
              hitSlop={4}>
              <View style={[styles.chip, { backgroundColor: meta.color }]}>
                <Text style={styles.chipText}>{t(meta.labelKey)}</Text>
              </View>
              <View style={[styles.check, it.include && { backgroundColor: Palette.green, borderColor: Palette.green }]}>
                {it.include && <Text style={styles.checkMark}>✓</Text>}
              </View>
            </Pressable>

            {it.type === 'contact' ? (
              <>
                <TextInput
                  value={it.title}
                  onChangeText={(v) => patch(msg.id, it.id, { title: v })}
                  style={[styles.cardInput]}
                  placeholder={t('editor.name')}
                  placeholderTextColor={Palette.textMuted}
                  editable={!msg.resolved}
                />
                <TextInput
                  value={it.company}
                  onChangeText={(v) => patch(msg.id, it.id, { company: v })}
                  style={[styles.cardInput]}
                  placeholder={t('add.companyPlaceholder')}
                  placeholderTextColor={Palette.textMuted}
                  editable={!msg.resolved}
                />
                <View style={styles.fieldRow}>
                  <TextInput
                    value={it.phone}
                    onChangeText={(v) => patch(msg.id, it.id, { phone: v })}
                    style={[styles.cardInput, styles.flexInput]}
                    placeholder={t('add.phonePlaceholder')}
                    placeholderTextColor={Palette.textMuted}
                    keyboardType="phone-pad"
                    editable={!msg.resolved}
                  />
                  <TextInput
                    value={it.email}
                    onChangeText={(v) => patch(msg.id, it.id, { email: v })}
                    style={[styles.cardInput, styles.flexInput]}
                    placeholder={t('add.emailPlaceholder')}
                    placeholderTextColor={Palette.textMuted}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    editable={!msg.resolved}
                  />
                </View>
              </>
            ) : it.type === 'ramble' ? (
              <TextInput
                value={it.content}
                onChangeText={(v) => patch(msg.id, it.id, { content: v })}
                style={[styles.cardInput]}
                multiline
                editable={!msg.resolved}
              />
            ) : (
              <>
                <TextInput
                  value={it.title}
                  onChangeText={(v) => patch(msg.id, it.id, { title: v })}
                  style={[styles.cardInput]}
                  placeholder={t('editor.title')}
                  placeholderTextColor={Palette.textMuted}
                  editable={!msg.resolved}
                />
                {!msg.resolved && (
                  <View style={styles.fieldRow}>
                    <Stepper label={t('editor.date')} value={fmtDay(it.date, lang)} onDec={() => shiftDate(msg.id, it, -1)} onInc={() => shiftDate(msg.id, it, 1)} />
                    {it.type === 'event' ? (
                      <>
                        <Stepper label={t('add.start')} value={fmtHour(it.startTime)} onDec={() => patch(msg.id, it.id, { startTime: clampHour(it.startTime - 0.5) })} onInc={() => patch(msg.id, it.id, { startTime: clampHour(it.startTime + 0.5) })} />
                        <Stepper label={t('recurrence.hours')} value={String(it.duration)} onDec={() => patch(msg.id, it.id, { duration: clampDur(it.duration - 0.5) })} onInc={() => patch(msg.id, it.id, { duration: clampDur(it.duration + 0.5) })} />
                      </>
                    ) : (
                      <Stepper label={t('editor.time')} value={it.time} onDec={() => patch(msg.id, it.id, { time: fmtHour(clampHour(hhmmToHour(it.time) - 0.5)) })} onInc={() => patch(msg.id, it.id, { time: fmtHour(clampHour(hhmmToHour(it.time) + 0.5)) })} />
                    )}
                  </View>
                )}
                {/* "gym mon wed fri" — say how many events the one card becomes. */}
                {it.type === 'event' && it.weekdays && it.weekdays.length > 1 && (
                  <Text style={styles.hint}>
                    {t('add.weekdaysEvents')
                      .replace('{days}', dayNames(lang, it.weekdays))
                      .replace('{n}', String(weekdayDates(it.date, it.weekdays).length))}
                  </Text>
                )}
                {/* Repeat: an interval series shows its bound and count (the
                    count is what actually gets scheduled), a weekday set shows
                    its days, anything else is the tap-to-cycle pill. */}
                {it.type === 'reminder' && !msg.resolved && seriesMinutes(it) !== null ? (
                  <View style={styles.repeatBlock}>
                    <Text style={[styles.recurText, styles.recurTextOn]}>
                      ↻{' '}
                      {it.until
                        ? t('add.intervalChip')
                            .replace('{n}', String(it.customInterval))
                            .replace('{unit}', t(it.customUnit === 'hours' ? 'add.unitH' : 'add.unitMin'))
                            .replace('{time}', fmtUntil(it.until))
                            .replace('{count}', String(seriesFireCount(it) ?? 0))
                        : t('add.intervalOpen')
                            .replace('{n}', String(it.customInterval))
                            .replace('{unit}', t(it.customUnit === 'hours' ? 'add.unitH' : 'add.unitMin'))}
                    </Text>
                    {it.until ? (
                      <View style={styles.fieldRow}>
                        <Stepper
                          label={t('add.until')}
                          value={fmtUntil(it.until)}
                          onDec={() => patch(msg.id, it.id, { until: shiftUntil(it, -15) })}
                          onInc={() => patch(msg.id, it.id, { until: shiftUntil(it, 15) })}
                        />
                      </View>
                    ) : null}
                    {(seriesFireCount(it) ?? 0) > 48 ? <Text style={styles.hint}>{t('add.seriesNote')}</Text> : null}
                  </View>
                ) : it.type === 'reminder' && !msg.resolved && it.weekdays && it.weekdays.length > 1 ? (
                  <View style={[styles.recurPill, styles.recurPillOn]}>
                    <Text style={[styles.recurText, styles.recurTextOn]}>↻ {dayNames(lang, it.weekdays)}</Text>
                  </View>
                ) : it.type === 'reminder' && !msg.resolved ? (
                  <Pressable
                    style={[styles.recurPill, it.recurrence !== 'once' && styles.recurPillOn]}
                    onPress={() => {
                      const at = RECURRENCE_CYCLE.indexOf(it.recurrence);
                      const next = RECURRENCE_CYCLE[(at + 1) % RECURRENCE_CYCLE.length] ?? 'once';
                      patch(msg.id, it.id, { recurrence: next });
                    }}
                    hitSlop={6}>
                    <Text style={[styles.recurText, it.recurrence !== 'once' && styles.recurTextOn]}>
                      ↻ {t(RECURRENCE_LABEL_KEY[it.recurrence] ?? 'recurrence.once')}
                    </Text>
                  </Pressable>
                ) : null}
              </>
            )}
          </View>
        );
      })}

      {!msg.resolved && (
        <View style={styles.itemActions}>
          <Pressable style={styles.dismissBtn} onPress={() => dismiss(msg)}>
            <Text style={styles.dismissText}>{t('common.dismiss')}</Text>
          </Pressable>
          <Pressable
            style={[styles.saveBtn, !msg.items!.some((i) => i.include) && styles.btnDisabled]}
            onPress={() => save(msg)}
            disabled={!msg.items!.some((i) => i.include)}>
            <Text style={styles.saveText}>{t('common.save')}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );

  return (
    <Screen>
      {sheet ? header : <ScreenTitle>Skeypr</ScreenTitle>}
      <View style={styles.flex}>
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={styles.thread}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}>
          {messages.map((m) =>
            m.role === 'user' ? (
              <View key={m.id} style={[styles.bubble, styles.userBubble]}>
                <Text style={styles.userText}>{m.text}</Text>
              </View>
            ) : (
              <View key={m.id} style={styles.skeyprBlock}>
                {!!m.text && (
                  <View style={[styles.bubble, styles.skeyprBubble]}>
                    <Text style={styles.skeyprText}>{m.text}</Text>
                  </View>
                )}
                {m.actions && m.actions.length > 0 && (
                  <View style={styles.actionsWrap}>
                    {m.actions.map((a, i) => (
                      <View key={`${m.id}-a${i}`} style={[styles.actionRow, a.undone && styles.cardOff]}>
                        <Text style={styles.actionText} numberOfLines={2}>
                          {a.label}
                        </Text>
                        {a.undo && !a.undone ? (
                          <Pressable onPress={() => void undoAction(m.id, i)} hitSlop={6} style={styles.actionUndo}>
                            <Text style={styles.actionUndoText}>{t('common.undo')}</Text>
                          </Pressable>
                        ) : null}
                      </View>
                    ))}
                  </View>
                )}
                {m.confirm && m.confirm.length > 0 && (
                  <View style={styles.actionsWrap}>
                    {m.confirm.map((line, i) => (
                      <View key={`${m.id}-c${i}`} style={[styles.actionRow, m.resolved && styles.cardOff]}>
                        <Text style={styles.actionText}>{line}</Text>
                      </View>
                    ))}
                    {!m.resolved && (
                      <View style={styles.confirmRow}>
                        <Pressable testID="agent-confirm-no" style={styles.dismissBtn} onPress={() => pendingConfirm.current?.(false)}>
                          <Text style={styles.dismissText}>{t('common.cancel')}</Text>
                        </Pressable>
                        <Pressable testID="agent-confirm-yes" style={styles.saveBtn} onPress={() => pendingConfirm.current?.(true)}>
                          <Text style={styles.saveText}>{t('common.confirm')}</Text>
                        </Pressable>
                      </View>
                    )}
                  </View>
                )}
                {m.items && m.items.length > 0 && renderItems(m)}
                {m.contacts && m.contacts.length > 0 && (
                  <ContactScanCard
                    contacts={m.contacts}
                    t={t}
                    resolved={m.resolved}
                    onSave={() => saveScanned(m)}
                    onDismiss={() => dismissScanned(m)}
                  />
                )}
              </View>
            ),
          )}
          {/* What connected assistants have suggested. They sit at the end of
              the thread, after whatever was said here, because they arrived
              while the person was elsewhere. */}
          {groupByAssistant(connect.proposals).map((group) => (
            <SuggestionGroup
              key={group.connection.family || group.connection.clientName}
              clientName={group.connection.clientName}
              proposals={group.proposals}
              t={t}
              onConfirm={() => void confirmSuggestions(group.proposals)}
              onDismiss={() => void dismissSuggestions(group.proposals)}
            />
          ))}

          {(busy === 'detecting' || busy === 'reading') && !messages.some((m) => m.confirm && !m.resolved) && (
            <View style={[styles.bubble, styles.skeyprBubble, styles.thinking]}>
              <ActivityIndicator size="small" color={Palette.green} />
              <Text style={styles.skeyprText}>{busy === 'reading' ? t('add.reading') : t('add.thinking')}</Text>
            </View>
          )}
          {!!error && <Text style={styles.error}>{error}</Text>}
        </ScrollView>

        {/* TestFlight-parity waveform: green bars ripple with the live mic level. */}
        {busy === 'recording' && <SoundWave recorder={recorder} active style={styles.wave} />}
        {busy === 'transcribing' &&
          (modelPercent === null ? (
            <Text style={styles.note}>{t('add.transcribingNote')}</Text>
          ) : (
            <View style={styles.modelRow}>
              <Text style={styles.note}>
                {t('ai.modelDownloading').replace('{pct}', String(modelPercent))}
              </Text>
              <Text style={styles.modelSub}>{t('ai.modelFirstUse')}</Text>
              <View style={styles.modelTrack}>
                <View style={[styles.modelFill, { width: `${modelPercent}%` }]} />
              </View>
            </View>
          ))}

        {/* Voice capture confirmation — what the mic just created, with Undo. */}
        {captured && (
          <View style={styles.toast}>
            <View style={styles.toastHead}>
              <View style={[styles.chip, { backgroundColor: KIND_META[captured.saved.intent.kind].color }]}>
                <Text style={styles.chipText}>{t(KIND_META[captured.saved.intent.kind].labelKey)}</Text>
              </View>
              <Pressable onPress={() => setCaptured(null)} hitSlop={8}>
                <Text style={styles.toastDismiss}>✕</Text>
              </Pressable>
            </View>
            <Text style={styles.toastText}>{captured.saved.description}</Text>
            {captured.saved.undoable ? (
              <Pressable style={styles.toastUndo} onPress={undoCaptured} hitSlop={4}>
                <Text style={styles.toastUndoText}>{t('common.undo')}</Text>
              </Pressable>
            ) : (
              <Text style={styles.note}>{t('add.savedJournal')}</Text>
            )}
            {/* The recording is playable right here, not only in the journal. */}
            {captured.saved.audio ? <VoiceNotePlayer memo={captured.saved.audio} /> : null}
          </View>
        )}

        {/* The Log outreach shortcut is gone (Eli, 2026-10-31): the agent tells an outreach
            from an event itself, and Contacts stay one tap away in Utilities. */}

        {/* Skeypr AI, in one line: what is left today, or why the last capture
            used the quick parse. A silent fallback reads as broken. */}
        {aiFooter ? <Text style={styles.aiFooter}>{aiFooter}</Text> : null}

        {/* Composer — text + mic, docked above the tab bar; lifted above the
            keyboard by the row's measured overlap. The outer padding is the
            resting clearance and simply ends up under the keyboard. */}
        <View style={[styles.composer, { paddingBottom: restingGap }]}>
         {attachments.length > 0 && (
           <View style={styles.attachRow}>
             {attachments.map((a, i) => (
               <Pressable
                 key={`${a.uri}-${i}`}
                 style={styles.attachChip}
                 onPress={() => setAttachments((prev) => prev.filter((_, j) => j !== i))}
                 hitSlop={4}
                 testID={`attach-chip-${i}`}>
                 <Text style={styles.attachChipText} numberOfLines={1}>
                   {a.name}
                 </Text>
                 <Text style={styles.attachChipX}>✕</Text>
               </Pressable>
             ))}
           </View>
         )}
         <View ref={composerRowRef} onLayout={onRowLayout} style={styles.composerRow} collapsable={false}>
          <Pressable
            style={styles.attachBtn}
            onPress={pickAttachments}
            disabled={!!busy}
            hitSlop={6}
            accessibilityLabel={t('add.attach')}
            testID="add-attach">
            <Text style={styles.attachGlyph}>+</Text>
          </Pressable>
          {busy === 'recording' ? (
            <Pressable style={[styles.micBtn, styles.micActive]} onPress={stopRecording} hitSlop={6}>
              <Text style={styles.micGlyph}>■</Text>
            </Pressable>
          ) : (
            <Pressable
              style={styles.micBtn}
              onPress={startRecording}
              disabled={busy === 'transcribing' || busy === 'detecting'}
              hitSlop={6}>
              <Text style={styles.micGlyph}>●</Text>
            </Pressable>
          )}
          <TextInput
            testID="add-composer"
            value={text}
            onChangeText={setText}
            placeholder={busy === 'transcribing' ? t('add.transcribing') : t('add.placeholder')}
            placeholderTextColor={Palette.textMuted}
            style={styles.input}
            multiline
            maxLength={AGENT_COMPOSER_MAX}
            editable={busy !== 'recording' && busy !== 'transcribing'}
            onSubmitEditing={() => send()}
          />
          <Pressable
            testID="add-send"
            accessibilityLabel="Send"
            style={[styles.sendBtn, ((!text.trim() && attachments.length === 0) || !!busy) && styles.btnDisabled]}
            onPress={() => send()}
            disabled={(!text.trim() && attachments.length === 0) || !!busy}>
            <Text style={styles.sendGlyph}>↑</Text>
          </Pressable>
         </View>
        </View>
      </View>
      {/* The keyboard lift. A spacer beside the column, not inside it: a changed height or padding
          inside the flex container above was committed in JS yet never relaid out on React Native 0.88
          (simulator trace, 2026-11-03); a sibling that changes size relays the whole column. */}
      <View collapsable={false} style={{ height: lift }} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  thread: { paddingHorizontal: 18, paddingTop: 10, paddingBottom: 16, gap: 12 },

  bubble: { maxWidth: '86%', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10 },
  userBubble: { alignSelf: 'flex-end', backgroundColor: Palette.greenDeep, borderBottomRightRadius: 6 },
  userText: { fontFamily: Fonts.serif, color: Palette.onAccent, fontSize: Type.cardTitle, lineHeight: 20 },
  skeyprBlock: { gap: 8, alignSelf: 'stretch' },
  skeyprBubble: { alignSelf: 'flex-start', backgroundColor: Palette.surface1, borderBottomLeftRadius: 6 },
  skeyprText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.cardTitle, lineHeight: 20 },
  thinking: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  aiFooter: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, textAlign: 'center', marginHorizontal: 18, marginBottom: 4 },

  itemsWrap: { gap: 8, alignSelf: 'stretch', paddingLeft: 6 },
  actionsWrap: { gap: 6, alignSelf: 'stretch', paddingLeft: 6 },
  confirmRow: { flexDirection: 'row', gap: 8 },
  actionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, backgroundColor: Palette.card, borderRadius: Radius.card, paddingHorizontal: 12, paddingVertical: 9 },
  actionText: { flex: 1, fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  actionUndo: { backgroundColor: Palette.surface2, borderRadius: Radius.pill, paddingVertical: 5, paddingHorizontal: 12 },
  actionUndoText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.caption },
  card: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 12 },
  cardOff: { opacity: 0.4 },
  cardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  chip: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: 10 },
  chipText: { fontFamily: Fonts.serifBold, color: Palette.black, fontSize: Type.caption },
  check: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: Palette.textMuted, alignItems: 'center', justifyContent: 'center' },
  checkMark: { color: Palette.black, fontSize: 13, fontFamily: Fonts.serifBold },
  cardInput: {
    backgroundColor: Palette.surface1,
    borderRadius: Radius.card,
    padding: 10,
    color: Palette.text,
    fontFamily: Fonts.serif,
    fontSize: Type.cardTitle,
    minHeight: 40,
    marginTop: 8,
    textAlignVertical: 'top',
  },
  fieldRow: { flexDirection: 'row', gap: 8, marginTop: 8 },
  flexInput: { flex: 1 },
  recurPill: { alignSelf: 'flex-start', marginTop: 8, borderRadius: Radius.pill, paddingHorizontal: 12, paddingVertical: 5, backgroundColor: Palette.surface1 },
  recurPillOn: { backgroundColor: Palette.greenDeep },
  recurText: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  recurTextOn: { color: Palette.onAccent },
  repeatBlock: { marginTop: 8, gap: 6 },
  hint: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, marginTop: 6, lineHeight: 16 },
  field: { flex: 1, gap: 4 },
  fieldLabel: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  stepper: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: Palette.surface1, borderRadius: Radius.card, paddingHorizontal: 8, paddingVertical: 9 },
  stepBtn: { color: Palette.text, fontSize: 20, fontFamily: Fonts.serifBold, paddingHorizontal: 4 },
  stepVal: { color: Palette.text, fontFamily: Fonts.serif, fontSize: Type.body },
  wave: { marginHorizontal: 18, marginTop: 2 },
  note: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.body, textAlign: 'center' },
  modelRow: { alignItems: 'center', gap: 6, paddingHorizontal: 24 },
  modelSub: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption, textAlign: 'center' },
  modelTrack: {
    width: '100%',
    height: 3,
    borderRadius: Radius.card,
    backgroundColor: Palette.ink25,
    overflow: 'hidden',
  },
  modelFill: { height: '100%', backgroundColor: Palette.green },
  toast: { marginHorizontal: 18, backgroundColor: Palette.surface1, borderRadius: Radius.card, borderWidth: 1, borderColor: Palette.green, padding: 12, gap: 8 },
  toastHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  toastDismiss: { color: Palette.textMuted, fontSize: Type.body, fontFamily: Fonts.serif },
  toastText: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body, lineHeight: 19 },
  toastUndo: { alignSelf: 'flex-start', backgroundColor: Palette.surface2, borderRadius: Radius.pill, paddingVertical: 7, paddingHorizontal: 18 },
  toastUndoText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  itemActions: { flexDirection: 'row', gap: 10, marginTop: 2 },
  dismissBtn: { flex: 1, backgroundColor: Palette.surface2, borderRadius: 14, paddingVertical: 12, alignItems: 'center' },
  dismissText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  saveBtn: { flex: 2, backgroundColor: Palette.greenDeep, borderRadius: 14, paddingVertical: 12, alignItems: 'center' },
  saveText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.cardTitle },
  btnDisabled: { backgroundColor: Palette.surface2, opacity: 0.6 },

  composer: {
    paddingHorizontal: 14,
    paddingTop: 8,
    // paddingBottom is set inline (restingGap): 48 above a tab bar, the home
    // indicator inset in the sheet; the keyboard lift measures the row live.
  },
  composerRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  attachRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 },
  attachChip: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: 200, backgroundColor: Palette.surface2, borderRadius: 14, paddingVertical: 6, paddingHorizontal: 10 },
  attachChipText: { flexShrink: 1, fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  attachChipX: { color: Palette.textMuted, fontSize: 12 },
  attachBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: Palette.surface2, alignItems: 'center', justifyContent: 'center' },
  attachGlyph: { color: Palette.text, fontSize: 22, lineHeight: 24 },
  micBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: Palette.surface2, alignItems: 'center', justifyContent: 'center' },
  micActive: { backgroundColor: '#7a1f1f' },
  micGlyph: { color: Palette.text, fontSize: 16 },
  input: {
    flex: 1,
    backgroundColor: Palette.surface1,
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
    color: Palette.text,
    fontFamily: Fonts.serif,
    fontSize: Type.cardTitle,
    maxHeight: 120,
  },
  sendBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: Palette.greenDeep, alignItems: 'center', justifyContent: 'center' },
  sendGlyph: { color: Palette.onAccent, fontSize: 18, fontFamily: Fonts.serifBold },
  error: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: Type.body, textAlign: 'center' },
});
