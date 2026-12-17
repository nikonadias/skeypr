import { heptagonPerimeter, progressDash } from '@/components/geometry/HeptagonProgress';
import { translate, type TransKey } from '@/lib/translations';
import type { Goal, GoalStep } from '@/state/RambleContext';
import type { Session } from '@/types/sessions';

import {
  STEPS_PER_PLAN_MAX,
  checkInPrompt,
  daysInRange,
  elementHours,
  lastWeekRange,
  makeSteps,
  needDay,
  nextStep,
  normalizeGoalSteps,
  reviewGoals,
  stepProgress,
  stepsOf,
} from '../goals';

jest.mock('react-native-svg', () => ({ __esModule: true, default: () => null, Polygon: () => null }));

let seq = 0;
const newId = () => `s${++seq}`;
const step = (over: Partial<GoalStep> & { id: string }): GoalStep => ({ goalId: 'g1', title: 'Do it', done: false, ...over });

describe('steps from storage', () => {
  it('an install from before 1.3 has none, and anything that is not a list is none', () => {
    expect(normalizeGoalSteps(undefined)).toEqual([]);
    expect(normalizeGoalSteps(null)).toEqual([]);
    expect(normalizeGoalSteps({ id: 'x' })).toEqual([]);
  });

  it('keeps the well formed, drops what has no id, goal or title, and cleans the rest', () => {
    const out = normalizeGoalSteps([
      { id: 'a', goalId: 'g1', title: ' Read ch 1 ', due: '2027-01-04', sizeMinutes: 30, done: true, doneAt: '2027-01-04T10:00:00.000Z', eventId: 'e1' },
      { id: 'b', goalId: 'g1', title: 'Bad date', due: '2027-02-30', sizeMinutes: -5, done: 'yes', doneAt: 'x' },
      { goalId: 'g1', title: 'no id' },
      { id: 'c', title: 'no goal' },
      { id: 'd', goalId: 'g1', title: '   ' },
      'junk',
      null,
    ]);
    expect(out).toEqual([
      { id: 'a', goalId: 'g1', title: 'Read ch 1', due: '2027-01-04', sizeMinutes: 30, done: true, doneAt: '2027-01-04T10:00:00.000Z', eventId: 'e1' },
      { id: 'b', goalId: 'g1', title: 'Bad date', done: false },
    ]);
  });
});

describe('making steps', () => {
  it('trims, skips blanks, keeps real dates and sane sizes', () => {
    const out = makeSteps(
      'g1',
      [
        { title: ' Outline ', due: '2027-01-05', sizeMinutes: 45 },
        { title: '' },
        { title: 'Draft', due: 'someday', sizeMinutes: 9999 },
        { title: 'Edit', sizeMinutes: 2 },
      ],
      newId,
    );
    expect(out.map((s) => s.title)).toEqual(['Outline', 'Draft', 'Edit']);
    expect(out[0]).toMatchObject({ goalId: 'g1', due: '2027-01-05', sizeMinutes: 45, done: false });
    expect(out[1]!.due).toBeUndefined();
    expect(out[1]!.sizeMinutes).toBe(480);
    expect(out[2]!.sizeMinutes).toBe(5);
    expect(new Set(out.map((s) => s.id)).size).toBe(3);
  });

  it('stops at the per plan ceiling', () => {
    const many = Array.from({ length: STEPS_PER_PLAN_MAX + 5 }, (_, i) => ({ title: `Step ${i}` }));
    expect(makeSteps('g1', many, newId)).toHaveLength(STEPS_PER_PLAN_MAX);
  });

  it('a due date the model sends has to exist', () => {
    expect(needDay('2027-01-04')).toBe('2027-01-04');
    expect(needDay('2027-01-04T09:00')).toBe('2027-01-04');
    expect(() => needDay('2027-02-30')).toThrow('not a real date');
    expect(() => needDay('soon')).toThrow('YYYY-MM-DD');
  });
});

describe('order and progress', () => {
  const steps = [
    step({ id: 'u1', title: 'Undated first' }),
    step({ id: 'd2', due: '2027-01-08' }),
    step({ id: 'd1', due: '2027-01-06', done: true }),
    step({ id: 'd3', due: '2027-01-08' }),
    step({ id: 'other', goalId: 'g2', due: '2027-01-01' }),
  ];

  it('dated steps by day, ties in planned order, undated last', () => {
    expect(stepsOf(steps, 'g1').map((s) => s.id)).toEqual(['d1', 'd2', 'd3', 'u1']);
  });

  it('the next step is the first one still open', () => {
    expect(nextStep(steps, 'g1')?.id).toBe('d2');
    expect(nextStep([], 'g1')).toBeUndefined();
  });

  it('progress counts only the goal’s own steps', () => {
    expect(stepProgress(steps, 'g1')).toEqual({ done: 1, total: 4, fraction: 0.25 });
    expect(stepProgress(steps, 'none')).toEqual({ done: 0, total: 0, fraction: 0 });
  });
});

describe('the review', () => {
  const goals: Goal[] = [
    { id: 'g1', text: 'Learn Spanish', createdAt: '2026-12-01T00:00:00.000Z', elementId: 'el1', targetHoursPerWeek: 7 },
    { id: 'g2', text: 'Read more', createdAt: '2026-12-01T00:00:00.000Z' },
  ];
  const local = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();
  const steps: GoalStep[] = [
    step({ id: 'a', due: '2027-01-04', done: true, doneAt: local(2027, 1, 4) }),
    step({ id: 'b', due: '2027-01-06' }),
    step({ id: 'c', due: '2027-01-20' }),
    // Done inside the range without having been planned for it.
    step({ id: 'd', done: true, doneAt: local(2027, 1, 5) }),
    step({ id: 'e', goalId: 'g2', due: '2027-01-05', done: true, doneAt: local(2027, 1, 9) }),
  ];
  const events = [
    { date: '2027-01-04', elementId: 'el1', duration: 1.5 },
    { date: '2027-01-11', elementId: 'el1', duration: 3 },
    { date: '2027-01-05', elementId: 'el2', duration: 2 },
  ];
  const sessions: Session[] = [
    { id: 's1', kind: 'study', label: 'Duolingo', startedAt: local(2027, 1, 6, 9), endedAt: local(2027, 1, 6, 10), source: 'manual', linkedElementId: 'el1' },
  ];

  it('counts days in an inclusive range', () => {
    expect(daysInRange('2027-01-04', '2027-01-10')).toBe(7);
    expect(daysInRange('2027-01-04', '2027-01-04')).toBe(1);
    expect(daysInRange('2027-01-10', '2027-01-04')).toBe(0);
  });

  it('hours come from events and tracked sessions on the goal’s category', () => {
    expect(elementHours('el1', '2027-01-04', '2027-01-10', events, sessions)).toBeCloseTo(2.5);
    expect(elementHours('el1', '2027-01-04', '2027-01-04', events, sessions)).toBeCloseTo(1.5);
  });

  it('planned against done, missed steps, and target against actual hours', () => {
    const [spanish, reading] = reviewGoals({ goals, steps, events, sessions, from: '2027-01-04', to: '2027-01-10' });
    expect(spanish).toEqual({
      goal_id: 'g1',
      goal: 'Learn Spanish',
      from: '2027-01-04',
      to: '2027-01-10',
      planned: 2,
      done_of_planned: 1,
      done_in_range: 2,
      missed: [{ id: 'b', title: 'Do it', due: '2027-01-06' }],
      target_hours: 7,
      actual_hours: 2.5,
    });
    // No category and no target: the hours are unknown, not zero.
    expect(reading).toMatchObject({ planned: 1, done_of_planned: 1, done_in_range: 1, target_hours: null, actual_hours: null });
  });

  it('spreads the weekly target over a shorter range', () => {
    const [r] = reviewGoals({ goals: [goals[0]!], steps: [], events, sessions, from: '2027-01-04', to: '2027-01-05' });
    expect(r!.target_hours).toBe(2);
  });

  it('the check in looks at the seven days that ended yesterday', () => {
    expect(lastWeekRange(new Date(2027, 0, 11, 8))).toEqual({ from: '2027-01-04', to: '2027-01-10' });
    expect(lastWeekRange(new Date(2027, 0, 1, 8))).toEqual({ from: '2026-12-25', to: '2026-12-31' });
  });

  it('the check in prompt carries last week in numbers and the ask', () => {
    const t = (key: TransKey) => translate('en', key);
    const text = checkInPrompt(reviewGoals({ goals, steps, events, sessions, from: '2027-01-04', to: '2027-01-10' }), t);
    expect(text).toBe(
      'Weekly check in. Last week: Learn Spanish: 1 of 2 steps done, 2.5h of 7h. Read more: 1 of 1 steps done. Plan my next week for my goals and show me the plan before anything goes on my calendar.',
    );
    expect(text).not.toMatch(/[—–·]| - /);
  });
});

describe('the heptagon progress', () => {
  it('draws the right share of the outline', () => {
    const p = heptagonPerimeter(10);
    expect(p).toBeCloseTo(60.74, 1);
    expect(progressDash(0.5, 10)).toBe(`${(p / 2).toFixed(2)} ${p.toFixed(2)}`);
    expect(progressDash(2, 10)).toBe(`${p.toFixed(2)} ${p.toFixed(2)}`);
    expect(progressDash(Number.NaN, 10)).toBe(`0.00 ${p.toFixed(2)}`);
  });
});
