import { useCallback } from 'react';

import {
  cancelNotification,
  cancelRemindersFor,
  scheduleEventReminder,
  scheduleReminderNotification,
} from '@/services/notifications';
import { matchSessionVoiceCommand } from '@/services/sessionVoice';
import { saveVoiceMemo, type VoiceMemo } from '@/services/voiceMemos';
import { useSaveNetworkingContact } from '@/components/outreach/useSaveNetworkingContact';
import { useCalendar } from '@/state/CalendarContext';
import { useRamble } from '@/state/RambleContext';
import { useReminders } from '@/state/RemindersContext';
import { useSessions } from '@/state/SessionsContext';
import { Palette } from '@/theme/skeypr';

import type { CalendarEvent, Reminder } from '@/lib/types';

import { describeCapture, type CaptureIntent } from './captureText';

/**
 * The "create the right object" half of the voice-capture pipeline: takes a
 * classified CaptureIntent and writes it into the matching store —
 *   event    → CalendarContext        (calendar block, pre-start notification)
 *   reminder → RemindersContext       (timed alert)
 *   task     → RemindersContext       (to-do; alarm only when a time was spoken)
 *   contact  → OutreachContext        (person + 'meet' touch + optional follow-up)
 *   note     → RambleContext journal  (capture floor — never lose the words)
 * — and returns an undo handle so the confirmation UI can take it right back.
 *
 * ⚠️ THIS IS THE REGISTRY. Every intent verb the agent can execute is a row in
 * `HANDLERS` below, and adding a verb means adding a row — not hunting through
 * a switch. It used to be an if-chain here plus a second, divergent one in
 * AddView, which is how `contact` ended up reachable by typing and not by
 * voice: the two executors simply disagreed about what existed.
 *
 * Undo removes the created object and cancels its scheduled notification. Journal
 * notes are not undoable (the journal has no delete API by design — it is the
 * week's raw memory), which is safe: a note has no alarms or calendar side effects.
 *
 * AUDIO. Both savers take the recording the transcript came from, and keep it
 * only on the journal-note path — that is the entry the user can play back, and
 * the only screen with a player. An intent that became an event or a reminder
 * leaves the temp file alone rather than copying a WAV that nothing can reach,
 * which would grow the container with storage the user cannot see or delete.
 */

/** The recording a capture came from, as the recorder handed it over. */
export type CaptureAudio = {
  /** Temp file the recorder wrote. Copied into permanent storage only if kept. */
  uri: string | null | undefined;
  /** Recorder-reported length in ms, read before stop() zeroed it. */
  ms?: number;
};

export type SavedCapture = {
  intent: CaptureIntent;
  /** One-line human description for the confirmation toast. */
  description: string;
  /** Whether undo() can remove it again. */
  undoable: boolean;
  /** Store id of the created event/reminder (absent for notes). */
  objectId?: string;
  /** Scheduled local-notification id, if one was set. */
  notificationId?: string | null;
  /** The kept recording, when this capture became a playable journal note. */
  audio?: VoiceMemo;
};

/**
 * Session voice commands — run BEFORE the classifier. "Start tracking my psych
 * essay" / "stop the timer" start/stop a study session (SessionsContext) instead
 * of creating an event/reminder. Returns a confirmation line when the transcript
 * was a session command, or null so the normal capture pipeline proceeds.
 * The matcher is conservative: "start dinner at 6" flows to the classifier.
 */
export function useSessionVoiceCommands() {
  const { startSession, stopSession } = useSessions();

  return useCallback(
    (transcript: string): string | null => {
      const cmd = matchSessionVoiceCommand(transcript);
      if (!cmd) return null;
      if (cmd.action === 'stop') {
        const closed = stopSession();
        return closed ? `Stopped tracking “${closed.label}”.` : 'No session was running.';
      }
      const started = startSession({
        kind: cmd.kind,
        label: cmd.label,
        courseOrTag: cmd.courseOrTag,
        source: 'voice',
      });
      return `Started tracking “${started.label}”.`;
    },
    [startSession, stopSession],
  );
}

/**
 * What a handler is given. Grouping the stores into one object is what lets the
 * registry be a plain table: a new verb reaches for what it needs here instead
 * of widening a closure and a dependency array.
 */
export interface CaptureDeps {
  calendar: ReturnType<typeof useCalendar>;
  reminders: ReturnType<typeof useReminders>;
  ramble: ReturnType<typeof useRamble>;
  saveContact: ReturnType<typeof useSaveNetworkingContact>;
  audio?: CaptureAudio;
}

/** One verb's executor: build the object, say whether it can be taken back. */
type Handler<K extends CaptureIntent['kind']> = (
  intent: Extract<CaptureIntent, { kind: K }>,
  deps: CaptureDeps,
) => Promise<Omit<SavedCapture, 'intent' | 'description'>>;

const HANDLERS: { [K in CaptureIntent['kind']]: Handler<K> } = {
  event: async (intent, { calendar, audio: _a }) => {
    const created = calendar.addEvent({
      title: intent.title,
      description: intent.notes,
      date: intent.date,
      startTime: intent.startTime,
      duration: intent.duration,
      color: calendar.elements[0]?.color ?? Palette.greenDeep,
      elementId: calendar.elements[0]?.id,
      source: 'ai',
    });
    const notificationId = await scheduleEventReminder(created).catch(() => null);
    // Persist the id onto the stored event so later edits/deletes can cancel it.
    if (notificationId) calendar.updateEvent(created.id, { notificationId });
    return { undoable: true, objectId: created.id, notificationId };
  },

  reminder: (intent, deps) => saveReminderLike(intent, deps),
  // A task is a reminder that stays quiet unless a time was actually spoken.
  task: (intent, deps) => saveReminderLike(intent, deps),

  contact: async (intent, { saveContact }) => {
    const created = saveContact({
      name: intent.name,
      company: intent.company,
      phone: intent.phone,
      email: intent.email,
      note: intent.note,
      list: intent.list,
      followUpDate: intent.followUpDate,
    });
    // Not undoable: one utterance fans out to a contact, a logged touch, a
    // calendar block and possibly a reminder. A single objectId cannot take
    // that back, and a half-undo is worse than none.
    return { undoable: false, objectId: created.id };
  },

  note: async (intent, { ramble, audio }) => {
    // The one kind with a player, so the one kind that keeps its audio.
    const memo = audio ? await saveVoiceMemo(audio.uri, { ms: audio.ms }) : null;
    ramble.addNote('voice', intent.content, memo ?? undefined);
    return { undoable: false, ...(memo ? { audio: memo } : {}) };
  },
};

/** Reminders and tasks differ only in whether they are allowed to make noise. */
async function saveReminderLike(
  intent: Extract<CaptureIntent, { kind: 'reminder' | 'task' }>,
  { reminders }: CaptureDeps,
): Promise<Omit<SavedCapture, 'intent' | 'description'>> {
  // Interval cadences, bounds and weekday sets ride along from the parser.
  // Before this the voice path dropped them and "every 5 minutes for the next
  // hour" was saved as a once-only reminder even when classified correctly.
  const repeat = intent.kind === 'reminder' ? intent : undefined;
  const created = reminders.addReminder({
    title: intent.title,
    description: intent.notes,
    date: intent.date,
    startTime: intent.time,
    recurrence: {
      type: intent.recurrence ?? 'once',
      ...(repeat?.customInterval && repeat.customUnit
        ? { customInterval: repeat.customInterval, customUnit: repeat.customUnit }
        : {}),
      ...(repeat?.until ? { until: repeat.until } : {}),
      ...(repeat?.weekdays?.length ? { weekdays: repeat.weekdays } : {}),
    },
    tone: repeat?.tone,
  });
  const notificationId =
    intent.kind === 'reminder' || intent.time
      ? await scheduleReminderNotification(created).catch(() => null)
      : null;
  // Persist the id onto the stored reminder so later edits/deletes can cancel it.
  if (notificationId) reminders.updateReminder(created.id, { notificationId });
  return { undoable: true, objectId: created.id, notificationId };
}

/**
 * The other half of the registry: changing something that already exists.
 *
 * Creation was the only verb the app could reach from an intent, because the
 * capture layer only ever added things. A connected assistant suggests moves,
 * deletions and completions too, so those get the same treatment — one table,
 * one place that knows how to undo them, and the notification bookkeeping
 * handled once rather than at every call site.
 */
export type ChangeIntent =
  | { kind: 'move'; store: 'events' | 'reminders'; id: string; to: { date?: string; time?: string; durationHours?: number } }
  | { kind: 'delete'; store: 'events' | 'reminders'; id: string }
  | { kind: 'complete'; store: 'events' | 'reminders'; id: string; done: boolean };

export interface AppliedChange {
  intent: ChangeIntent;
  /** The record as it was, so the change can be put back. */
  before: CalendarEvent | Reminder;
  objectId: string;
  undoable: boolean;
  notificationId?: string | null;
}

export type ChangeOutcome = { ok: true; applied: AppliedChange } | { ok: false; reason: 'missing' | 'unsupported' };

/** 9.5 ← "09:30". The calendar stores an event's start as a decimal hour. */
function clockToHour(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) + (m ?? 0) / 60;
}

export function useCaptureSaver() {
  const calendar = useCalendar();
  const reminders = useReminders();
  const ramble = useRamble();
  const saveContact = useSaveNetworkingContact();
  const { addNote } = ramble;
  const { deleteEvent } = calendar;
  const { deleteReminder } = reminders;

  /** Create the object for an intent. Never throws on notification failures. */
  const saveCapture = useCallback(
    async (intent: CaptureIntent, audio?: CaptureAudio): Promise<SavedCapture> => {
      const deps: CaptureDeps = { calendar, reminders, ramble, saveContact, audio };
      // The cast is the one place the mapped type cannot follow: TS will not
      // narrow the handler and the intent together off the same key.
      const handler = HANDLERS[intent.kind] as Handler<CaptureIntent['kind']>;
      const result = await handler(intent, deps);
      return { intent, description: describeCapture(intent), ...result };
    },
    [calendar, ramble, reminders, saveContact],
  );

  /** Remove a just-created capture and cancel its notification. */
  const undoCapture = useCallback(
    async (saved: SavedCapture): Promise<void> => {
      if (!saved.undoable || !saved.objectId) return;
      if (saved.intent.kind === 'event') deleteEvent(saved.objectId);
      else deleteReminder(saved.objectId);
      // deleteEvent/deleteReminder also cancel the persisted id; this direct cancel
      // keeps undo safe even if the persist write hadn't landed yet (no-throw, idempotent).
      await cancelNotification(saved.notificationId);
    },
    [deleteEvent, deleteReminder],
  );

  /**
   * Capture floor: stash raw words in the journal (used when anything upstream
   * fails). saveVoiceMemo never throws and returns null on any failure, so the
   * floor stays a floor — a recording that cannot be copied still saves its words.
   */
  const saveAsNote = useCallback(
    async (transcript: string, audio?: CaptureAudio): Promise<SavedCapture> => {
      const memo = audio ? await saveVoiceMemo(audio.uri, { ms: audio.ms }) : null;
      addNote('voice', transcript, memo ?? undefined);
      return {
        intent: { kind: 'note', content: transcript },
        description: describeCapture({ kind: 'note', content: transcript }),
        undoable: false,
        ...(memo ? { audio: memo } : {}),
      };
    },
    [addNote],
  );

  /**
   * Carry out a change the person confirmed. Returns `missing` rather than
   * throwing when the item is already gone — a suggestion can outlive the
   * thing it is about, and that is a sentence on screen, not a crash.
   */
  const applyChange = useCallback(
    async (intent: ChangeIntent): Promise<ChangeOutcome> => {
      const event = intent.store === 'events' ? calendar.events.find((e) => e.id === intent.id) : undefined;
      const reminder = intent.store === 'reminders' ? reminders.reminders.find((r) => r.id === intent.id) : undefined;
      const before = event ?? reminder;
      if (!before) return { ok: false, reason: 'missing' };

      if (intent.kind === 'delete') {
        if (event) calendar.deleteEvent(event.id);
        else reminders.deleteReminder(intent.id);
        return { ok: true, applied: { intent, before, objectId: intent.id, undoable: true } };
      }

      if (intent.kind === 'complete') {
        if (!reminder) return { ok: false, reason: 'unsupported' };
        if (reminder.completed !== intent.done) reminders.toggleComplete(reminder.id);
        return { ok: true, applied: { intent, before, objectId: reminder.id, undoable: true } };
      }

      // A move re-times the record, so its alarm has to be re-armed: cancel the
      // old one first or the phone rings at both times.
      await cancelNotification(before.notificationId);
      if (event) {
        const updates: Partial<CalendarEvent> = {
          ...(intent.to.date ? { date: intent.to.date } : {}),
          ...(intent.to.time ? { startTime: clockToHour(intent.to.time) } : {}),
          ...(intent.to.durationHours ? { duration: intent.to.durationHours } : {}),
        };
        calendar.updateEvent(event.id, updates);
        const notificationId = await scheduleEventReminder({ ...event, ...updates }).catch(() => null);
        if (notificationId) calendar.updateEvent(event.id, { notificationId });
        return { ok: true, applied: { intent, before, objectId: event.id, undoable: true, notificationId } };
      }

      if (!reminder) return { ok: false, reason: 'missing' };
      const updates: Partial<Reminder> = {
        ...(intent.to.date ? { date: intent.to.date } : {}),
        ...(intent.to.time ? { startTime: intent.to.time } : {}),
      };
      // A series has many pending fires, all tagged with the reminder id.
      await cancelRemindersFor(reminder.id).catch(() => 0);
      reminders.updateReminder(reminder.id, updates);
      const notificationId = await scheduleReminderNotification({ ...reminder, ...updates }).catch(() => null);
      if (notificationId) reminders.updateReminder(reminder.id, { notificationId });
      return { ok: true, applied: { intent, before, objectId: reminder.id, undoable: true, notificationId } };
    },
    [calendar, reminders],
  );

  /** Put a change back the way it was, alarms included. */
  const undoChange = useCallback(
    async (applied: AppliedChange): Promise<void> => {
      const { intent, before } = applied;
      await cancelNotification(applied.notificationId);
      if (intent.kind === 'delete') {
        if (intent.store === 'events') {
          const restored = calendar.addEvent(before as CalendarEvent);
          const notificationId = await scheduleEventReminder(restored).catch(() => null);
          if (notificationId) calendar.updateEvent(restored.id, { notificationId });
        } else {
          const r = before as Reminder;
          const restored = reminders.addReminder(r);
          const notificationId = await scheduleReminderNotification(restored).catch(() => null);
          if (notificationId) reminders.updateReminder(restored.id, { notificationId });
        }
        return;
      }
      if (intent.kind === 'complete') {
        const r = before as Reminder;
        const current = reminders.reminders.find((x) => x.id === r.id);
        if (current && current.completed !== r.completed) reminders.toggleComplete(r.id);
        return;
      }
      if (intent.store === 'events') {
        const e = before as CalendarEvent;
        calendar.updateEvent(e.id, { date: e.date, startTime: e.startTime, duration: e.duration });
        const notificationId = await scheduleEventReminder(e).catch(() => null);
        if (notificationId) calendar.updateEvent(e.id, { notificationId });
        return;
      }
      const r = before as Reminder;
      await cancelRemindersFor(r.id).catch(() => 0);
      reminders.updateReminder(r.id, { date: r.date, startTime: r.startTime });
      const notificationId = await scheduleReminderNotification(r).catch(() => null);
      if (notificationId) reminders.updateReminder(r.id, { notificationId });
    },
    [calendar, reminders],
  );

  return { saveCapture, undoCapture, saveAsNote, applyChange, undoChange };
}
