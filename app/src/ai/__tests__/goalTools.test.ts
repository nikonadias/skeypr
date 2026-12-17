import { makeSteps } from '@/lib/goals';
import type { Goal, GoalStep } from '@/state/RambleContext';

import { AGENT_COMPOSER_MAX, AGENT_TOOLS, callsNeedingConfirm, framedResult } from '../agent';
import { queueAgentSend, takeQueuedSend } from '../agentHandoff';
import { GOAL_TOOLS, describeScheduleStep, followBlock, runGoalTool, type GoalControls } from '../goalTools';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

/** Stores as plain arrays, so every executor runs the way useAgent hands it the real ones. */
function harness(seed: { goals?: Goal[]; steps?: GoalStep[] } = {}) {
  let goals: Goal[] = seed.goals ?? [];
  let steps: GoalStep[] = seed.steps ?? [];
  let n = 0;
  const events: { id: string; date: string; elementId?: string; duration: number }[] = [];
  const created: Record<string, unknown>[] = [];
  const ctl: GoalControls = {
    goals: () => goals,
    steps: () => steps,
    addGoal: (text, extra) => {
      if (!text.trim()) return null;
      const g: Goal = { ...extra, id: `g${++n}`, text: text.trim(), createdAt: '2027-01-01T00:00:00.000Z' };
      goals = [...goals, g];
      return g;
    },
    removeGoal: (id) => {
      goals = goals.filter((g) => g.id !== id);
      steps = steps.filter((s) => s.goalId !== id);
    },
    addSteps: (goalId, list) => {
      const made = makeSteps(goalId, list, () => `s${++n}`);
      steps = [...steps, ...made];
      return made;
    },
    updateStep: (id, updates) => {
      steps = steps.map((s) => (s.id === id ? { ...s, ...updates } : s));
    },
    removeSteps: (ids) => {
      steps = steps.filter((s) => !ids.includes(s.id));
    },
    restoreSteps: (back) => {
      steps = [...steps, ...back.filter((s) => !steps.some((x) => x.id === s.id))];
    },
    elements: [{ id: 'el1', name: 'Study' }],
    events,
    sessions: [],
    createEvent: jest.fn(async (e) => {
      const id = `e${++n}`;
      created.push({ id, ...e });
      events.push({ id, date: e.date, duration: e.duration, ...(e.elementId ? { elementId: e.elementId } : {}) });
      return {
        id,
        undo: async () => {
          events.splice(events.findIndex((x) => x.id === id), 1);
        },
      };
    }),
    now: () => new Date(2027, 0, 6, 10),
  };
  return { ctl, created, events, goals: () => goals, steps: () => steps };
}

const spanish: Goal = { id: 'g1', text: 'Learn Spanish', createdAt: '2027-01-01T00:00:00.000Z', elementId: 'el1', targetHoursPerWeek: 3 };

describe('the tool table', () => {
  it('carries every goal tool, each with a schema', () => {
    const names = AGENT_TOOLS.map((t) => t.name);
    for (const name of GOAL_TOOLS) expect(names).toContain(name);
    const plan = AGENT_TOOLS.find((t) => t.name === 'plan_goal')!;
    expect((plan.input_schema.properties as Record<string, { items?: unknown }>).steps!.items).toBeTruthy();
  });

  it('scheduling a step always waits for the tap; planning and ticking do not', () => {
    const calls = [
      { id: 'a', name: 'schedule_step', input: { step_id: 's1' } },
      { id: 'b', name: 'plan_goal', input: {} },
      { id: 'c', name: 'complete_step', input: {} },
      { id: 'd', name: 'add_goal', input: {} },
    ];
    expect([...callsNeedingConfirm(calls, 0)]).toEqual(['a']);
  });

  it('what list_goals and review_goal hand back is labelled as data', () => {
    expect(framedResult('list_goals', { goals: [] })).toMatchObject({ data: { goals: [] } });
    expect(framedResult('review_goal', { reviews: [] })).toMatchObject({ data: { reviews: [] } });
  });
});

describe('add_goal', () => {
  it('saves the goal with its category and target, and Undo takes it back out', async () => {
    const h = harness();
    const out = await runGoalTool('add_goal', { text: ' Run a 10k ', target_hours_per_week: 2.3, category: 'study', why: 'Health' }, h.ctl);
    expect(out.result).toEqual({ ok: true, goal_id: 'g1' });
    expect(h.goals()[0]).toMatchObject({ text: 'Run a 10k', elementId: 'el1', targetHoursPerWeek: 2.5, why: 'Health' });
    await out.action!.undo!();
    expect(h.goals()).toEqual([]);
  });

  it('says so when the category does not exist, and refuses an empty goal', async () => {
    const h = harness();
    const out = await runGoalTool('add_goal', { text: 'Paint', category: 'Art' }, h.ctl);
    expect(out.result).toMatchObject({ ok: true, note: 'no category named art; saved without one' });
    expect(h.goals()[0]!.elementId).toBeUndefined();
    await expect(runGoalTool('add_goal', { text: '  ' }, h.ctl)).rejects.toThrow('text is required');
  });
});

describe('plan_goal', () => {
  it('saves the steps under the goal, and Undo removes exactly those', async () => {
    const h = harness({ goals: [spanish], steps: [{ id: 'old', goalId: 'g1', title: 'Pick an app', done: true }] });
    const out = await runGoalTool(
      'plan_goal',
      { goal_id: 'g1', steps: [{ title: 'Learn 20 words', due: '2027-01-07', size_minutes: 20 }, { title: 'Watch one show' }] },
      h.ctl,
    );
    expect(out.isError).toBeUndefined();
    expect(h.steps().map((s) => s.title)).toEqual(['Pick an app', 'Learn 20 words', 'Watch one show']);
    expect(h.steps()[1]).toMatchObject({ goalId: 'g1', due: '2027-01-07', sizeMinutes: 20, done: false });
    expect(out.action!.label).toBe('2 steps for Learn Spanish');
    await out.action!.undo!();
    expect(h.steps().map((s) => s.id)).toEqual(['old']);
  });

  it('refuses an unknown goal, an empty plan, a step with no title and a date that does not exist', async () => {
    const h = harness({ goals: [spanish] });
    expect((await runGoalTool('plan_goal', { goal_id: 'nope', steps: [{ title: 'x' }] }, h.ctl)).isError).toBe(true);
    await expect(runGoalTool('plan_goal', { goal_id: 'g1', steps: [] }, h.ctl)).rejects.toThrow('non empty');
    await expect(runGoalTool('plan_goal', { goal_id: 'g1', steps: [{ due: '2027-01-07' }] }, h.ctl)).rejects.toThrow('steps[0].title');
    await expect(runGoalTool('plan_goal', { goal_id: 'g1', steps: [{ title: 'x', due: '2027-02-30' }] }, h.ctl)).rejects.toThrow('steps[0].due');
    expect(h.steps()).toEqual([]);
  });
});

describe('schedule_step', () => {
  const planned: GoalStep = { id: 's1', goalId: 'g1', title: 'Learn 20 words', due: '2027-01-07', sizeMinutes: 30, done: false };

  it('puts the step on the calendar in the goal’s category, sized to the step, and links it', async () => {
    const h = harness({ goals: [spanish], steps: [planned] });
    const out = await runGoalTool('schedule_step', { step_id: 's1', date: '2027-01-08', start_time: '7:30' }, h.ctl);
    expect(h.created).toEqual([{ id: expect.any(String), title: 'Learn 20 words', date: '2027-01-08', startTime: 7.5, duration: 0.5, elementId: 'el1' }]);
    const eventId = h.created[0]!.id;
    expect(out.result).toMatchObject({ ok: true, step_id: 's1', event_id: eventId, date: '2027-01-08' });
    expect(h.steps()[0]).toMatchObject({ eventId, due: '2027-01-08' });
    await out.action!.undo!();
    expect(h.events).toEqual([]);
    expect(h.steps()[0]!.eventId).toBeUndefined();
    expect(h.steps()[0]!.due).toBe('2027-01-07');
  });

  it('will not book a step twice, and checks the time', async () => {
    const h = harness({ goals: [spanish], steps: [planned] });
    await runGoalTool('schedule_step', { step_id: 's1', date: '2027-01-08', start_time: '07:30' }, h.ctl);
    const again = await runGoalTool('schedule_step', { step_id: 's1', date: '2027-01-09', start_time: '07:30' }, h.ctl);
    expect(again.isError).toBe(true);
    expect(JSON.stringify(again.result)).toContain('move_event');
    await expect(runGoalTool('schedule_step', { step_id: 's1', date: '2027-01-09', start_time: '7pm' }, harness({ steps: [planned] }).ctl)).rejects.toThrow('HH:mm');
    expect((await runGoalTool('schedule_step', { step_id: 'x', date: '2027-01-09', start_time: '07:00' }, h.ctl)).isError).toBe(true);
  });

  it('the confirm card names the step and the slot, never an id', () => {
    expect(describeScheduleStep({ step_id: 's1', date: '2027-01-08', start_time: '07:30' }, [planned])).toBe('Learn 20 words, 2027-01-08 07:30');
  });
});

describe('edit_step', () => {
  const open: GoalStep = { id: 's1', goalId: 'g1', title: 'Learn 20 words', due: '2027-01-07', sizeMinutes: 30, done: false };
  const booked: GoalStep = { id: 's2', goalId: 'g1', title: 'Watch one episode', due: '2027-01-08', sizeMinutes: 45, done: false, eventId: 'e9' };

  it('changes the title, size and day in place, and Undo puts them back', async () => {
    const h = harness({ goals: [spanish], steps: [open] });
    const out = await runGoalTool('edit_step', { step_id: 's1', title: 'Learn 10 words', size_minutes: 15, due: '2027-01-09' }, h.ctl);
    expect(out.isError).toBeFalsy();
    expect(h.steps()[0]).toMatchObject({ id: 's1', title: 'Learn 10 words', sizeMinutes: 15, due: '2027-01-09' });
    await out.action!.undo!();
    expect(h.steps()[0]).toMatchObject({ title: 'Learn 20 words', sizeMinutes: 30, due: '2027-01-07' });
  });

  it('removes an unscheduled step, and Undo brings back the same step', async () => {
    const h = harness({ goals: [spanish], steps: [open] });
    const out = await runGoalTool('edit_step', { step_id: 's1', remove: true }, h.ctl);
    expect(h.steps()).toEqual([]);
    await out.action!.undo!();
    expect(h.steps()).toEqual([open]);
  });

  it('leaves a step that is on the calendar to move_event and delete_event', async () => {
    const h = harness({ goals: [spanish], steps: [booked] });
    h.events.push({ id: 'e9', date: '2027-01-08', duration: 0.75 });
    expect((await runGoalTool('edit_step', { step_id: 's2', remove: true }, h.ctl)).isError).toBe(true);
    expect((await runGoalTool('edit_step', { step_id: 's2', due: '2027-01-10' }, h.ctl)).isError).toBe(true);
    // Its title and size are still the step's own.
    expect((await runGoalTool('edit_step', { step_id: 's2', size_minutes: 30 }, h.ctl)).isError).toBeFalsy();
    expect(h.steps()[0]).toMatchObject({ sizeMinutes: 30, due: '2027-01-08' });
  });

  it('refuses an unknown step, an empty change and a size of nothing', async () => {
    const h = harness({ goals: [spanish], steps: [open] });
    expect((await runGoalTool('edit_step', { step_id: 'nope', title: 'x' }, h.ctl)).isError).toBe(true);
    await expect(runGoalTool('edit_step', { step_id: 's1' }, h.ctl)).rejects.toThrow(/title, size_minutes or due/);
    await expect(runGoalTool('edit_step', { step_id: 's1', size_minutes: 0 }, h.ctl)).rejects.toThrow(/more than 0/);
  });

  it('a moved block takes its step’s day with it, and gives the Undo', () => {
    const h = harness({ goals: [spanish], steps: [booked, open] });
    const undo = followBlock(h.ctl, 'e9', '2027-01-12');
    expect(h.steps().find((s) => s.id === 's2')!.due).toBe('2027-01-12');
    undo!();
    expect(h.steps().find((s) => s.id === 's2')!.due).toBe('2027-01-08');
    expect(followBlock(h.ctl, 'not-a-step-block', '2027-01-12')).toBeUndefined();
  });
});

describe('complete_step', () => {
  it('ticks the step with the time, and Undo puts it back as it was', async () => {
    const h = harness({ goals: [spanish], steps: [{ id: 's1', goalId: 'g1', title: 'Learn 20 words', done: false }] });
    const out = await runGoalTool('complete_step', { step_id: 's1', done: true }, h.ctl);
    expect(h.steps()[0]).toMatchObject({ done: true, doneAt: new Date(2027, 0, 6, 10).toISOString() });
    expect(out.action!.label).toBe('Learn 20 words done');
    await out.action!.undo!();
    expect(h.steps()[0]).toMatchObject({ done: false });
    expect(h.steps()[0]!.doneAt).toBeUndefined();
  });

  it('can reopen one', async () => {
    const h = harness({ steps: [{ id: 's1', goalId: 'g1', title: 'x', done: true, doneAt: '2027-01-02T00:00:00.000Z' }] });
    await runGoalTool('complete_step', { step_id: 's1', done: false }, h.ctl);
    expect(h.steps()[0]).toMatchObject({ done: false, doneAt: undefined });
  });
});

describe('list_goals and review_goal', () => {
  const steps: GoalStep[] = [
    { id: 's1', goalId: 'g1', title: 'Learn 20 words', due: '2027-01-04', done: true, doneAt: new Date(2027, 0, 4, 9).toISOString() },
    { id: 's2', goalId: 'g1', title: 'Watch one show', due: '2027-01-05', done: false, eventId: 'e9' },
  ];

  it('lists each goal with its steps, counts and this week’s hours', async () => {
    const h = harness({ goals: [spanish], steps });
    h.events.push({ id: 'e9', date: '2027-01-05', elementId: 'el1', duration: 1.5 });
    const out = await runGoalTool('list_goals', {}, h.ctl);
    expect(out.result).toEqual({
      week: { from: '2027-01-03', to: '2027-01-09' },
      goals: [
        {
          id: 'g1',
          goal: 'Learn Spanish',
          category: 'Study',
          target_hours_per_week: 3,
          hours_this_week: 1.5,
          steps_done: 1,
          steps_total: 2,
          steps: [
            { id: 's1', title: 'Learn 20 words', due: '2027-01-04', done: true },
            { id: 's2', title: 'Watch one show', due: '2027-01-05', done: false, scheduled: true },
          ],
        },
      ],
    });
  });

  it('reviews one goal or all of them over a range, and checks the range', async () => {
    const h = harness({ goals: [spanish, { id: 'g2', text: 'Read', createdAt: 'x' }], steps });
    const one = await runGoalTool('review_goal', { goal_id: 'g1', from: '2027-01-03', to: '2027-01-09' }, h.ctl);
    const reviews = (one.result as { reviews: Record<string, unknown>[] }).reviews;
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ planned: 2, done_of_planned: 1, missed: [{ id: 's2', title: 'Watch one show', due: '2027-01-05' }], target_hours: 3, actual_hours: 0 });
    const all = await runGoalTool('review_goal', { from: '2027-01-03', to: '2027-01-09' }, h.ctl);
    expect((all.result as { reviews: unknown[] }).reviews).toHaveLength(2);
    await expect(runGoalTool('review_goal', { from: '2027-01-09', to: '2027-01-03' }, h.ctl)).rejects.toThrow('before');
    expect((await runGoalTool('review_goal', { goal_id: 'nope', from: '2027-01-03', to: '2027-01-09' }, h.ctl)).isError).toBe(true);
  });
});

describe('the Goals screen handing words to the Add sheet', () => {
  it('is taken once, trimmed and capped, and blank is nothing', () => {
    queueAgentSend('  plan my next week  ');
    expect(takeQueuedSend()).toBe('plan my next week');
    expect(takeQueuedSend()).toBeNull();
    queueAgentSend('x'.repeat(AGENT_COMPOSER_MAX + 50));
    expect(takeQueuedSend()).toHaveLength(AGENT_COMPOSER_MAX);
    queueAgentSend('   ');
    expect(takeQueuedSend()).toBeNull();
  });
});
