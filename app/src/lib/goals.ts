import type { CalendarEvent } from '@/lib/types';
import type { TransKey } from '@/lib/translations';
import { aggregateWeekHours, round1 } from '@/services/weekHours';
import type { Goal, GoalStep } from '@/state/RambleContext';
import type { Session } from '@/types/sessions';

/**
 * Goals broken into steps: the pure half. The store lives in RambleContext,
 * the agent's hands in src/ai/goalTools.ts and the screen in src/app/goals.tsx;
 * everything they share that has no state of its own is here, so it is tested
 * without a provider.
 */

/** A step title is a short line. */
export const STEP_TITLE_MAX = 200;
/** One plan_goal call. More than this is a list nobody follows. */
export const STEPS_PER_PLAN_MAX = 30;
/** One sitting, at most. A bigger step is two steps. */
export const STEP_MINUTES_MAX = 8 * 60;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface NewStep {
  title: string;
  due?: string;
  sizeMinutes?: number;
}

const pad = (n: number) => (n < 10 ? `0${n}` : String(n));

/** A local day as YYYY-MM-DD. */
export function localDay(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** YYYY-MM-DD to local midnight. Null when it is not a real day. */
export function parseDay(s: string): Date | null {
  if (!DATE_RE.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  const out = new Date(y, m - 1, d);
  return out.getFullYear() === y && out.getMonth() === m - 1 && out.getDate() === d ? out : null;
}

/** A due date the model handed over, or a reason it was refused. */
export function needDay(v: unknown, field = 'date'): string {
  const s = typeof v === 'string' ? v.trim().slice(0, 10) : '';
  if (!DATE_RE.test(s)) throw new Error(`${field} must be YYYY-MM-DD`);
  if (!parseDay(s)) throw new Error(`${field} is not a real date`);
  return s;
}

function cleanMinutes(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return undefined;
  return Math.min(STEP_MINUTES_MAX, Math.max(5, Math.round(v)));
}

/**
 * Steps from storage or another device. A step without an id, a goal or a
 * title is dropped; every other field is checked and kept only when it is the
 * right shape. Old installs have no steps at all and come back as [].
 */
export function normalizeGoalSteps(data: unknown): GoalStep[] {
  if (!Array.isArray(data)) return [];
  const out: GoalStep[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue;
    const s = raw as Record<string, unknown>;
    if (typeof s.id !== 'string' || !s.id || typeof s.goalId !== 'string' || !s.goalId) continue;
    if (typeof s.title !== 'string' || !s.title.trim()) continue;
    const size = cleanMinutes(s.sizeMinutes);
    out.push({
      id: s.id,
      goalId: s.goalId,
      title: s.title.trim().slice(0, STEP_TITLE_MAX),
      ...(typeof s.due === 'string' && parseDay(s.due) ? { due: s.due } : {}),
      ...(size ? { sizeMinutes: size } : {}),
      done: s.done === true,
      ...(s.done === true && typeof s.doneAt === 'string' ? { doneAt: s.doneAt } : {}),
      ...(typeof s.eventId === 'string' && s.eventId ? { eventId: s.eventId } : {}),
    });
  }
  return out;
}

/** New steps under a goal, ids from `newId`. Blank titles are skipped, the rest trimmed and capped. */
export function makeSteps(goalId: string, inputs: NewStep[], newId: () => string): GoalStep[] {
  return inputs
    .filter((s) => typeof s.title === 'string' && s.title.trim())
    .slice(0, STEPS_PER_PLAN_MAX)
    .map((s, i) => {
      const size = cleanMinutes(s.sizeMinutes);
      return {
        id: `${newId()}_${i}`,
        goalId,
        title: s.title.trim().slice(0, STEP_TITLE_MAX),
        ...(s.due && parseDay(s.due) ? { due: s.due } : {}),
        ...(size ? { sizeMinutes: size } : {}),
        done: false,
      };
    });
}

/** A goal's steps, dated ones first by day, undated after, each group in the order planned. */
export function stepsOf(steps: GoalStep[], goalId: string): GoalStep[] {
  const mine = steps.filter((s) => s.goalId === goalId);
  return mine
    .map((s, i) => ({ s, i }))
    .sort((a, b) => {
      if (a.s.due && b.s.due) return a.s.due.localeCompare(b.s.due) || a.i - b.i;
      if (a.s.due) return -1;
      if (b.s.due) return 1;
      return a.i - b.i;
    })
    .map((x) => x.s);
}

/** The first step still open: what the person does next. */
export function nextStep(steps: GoalStep[], goalId: string): GoalStep | undefined {
  return stepsOf(steps, goalId).find((s) => !s.done);
}

/** Done over total, 0 when there is nothing planned. */
export function stepProgress(steps: GoalStep[], goalId: string): { done: number; total: number; fraction: number } {
  const mine = steps.filter((s) => s.goalId === goalId);
  const done = mine.filter((s) => s.done).length;
  return { done, total: mine.length, fraction: mine.length ? done / mine.length : 0 };
}

/** Days in an inclusive range of YYYY-MM-DD days. */
export function daysInRange(from: string, to: string): number {
  const a = parseDay(from);
  const b = parseDay(to);
  if (!a || !b || b < a) return 0;
  return Math.round((b.getTime() - a.getTime()) / 86_400_000) + 1;
}

/** Hours logged against one Element across an inclusive day range: events plus tracked sessions, the Your Data measure. */
export function elementHours(
  elementId: string,
  from: string,
  to: string,
  events: Pick<CalendarEvent, 'date' | 'elementId' | 'duration'>[],
  sessions: Session[],
): number {
  const start = parseDay(from);
  const endDay = parseDay(to);
  if (!start || !endDay) return 0;
  const end = new Date(endDay);
  end.setHours(23, 59, 59, 999);
  return aggregateWeekHours({ events, sessions, weekStart: start, weekEnd: end })[elementId]?.totalHours ?? 0;
}

export interface GoalReview {
  goal_id: string;
  goal: string;
  from: string;
  to: string;
  /** Steps due inside the range. */
  planned: number;
  /** Of those, how many are done. */
  done_of_planned: number;
  /** Steps ticked inside the range, planned for then or not. */
  done_in_range: number;
  /** Due inside the range and still open. */
  missed: { id: string; title: string; due: string }[];
  /** The weekly target spread over the range, when the goal has one. */
  target_hours: number | null;
  /** Hours on the goal's Element across the range, when it has one. */
  actual_hours: number | null;
}

/** Planned against done, and target against actual hours, for each goal over a day range. */
export function reviewGoals(opts: {
  goals: Goal[];
  steps: GoalStep[];
  events: Pick<CalendarEvent, 'date' | 'elementId' | 'duration'>[];
  sessions: Session[];
  from: string;
  to: string;
}): GoalReview[] {
  const { from, to } = opts;
  const days = daysInRange(from, to);
  const inRange = (day: string | undefined) => !!day && day >= from && day <= to;
  return opts.goals.map((g) => {
    const mine = opts.steps.filter((s) => s.goalId === g.id);
    const planned = mine.filter((s) => inRange(s.due));
    const doneInRange = mine.filter((s) => s.done && s.doneAt && inRange(localDay(new Date(s.doneAt))));
    const target = g.targetHoursPerWeek && g.targetHoursPerWeek > 0 ? round1((g.targetHoursPerWeek * days) / 7) : null;
    return {
      goal_id: g.id,
      goal: g.text,
      from,
      to,
      planned: planned.length,
      done_of_planned: planned.filter((s) => s.done).length,
      done_in_range: doneInRange.length,
      missed: planned.filter((s) => !s.done).map((s) => ({ id: s.id, title: s.title, due: s.due! })),
      target_hours: target,
      actual_hours: g.elementId ? round1(elementHours(g.elementId, from, to, opts.events, opts.sessions)) : null,
    };
  });
}

/** The seven days that ended yesterday: what a check in looks back on. */
export function lastWeekRange(now: Date = new Date()): { from: string; to: string } {
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const from = new Date(to.getFullYear(), to.getMonth(), to.getDate() - 6);
  return { from: localDay(from), to: localDay(to) };
}

/**
 * The words the weekly check in sends to the agent as the person: last week
 * in numbers, then the ask. Shown in the chat as their own message.
 */
export function checkInPrompt(reviews: GoalReview[], t: (key: TransKey) => string): string {
  const lines = reviews.map((r) => {
    let line = t('goals.checkInSteps')
      .replace('{goal}', () => r.goal)
      .replace('{d}', String(r.done_of_planned))
      .replace('{p}', String(r.planned));
    if (r.target_hours !== null && r.actual_hours !== null) {
      line += t('goals.checkInHours').replace('{a}', String(r.actual_hours)).replace('{t}', String(r.target_hours));
    }
    return `${line}.`;
  });
  return t('goals.checkInPrompt').replace('{summary}', () => lines.join(' '));
}
