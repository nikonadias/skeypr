import { router, type Href } from 'expo-router';
import { useCallback, useRef } from 'react';
import { isPlusFeature } from '@/lib/plusPolicy';
import { useAuth } from '@/state/AuthContext';
import { logAgentEvent } from '@/lib/agentLog';

import { isAppleHealthEvent } from '@/services/sync/specs';
import { useCalendar } from '@/state/CalendarContext';
import { useConnect } from '@/state/ConnectContext';
import { useOutreach } from '@/state/OutreachContext';
import { useRamble, type GoalStep } from '@/state/RambleContext';
import { useReminders } from '@/state/RemindersContext';
import { useSessions } from '@/state/SessionsContext';
import { Palette } from '@/theme/skeypr';

import { isoDate, type AgentCall, type AgentMessage, type ToolExecutor, type ToolOutcome } from './agent';
import { assistantName, findAssistant, listAssistants, manageAssistant } from './assistantTools';
import type { ConnectionSummary } from './connectClient';
import type { CaptureIntent } from './captureText';
import { needDuration, seriesDates } from './eventSeries';
import { GOAL_TOOLS, describeScheduleStep, followBlock, runGoalTool, type GoalControls } from './goalTools';
import type { PlaceholderTable } from './privacy';
import { getByoKey } from './byoKey';
import { claimGoalPlan } from './relayAccount';
import { useCaptureSaver } from './useCapture';

/**
 * The agent's hands: every tool in AGENT_TOOLS, run against the phone's own
 * stores. Creation goes through the capture registry (useCapture.HANDLERS)
 * so an event the agent adds schedules its alarm the same way a typed one
 * does; changes go through applyChange for the same reason. Each outcome
 * carries an Undo where the registry can give one.
 */

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** "09:30" to 9.5. The calendar stores starts as decimal hours. */
function clockToHour(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) + (m ?? 0) / 60;
}
/** 9.5 to "09:30". */
function hourToClock(h: number): string {
  const whole = Math.floor(h);
  const mins = Math.round((h - whole) * 60);
  return `${whole < 10 ? '0' : ''}${whole}:${mins < 10 ? '0' : ''}${mins}`;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;

export function needDate(v: unknown, field = 'date'): string {
  // The model sometimes sends a datetime ("2026-11-01T00:00") where a date was asked;
  // the day is what matters, so it is taken rather than refused.
  const s = str(v)?.slice(0, 10);
  if (!s || !DATE_RE.test(s)) throw new Error(`${field} must be YYYY-MM-DD`);
  // The shape alone lets 2026-13-45 through; a real date survives the round trip.
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  const real = new Date(y, m - 1, d);
  if (real.getFullYear() !== y || real.getMonth() !== m - 1 || real.getDate() !== d) throw new Error(`${field} is not a real date`);
  return s;
}
/** A title is a label. A longer one is somebody using it to carry something else. */
const TITLE_TO_MODEL_MAX = 200;
function needTime(v: unknown, field = 'time'): string {
  const s = str(v);
  if (!s || !TIME_RE.test(s)) throw new Error(`${field} must be HH:mm`);
  return s.length === 4 ? `0${s}` : s;
}

/** What the confirm card shows for one call. */
export interface CallSummary {
  kind: 'remove' | 'change' | 'brief' | 'disconnect' | 'schedule';
  title: string;
}

/** The real item a call points at, in words, so the card never shows an id. */
export function describeCall(
  call: AgentCall,
  events: { id: string; title: string; date: string }[],
  reminders: { id: string; title: string; date: string }[],
  connections: ConnectionSummary[] = [],
  steps: Pick<GoalStep, 'id' | 'title'>[] = [],
): CallSummary {
  if (call.name === 'schedule_step') return { kind: 'schedule', title: describeScheduleStep(call.input, steps) };
  if (call.name === 'direct_assistants') return { kind: 'brief', title: typeof call.input.text === 'string' ? call.input.text.trim() : '' };
  if (call.name === 'manage_assistant') {
    const found = findAssistant(connections, call.input);
    return { kind: 'disconnect', title: found.ok ? assistantName(found.connection) : String(call.input.name ?? call.input.id ?? '') };
  }
  const id = str(call.input.id);
  const hit = call.name.endsWith('_event') ? events.find((e) => e.id === id) : reminders.find((r) => r.id === id);
  const title = hit ? `${hit.title}, ${hit.date.slice(0, 10)}` : (id ?? '');
  return { kind: call.name.startsWith('delete_') ? 'remove' : 'change', title };
}

export function useAgentExecutor(): {
  execute: ToolExecutor;
  getHistory: () => AgentMessage[];
  setHistory: (h: AgentMessage[]) => void;
  /** Placeholder numbers for this conversation; lives as long as the transcript does. */
  placeholders: PlaceholderTable;
  describe: (call: AgentCall) => CallSummary;
} {
  const calendar = useCalendar();
  const reminders = useReminders();
  const outreach = useOutreach();
  const connect = useConnect();
  const ramble = useRamble();
  const { sessions } = useSessions();
  const { saveCapture, undoCapture, applyChange, undoChange } = useCaptureSaver();
  const { getIdToken } = useAuth();
  // The transcript across sends, kept here so the sheet never writes a ref it did not make.
  const history = useRef<AgentMessage[]>([]);
  const placeholders = useRef<PlaceholderTable>(new Map());
  const getHistory = useCallback(() => history.current, []);
  const setHistory = useCallback((h: AgentMessage[]) => {
    history.current = h;
  }, []);

  const create = useCallback(
    async (intent: CaptureIntent, label: string): Promise<ToolOutcome> => {
      const saved = await saveCapture(intent);
      return {
        result: { ok: true, id: saved.objectId ?? null, saved: saved.description },
        action: { label, ...(saved.undoable ? { undo: () => undoCapture(saved) } : {}) },
      };
    },
    [saveCapture, undoCapture],
  );

  /** The goal tools' view of the stores. A step's block lands the way add_event puts one: in the goal's category when it has one. */
  const goalControls = useCallback(
    (): GoalControls => ({
      goals: ramble.getGoals,
      steps: ramble.getGoalSteps,
      addGoal: ramble.addGoal,
      removeGoal: ramble.removeGoal,
      addSteps: ramble.addSteps,
      updateStep: ramble.updateStep,
      removeSteps: ramble.removeSteps,
      restoreSteps: ramble.restoreSteps,
      elements: calendar.elements,
      events: calendar.events,
      sessions,
      createEvent: async ({ title, date, startTime, duration, elementId }) => {
        const element = elementId ? calendar.elements.find((e) => e.id === elementId) : undefined;
        if (element) {
          const created = calendar.addEvent({ title, date, startTime, duration, color: element.color ?? Palette.greenDeep, elementId: element.id, source: 'ai' });
          return { id: created.id, undo: async () => calendar.deleteEvent(created.id) };
        }
        const saved = await saveCapture({ kind: 'event', title, date, startTime, duration });
        return { id: saved.objectId ?? null, ...(saved.undoable ? { undo: () => undoCapture(saved) } : {}) };
      },
      // Skeypr Plus: the relay counts the free goal per account.
      ...(isPlusFeature('goalPlanning')
        ? {
            claimPlan: async (goalId: string) => {
              // On the person's own Anthropic key the plan costs us nothing: no gate.
              if (await getByoKey()) return 'ok';
              const token = await getIdToken();
              return token ? claimGoalPlan(token, goalId) : 'ok';
            },
            needPlus: () => router.push('/plus?reason=goal' as Href),
          }
        : {}),
    }),
    [ramble, calendar, sessions, saveCapture, undoCapture, getIdToken],
  );

  const execute = useCallback<ToolExecutor>(
    async (name, input) => {
      if (GOAL_TOOLS.has(name)) return runGoalTool(name, input, goalControls());
      switch (name) {
        case 'get_schedule': {
          const from = needDate(input.from, 'from');
          const to = needDate(input.to, 'to');
          const events = calendar.events
            .filter((e) => !isAppleHealthEvent(e) && e.date.slice(0, 10) >= from && e.date.slice(0, 10) <= to)
            .sort((a, b) => a.date.localeCompare(b.date) || a.startTime - b.startTime)
            .map((e) => ({
              id: e.id,
              title: e.title.slice(0, TITLE_TO_MODEL_MAX),
              date: e.date.slice(0, 10),
              start_time: hourToClock(e.startTime),
              duration_hours: e.duration,
              ...(e.description ? { notes: e.description.slice(0, 140) } : {}),
              ...(e.completed ? { completed: true } : {}),
            }))
            // A whole month of a busy calendar is more than one turn should carry.
            .slice(0, 150);
          const rems = reminders.reminders
            .filter((r) => r.date.slice(0, 10) >= from && r.date.slice(0, 10) <= to)
            .sort((a, b) => a.date.localeCompare(b.date) || (a.startTime ?? '').localeCompare(b.startTime ?? ''))
            .map((r) => ({
              id: r.id,
              title: r.title.slice(0, TITLE_TO_MODEL_MAX),
              date: r.date.slice(0, 10),
              ...(r.startTime ? { time: r.startTime } : {}),
              kind: r.startTime && r.startTime !== '09:00' ? 'reminder' : 'task or reminder',
              done: r.completed,
              ...(r.recurrence && r.recurrence.type !== 'once' ? { repeats: r.recurrence.type } : {}),
            }))
            .slice(0, 150);
          return { result: { from, to, events, reminders: rems, ...(events.length === 150 || rems.length === 150 ? { truncated: 'ask for a narrower range' } : {}) } };
        }
        case 'add_event': {
          const title = str(input.title);
          if (!title) throw new Error('title is required');
          const date = needDate(input.date);
          const startTime = clockToHour(needTime(input.start_time, 'start_time'));
          const duration = needDuration(input.duration_hours);
          const dates = seriesDates(date, input.repeat);
          const category = str(input.category)?.toLowerCase();
          const element = category ? calendar.elements.find((e) => e.name.toLowerCase() === category) : undefined;
          const notes = str(input.notes);
          if (dates.length > 1) {
            // A series: one event per day, one Undo for the lot.
            const made: { id: string | null; undo?: () => Promise<void> }[] = [];
            for (const day of dates) {
              if (element) {
                const created = calendar.addEvent({ title, description: notes, date: day, startTime, duration, color: element.color ?? Palette.greenDeep, elementId: element.id, source: 'ai' });
                made.push({ id: created.id, undo: async () => calendar.deleteEvent(created.id) });
              } else {
                const saved = await saveCapture({ kind: 'event', title, date: day, startTime, duration, ...(notes ? { notes } : {}) });
                made.push({ id: saved.objectId ?? null, ...(saved.undoable ? { undo: () => undoCapture(saved) } : {}) });
              }
            }
            const ids = made.map((m) => m.id).filter((x): x is string => !!x);
            return {
              result: { ok: true, count: ids.length, first: dates[0], last: dates.at(-1), start_time: hourToClock(startTime), ids },
              action: {
                label: `${title}, ${ids.length} times from ${dates[0]} to ${dates.at(-1)}`,
                undo: async () => {
                  for (const m of made) await m.undo?.();
                },
              },
            };
          }
          if (element) {
            // The registry colours every event with the first category; a named
            // one is the person's own choice, so it is honoured here.
            const created = calendar.addEvent({
              title,
              description: notes,
              date,
              startTime,
              duration,
              color: element.color ?? Palette.greenDeep,
              elementId: element.id,
              source: 'ai',
            });
            return {
              result: { ok: true, id: created.id },
              action: { label: `${title}, ${date} ${hourToClock(startTime)}`, undo: async () => calendar.deleteEvent(created.id) },
            };
          }
          return create({ kind: 'event', title, date, startTime, duration, ...(notes ? { notes } : {}) }, `${title}, ${date} ${hourToClock(startTime)}`);
        }
        case 'add_reminder': {
          const title = str(input.title);
          if (!title) throw new Error('title is required');
          const date = needDate(input.date);
          const time = needTime(input.time);
          const rec = str(input.recurrence);
          const recurrence = rec === 'daily' || rec === 'weekly' || rec === 'monthly' || rec === 'yearly' ? rec : 'once';
          const notes = str(input.notes);
          return create({ kind: 'reminder', title, date, time, recurrence, ...(notes ? { notes } : {}) }, `${title}, ${date} ${time}`);
        }
        case 'add_task': {
          const title = str(input.title);
          if (!title) throw new Error('title is required');
          const date = str(input.date) ? needDate(input.date) : isoDate(new Date());
          return create({ kind: 'task', title, date }, `${title}, ${date}`);
        }
        case 'move_event': {
          const id = str(input.id);
          if (!id) throw new Error('id is required');
          const to = {
            ...(str(input.date) ? { date: needDate(input.date) } : {}),
            ...(str(input.start_time) ? { time: needTime(input.start_time, 'start_time') } : {}),
            ...(num(input.duration_hours) !== undefined ? { durationHours: needDuration(input.duration_hours) } : {}),
          };
          const out = await applyChange({ kind: 'move', store: 'events', id, to });
          if (!out.ok) return { result: { error: out.reason }, isError: true };
          const e = calendar.events.find((x) => x.id === id);
          // A goal step on this block keeps its day in step with it.
          const unfollow = to.date ? followBlock({ steps: ramble.getGoalSteps, updateStep: ramble.updateStep }, id, to.date) : undefined;
          return {
            result: { ok: true, id },
            action: {
              label: `${e?.title ?? 'Event'} moved`,
              undo: async () => {
                await undoChange(out.applied);
                unfollow?.();
              },
            },
          };
        }
        case 'move_reminder': {
          const id = str(input.id);
          if (!id) throw new Error('id is required');
          const to = {
            ...(str(input.date) ? { date: needDate(input.date) } : {}),
            ...(str(input.time) ? { time: needTime(input.time) } : {}),
          };
          const out = await applyChange({ kind: 'move', store: 'reminders', id, to });
          if (!out.ok) return { result: { error: out.reason }, isError: true };
          const r = reminders.reminders.find((x) => x.id === id);
          return { result: { ok: true, id }, action: { label: `${r?.title ?? 'Reminder'} moved`, undo: () => undoChange(out.applied) } };
        }
        case 'rename_event': {
          const id = str(input.id);
          if (!id) throw new Error('id is required');
          const e = calendar.events.find((x) => x.id === id);
          if (!e) return { result: { error: 'missing' }, isError: true };
          const title = str(input.title);
          const notes = str(input.notes);
          calendar.updateEvent(id, { ...(title ? { title } : {}), ...(notes !== undefined ? { description: notes } : {}) });
          return {
            result: { ok: true, id },
            action: { label: `${e.title} renamed`, undo: async () => calendar.updateEvent(id, { title: e.title, description: e.description }) },
          };
        }
        case 'delete_event':
        case 'delete_reminder': {
          const id = str(input.id);
          if (!id) throw new Error('id is required');
          const store = name === 'delete_event' ? 'events' : 'reminders';
          const before = store === 'events' ? calendar.events.find((x) => x.id === id) : reminders.reminders.find((x) => x.id === id);
          const out = await applyChange({ kind: 'delete', store, id });
          if (!out.ok) return { result: { error: out.reason }, isError: true };
          return { result: { ok: true, id }, action: { label: `${before?.title ?? 'Item'} removed`, undo: () => undoChange(out.applied) } };
        }
        case 'complete_reminder': {
          const id = str(input.id);
          if (!id) throw new Error('id is required');
          const done = input.done !== false;
          const out = await applyChange({ kind: 'complete', store: 'reminders', id, done });
          if (!out.ok) return { result: { error: out.reason }, isError: true };
          const r = reminders.reminders.find((x) => x.id === id);
          return { result: { ok: true, id }, action: { label: `${r?.title ?? 'Reminder'} ${done ? 'done' : 'reopened'}`, undo: () => undoChange(out.applied) } };
        }
        case 'find_contacts': {
          const q = (str(input.query) ?? '').toLowerCase();
          const hits = outreach.contacts
            .filter((c) => !q || c.name.toLowerCase().includes(q) || (c.company ?? '').toLowerCase().includes(q))
            .slice(0, 20)
            .map((c) => ({
              id: c.id,
              name: c.name,
              ...(c.company ? { company: c.company } : {}),
              ...(c.phones.length ? { phone: c.phones[0] } : {}),
              ...(c.emails.length ? { email: c.emails[0] } : {}),
              list: outreach.lists.find((l) => l.id === c.listId)?.name,
            }));
          return { result: { contacts: hits } };
        }
        case 'add_contact': {
          const nameStr = str(input.name);
          if (!nameStr) throw new Error('name is required');
          const followUp = str(input.follow_up) ? needDate(input.follow_up, 'follow_up') : undefined;
          return create(
            {
              kind: 'contact',
              name: nameStr,
              company: str(input.company),
              phone: str(input.phone),
              email: str(input.email),
              note: str(input.note),
              list: str(input.list),
              ...(followUp ? { followUpDate: followUp } : {}),
            },
            `${nameStr} saved`,
          );
        }
        case 'add_note': {
          const content = str(input.content);
          if (!content) throw new Error('content is required');
          return create({ kind: 'note', content }, 'Noted');
        }
        case 'direct_assistants': {
          // Outward only. The relay refuses an agent token at this route, and no
          // connected assistant has a tool that writes here.
          const text = typeof input.text === 'string' ? input.text.trim() : '';
          const before = connect.directions?.text ?? '';
          const next = input.append === true && before ? `${before} ${text}`.trim() : text;
          const ok = await connect.setDirections(next);
          if (!ok) return { result: { error: 'Skeypr could not reach the relay to save the directions. Sign in and try again.' }, isError: true };
          if (text) void logAgentEvent({ from: 'you', kind: 'brief', text });
          return {
            result: { ok: true, directions: next || null, connected_assistants: connect.connections.map((c) => assistantName(c)) },
            action: { label: next ? 'Assistants briefed' : 'Directions cleared', undo: async () => void (await connect.setDirections(before)) },
          };
        }
        case 'list_assistants':
          return { result: { assistants: listAssistants(connect.connections, connect.proposals, connect.activity) } };
        case 'manage_assistant':
          return manageAssistant(connect, input);
        default:
          return { result: { error: `unknown tool ${name}` }, isError: true };
      }
    },
    [calendar, reminders, outreach, connect, ramble, create, saveCapture, undoCapture, applyChange, undoChange, goalControls],
  );

  const describe = useCallback(
    (call: AgentCall) => describeCall(call, calendar.events, reminders.reminders, connect.connections, ramble.getGoalSteps()),
    [calendar.events, reminders.reminders, connect.connections, ramble],
  );

  return { execute, getHistory, setHistory, placeholders: placeholders.current, describe };
}
