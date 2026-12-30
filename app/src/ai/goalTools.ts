import { getWeekEnd, getWeekStart } from '@/lib/calendarUtils';
import {
  STEP_MINUTES_MAX,
  STEP_TITLE_MAX,
  STEPS_PER_PLAN_MAX,
  elementHours,
  localDay,
  needDay,
  reviewGoals,
  stepProgress,
  stepsOf,
  type NewStep,
} from '@/lib/goals';
import type { CalendarEvent, Element } from '@/lib/types';
import { round1 } from '@/services/weekHours';
import type { Goal, GoalStep } from '@/state/RambleContext';
import type { Session } from '@/types/sessions';

import type { ToolOutcome } from './agent';

/**
 * The agent's hands on goals and their steps (Eli, 2026-12-16: "this app being
 * able to get your goals and break them down into actionable steps"). Pure:
 * useAgent hands in the stores, so each tool is tested without a provider.
 * Every change carries its Undo, the same as the calendar tools.
 */

export interface GoalControls {
  /** Latest goals and steps, not the render the run started from. */
  goals: () => Goal[];
  steps: () => GoalStep[];
  addGoal: (text: string, extra?: Partial<Omit<Goal, 'id' | 'text' | 'createdAt'>>) => Goal | null;
  removeGoal: (id: string) => void;
  addSteps: (goalId: string, steps: NewStep[]) => GoalStep[];
  updateStep: (id: string, updates: Partial<Omit<GoalStep, 'id' | 'goalId'>>) => void;
  removeSteps: (ids: string[]) => void;
  /** Puts removed steps back as they were, ids included: edit_step's Undo. */
  restoreSteps: (steps: GoalStep[]) => void;
  elements: Pick<Element, 'id' | 'name'>[];
  events: Pick<CalendarEvent, 'id' | 'date' | 'elementId' | 'duration'>[];
  sessions: Session[];
  /** Puts a block on the calendar the way add_event does. */
  createEvent: (e: { title: string; date: string; startTime: number; duration: number; elementId?: string }) => Promise<{
    id: string | null;
    undo?: () => Promise<void>;
  }>;
  now?: () => Date;
  /**
   * Skeypr Plus gate (src/lib/plusPolicy.ts): asked before a plan is saved.
   * 'plus_required' stops the save and opens the paywall. Absent means no gate.
   */
  claimPlan?: (goalId: string) => Promise<'ok' | 'plus_required'>;
  /** Show the Plus options; called when claimPlan says no. */
  needPlus?: () => void;
}

/** What the model reads when a goal needs Plus. The phone has already opened the options. */
export const PLUS_REQUIRED_TO_MODEL =
  'plus_required: this account has used its free goal plan, so planning this goal needs Skeypr Plus. Nothing was saved. The Skeypr Plus options are open on the phone now.';

export const GOAL_TOOLS = new Set(['list_goals', 'add_goal', 'plan_goal', 'schedule_step', 'edit_step', 'complete_step', 'review_goal']);

const TIME_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;
const GOAL_TEXT_MAX = 200;
/** Text the model reads back from the person's goals. */
const TEXT_TO_MODEL_MAX = 200;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const fail = (error: string): ToolOutcome => ({ result: { error }, isError: true });

function findGoal(ctl: GoalControls, input: Record<string, unknown>): Goal | undefined {
  const gid = str(input.goal_id);
  return gid ? ctl.goals().find((g) => g.id === gid) : undefined;
}

function clockToHour(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) + (m ?? 0) / 60;
}

function stepView(s: GoalStep) {
  return {
    id: s.id,
    title: s.title.slice(0, TEXT_TO_MODEL_MAX),
    ...(s.due ? { due: s.due } : {}),
    ...(s.sizeMinutes ? { size_minutes: s.sizeMinutes } : {}),
    done: s.done,
    ...(s.eventId ? { scheduled: true } : {}),
  };
}

function listGoals(ctl: GoalControls): ToolOutcome {
  const now = ctl.now?.() ?? new Date();
  const from = localDay(getWeekStart(now));
  const to = localDay(getWeekEnd(now));
  const steps = ctl.steps();
  const goals = ctl.goals().map((g) => {
    const el = g.elementId ? ctl.elements.find((e) => e.id === g.elementId) : undefined;
    const p = stepProgress(steps, g.id);
    return {
      id: g.id,
      goal: g.text.slice(0, TEXT_TO_MODEL_MAX),
      ...(g.why ? { why: g.why.slice(0, TEXT_TO_MODEL_MAX) } : {}),
      ...(el ? { category: el.name } : {}),
      target_hours_per_week: g.targetHoursPerWeek ?? null,
      hours_this_week: el ? round1(elementHours(el.id, from, to, ctl.events, ctl.sessions)) : null,
      steps_done: p.done,
      steps_total: p.total,
      steps: stepsOf(steps, g.id).map(stepView),
    };
  });
  return { result: { week: { from, to }, goals } };
}

function addGoal(ctl: GoalControls, input: Record<string, unknown>): ToolOutcome {
  const text = str(input.text)?.slice(0, GOAL_TEXT_MAX);
  if (!text) throw new Error('text is required');
  const category = str(input.category)?.toLowerCase();
  const el = category ? ctl.elements.find((e) => e.name.toLowerCase() === category) : undefined;
  const hours = num(input.target_hours_per_week);
  const why = str(input.why);
  const goal = ctl.addGoal(text, {
    ...(el ? { elementId: el.id } : {}),
    ...(hours !== undefined && hours > 0 ? { targetHoursPerWeek: Math.min(80, Math.round(hours * 2) / 2) } : {}),
    ...(why ? { why: why.slice(0, GOAL_TEXT_MAX) } : {}),
  });
  if (!goal) throw new Error('text is required');
  return {
    result: { ok: true, goal_id: goal.id, ...(category && !el ? { note: `no category named ${category}; saved without one` } : {}) },
    action: { label: `Goal: ${text}`, undo: async () => ctl.removeGoal(goal.id) },
  };
}

async function planGoal(ctl: GoalControls, input: Record<string, unknown>): Promise<ToolOutcome> {
  const goal = findGoal(ctl, input);
  if (!goal) return fail('no goal with that goal_id; call list_goals for the ids');
  if (!Array.isArray(input.steps) || input.steps.length === 0) throw new Error('steps must be a non empty array of { title, due, size_minutes }, every step in this one call');
  if (input.steps.length > STEPS_PER_PLAN_MAX) throw new Error(`at most ${STEPS_PER_PLAN_MAX} steps per call`);
  const wanted: NewStep[] = input.steps.map((raw, i) => {
    const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const title = str(s.title);
    if (!title) throw new Error(`steps[${i}].title is required`);
    const due = str(s.due) ? needDay(s.due, `steps[${i}].due`) : undefined;
    const size = num(s.size_minutes);
    return { title, ...(due ? { due } : {}), ...(size !== undefined ? { sizeMinutes: size } : {}) };
  });
  if (ctl.claimPlan && (await ctl.claimPlan(goal.id)) === 'plus_required') {
    ctl.needPlus?.();
    return fail(PLUS_REQUIRED_TO_MODEL);
  }
  const made = ctl.addSteps(goal.id, wanted);
  return {
    result: { ok: true, goal_id: goal.id, steps: made.map(stepView) },
    action: {
      label: `${made.length} ${made.length === 1 ? 'step' : 'steps'} for ${goal.text}`,
      undo: async () => ctl.removeSteps(made.map((s) => s.id)),
    },
  };
}

async function scheduleStep(ctl: GoalControls, input: Record<string, unknown>): Promise<ToolOutcome> {
  const sid = str(input.step_id);
  const step = sid ? ctl.steps().find((s) => s.id === sid) : undefined;
  if (!step) return fail('no step with that step_id; call list_goals for the ids');
  if (step.eventId && ctl.events.some((e) => e.id === step.eventId)) {
    return fail(`already on the calendar as event ${step.eventId}; use move_event to re-time it`);
  }
  const date = needDay(input.date);
  const raw = str(input.start_time);
  if (!raw || !TIME_RE.test(raw)) throw new Error('start_time must be HH:mm');
  const time = raw.length === 4 ? `0${raw}` : raw;
  const hours = num(input.duration_hours) ?? (step.sizeMinutes ? step.sizeMinutes / 60 : 1);
  const duration = Math.min(8, Math.max(0.25, hours));
  const goal = ctl.goals().find((g) => g.id === step.goalId);
  const created = await ctl.createEvent({
    title: step.title,
    date,
    startTime: clockToHour(time),
    duration,
    ...(goal?.elementId ? { elementId: goal.elementId } : {}),
  });
  if (!created.id) return fail('the calendar did not take it');
  const before = { eventId: step.eventId, due: step.due };
  ctl.updateStep(step.id, { eventId: created.id, due: date });
  return {
    result: { ok: true, step_id: step.id, event_id: created.id, date, start_time: time, duration_hours: duration },
    action: {
      label: `${step.title}, ${date} ${time}`,
      undo: async () => {
        await created.undo?.();
        ctl.updateStep(step.id, before);
      },
    },
  };
}

const isScheduled = (ctl: GoalControls, step: GoalStep): boolean => !!step.eventId && ctl.events.some((e) => e.id === step.eventId);

/** Revise one step in place, or take it out. Plans change; a second plan_goal only left the old steps behind. */
function editStep(ctl: GoalControls, input: Record<string, unknown>): ToolOutcome {
  const sid = str(input.step_id);
  const step = sid ? ctl.steps().find((s) => s.id === sid) : undefined;
  if (!step) return fail('no step with that step_id; call list_goals for the ids');
  if (input.remove === true) {
    if (isScheduled(ctl, step)) return fail(`on the calendar as event ${step.eventId}; take that off with delete_event first`);
    ctl.removeSteps([step.id]);
    return {
      result: { ok: true, step_id: step.id, removed: true },
      action: { label: `${step.title} removed`, undo: async () => ctl.restoreSteps([step]) },
    };
  }
  const updates: Partial<Pick<GoalStep, 'title' | 'due' | 'sizeMinutes'>> = {};
  const title = str(input.title);
  if (title) updates.title = title.slice(0, STEP_TITLE_MAX);
  if (str(input.due)) {
    if (isScheduled(ctl, step)) return fail(`on the calendar as event ${step.eventId}; re-time it with move_event and the step's date follows`);
    updates.due = needDay(input.due, 'due');
  }
  const size = num(input.size_minutes);
  if (size !== undefined) {
    if (size <= 0) throw new Error('size_minutes must be more than 0');
    updates.sizeMinutes = Math.min(STEP_MINUTES_MAX, Math.max(5, Math.round(size)));
  }
  if (Object.keys(updates).length === 0) throw new Error('give a title, size_minutes or due to change, or remove true');
  const before = { title: step.title, due: step.due, sizeMinutes: step.sizeMinutes };
  ctl.updateStep(step.id, updates);
  return {
    result: { ok: true, step: stepView({ ...step, ...updates }) },
    action: { label: `${updates.title ?? step.title} changed`, undo: async () => ctl.updateStep(step.id, before) },
  };
}

/**
 * A goal step's day follows its calendar block when the block moves. Returns
 * the Undo for the step, or undefined when no step is on that event.
 */
export function followBlock(ctl: Pick<GoalControls, 'steps' | 'updateStep'>, eventId: string, date: string): (() => void) | undefined {
  const step = ctl.steps().find((s) => s.eventId === eventId);
  if (!step || step.due === date) return undefined;
  const before = step.due;
  ctl.updateStep(step.id, { due: date });
  return () => ctl.updateStep(step.id, { due: before });
}

function completeStep(ctl: GoalControls, input: Record<string, unknown>): ToolOutcome {
  const sid = str(input.step_id);
  const step = sid ? ctl.steps().find((s) => s.id === sid) : undefined;
  if (!step) return fail('no step with that step_id; call list_goals for the ids');
  const done = input.done !== false;
  const before = { done: step.done, doneAt: step.doneAt };
  ctl.updateStep(step.id, { done, doneAt: done ? (ctl.now?.() ?? new Date()).toISOString() : undefined });
  return {
    result: { ok: true, step_id: step.id, done },
    action: { label: `${step.title} ${done ? 'done' : 'reopened'}`, undo: async () => ctl.updateStep(step.id, before) },
  };
}

function reviewGoal(ctl: GoalControls, input: Record<string, unknown>): ToolOutcome {
  const from = needDay(input.from, 'from');
  const to = needDay(input.to, 'to');
  if (to < from) throw new Error('to is before from');
  const gid = str(input.goal_id);
  const goals = gid ? ctl.goals().filter((g) => g.id === gid) : ctl.goals();
  if (gid && goals.length === 0) return fail('no goal with that goal_id; call list_goals for the ids');
  const reviews = reviewGoals({ goals, steps: ctl.steps(), events: ctl.events, sessions: ctl.sessions, from, to });
  return {
    result: {
      reviews: reviews.map((r) => ({ ...r, goal: r.goal.slice(0, TEXT_TO_MODEL_MAX), missed: r.missed.map((m) => ({ ...m, title: m.title.slice(0, TEXT_TO_MODEL_MAX) })) })),
    },
  };
}

/** One goal tool call. Throws on bad input, the same as the other tools; useAgent's loop turns that into an error result. */
export async function runGoalTool(name: string, input: Record<string, unknown>, ctl: GoalControls): Promise<ToolOutcome> {
  switch (name) {
    case 'list_goals':
      return listGoals(ctl);
    case 'add_goal':
      return addGoal(ctl, input);
    case 'plan_goal':
      return planGoal(ctl, input);
    case 'schedule_step':
      return scheduleStep(ctl, input);
    case 'edit_step':
      return editStep(ctl, input);
    case 'complete_step':
      return completeStep(ctl, input);
    case 'review_goal':
      return reviewGoal(ctl, input);
    default:
      return fail(`unknown tool ${name}`);
  }
}

/** The confirm card's line for a schedule_step call: the step and when, never an id. */
export function describeScheduleStep(input: Record<string, unknown>, steps: Pick<GoalStep, 'id' | 'title'>[]): string {
  const sid = str(input.step_id);
  const step = sid ? steps.find((s) => s.id === sid) : undefined;
  const when = [str(input.date), str(input.start_time)].filter(Boolean).join(' ');
  return [step?.title ?? sid ?? '', when].filter(Boolean).join(', ');
}
