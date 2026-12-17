/**
 * Goal steps through the real RambleProvider: they persist under their own key
 * the way goals do, an install from before 1.3 starts with none, a malformed
 * step from disk is dropped instead of reaching the screen, removing a goal
 * takes its steps with it, and the agent's getters see a change at once.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///doc/',
  cacheDirectory: 'file:///cache/',
  getInfoAsync: jest.fn(async () => ({ exists: false })),
  makeDirectoryAsync: jest.fn(async () => undefined),
  copyAsync: jest.fn(async () => undefined),
  deleteAsync: jest.fn(async () => undefined),
  readDirectoryAsync: jest.fn(async () => []),
}));

/* eslint-disable import/first -- babel-plugin-jest-hoist lifts jest.mock() above these */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect } from 'react';
import renderer, { act } from 'react-test-renderer';

import { __resetPersistentStore } from '@/services/persistentStore';
import { SYNC } from '@/services/sync/specs';
import { RambleProvider, useRamble } from '../RambleContext';

const STEPS_KEY = 'skeypr_goal_steps';

type Api = ReturnType<typeof useRamble>;
let api: Api;

function Probe() {
  const ctx = useRamble();
  useEffect(() => {
    api = ctx;
  });
  return null;
}

async function mount() {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(
      <RambleProvider>
        <Probe />
      </RambleProvider>,
    );
  });
  return tree;
}

/** What landed on disk under the steps key, envelope or not. */
async function stored(): Promise<unknown[] | null> {
  const raw = await AsyncStorage.getItem(STEPS_KEY);
  if (!raw) return null;
  const parsed = JSON.parse(raw) as unknown;
  return Array.isArray(parsed) ? parsed : ((parsed as { data: unknown[] }).data ?? null);
}

beforeEach(async () => {
  jest.clearAllMocks();
  __resetPersistentStore();
  await AsyncStorage.clear();
});

describe('goal steps', () => {
  it('sync under their own store, beside goals', () => {
    expect(SYNC.goalSteps).toMatchObject({ name: 'goal_steps', key: STEPS_KEY, version: 1 });
  });

  it('an install from before 1.3 has goals and no steps, and both keep working', async () => {
    await AsyncStorage.setItem('skeypr_goals', JSON.stringify([{ id: 'g_old', text: 'old goal' }]));
    const tree = await mount();
    expect(api.goals).toHaveLength(1);
    expect(api.goalSteps).toEqual([]);
    act(() => {
      api.addSteps('g_old', [{ title: 'First step' }]);
    });
    expect(api.goalSteps.map((s) => s.title)).toEqual(['First step']);
    act(() => tree.unmount());
  });

  it('persist, survive a restart, and come back clean', async () => {
    const tree = await mount();
    let goalId = '';
    let stepIds: string[] = [];
    act(() => {
      goalId = api.addGoal('Learn Spanish', { targetHoursPerWeek: 3 })!.id;
      stepIds = api.addSteps(goalId, [{ title: 'Learn 20 words', due: '2027-01-07', sizeMinutes: 20 }, { title: 'Watch a show' }]).map((s) => s.id);
    });
    act(() => api.updateStep(stepIds[0]!, { done: true, doneAt: '2027-01-07T10:00:00.000Z', eventId: 'e1' }));
    await act(async () => {});
    expect(await stored()).toEqual([
      { id: stepIds[0], goalId, title: 'Learn 20 words', due: '2027-01-07', sizeMinutes: 20, done: true, doneAt: '2027-01-07T10:00:00.000Z', eventId: 'e1' },
      { id: stepIds[1], goalId, title: 'Watch a show', done: false },
    ]);
    act(() => tree.unmount());

    __resetPersistentStore();
    const again = await mount();
    expect(api.goalSteps.map((s) => s.title)).toEqual(['Learn 20 words', 'Watch a show']);
    expect(api.goals[0]).toMatchObject({ text: 'Learn Spanish', targetHoursPerWeek: 3 });
    act(() => again.unmount());
  });

  it('drop a malformed step from disk instead of rendering it', async () => {
    await AsyncStorage.setItem(
      STEPS_KEY,
      JSON.stringify([{ id: 'a', goalId: 'g1', title: 'Fine', done: false }, { id: 'b', title: 'no goal' }, { id: 'c', goalId: 'g1', title: '' }, { id: 'd', goalId: 'g1', title: 'Bad size', sizeMinutes: 'long', done: 'yes' }]),
    );
    const tree = await mount();
    expect(api.goalSteps).toEqual([
      { id: 'a', goalId: 'g1', title: 'Fine', done: false },
      { id: 'd', goalId: 'g1', title: 'Bad size', done: false },
    ]);
    act(() => tree.unmount());
  });

  it('go with their goal, and the agent’s getters see every change before the next render', async () => {
    const tree = await mount();
    act(() => {
      const g1 = api.addGoal('One')!;
      const g2 = api.addGoal('Two')!;
      // Same tick: no render between these and the reads.
      api.addSteps(g1.id, [{ title: 'a' }, { title: 'b' }]);
      api.addSteps(g2.id, [{ title: 'c' }]);
      expect(api.getGoals().map((g) => g.text)).toEqual(['One', 'Two']);
      expect(api.getGoalSteps()).toHaveLength(3);
    });
    const [one] = api.goals;
    act(() => api.removeGoal(one!.id));
    expect(api.goals.map((g) => g.text)).toEqual(['Two']);
    expect(api.goalSteps.map((s) => s.title)).toEqual(['c']);
    expect(api.getGoalSteps().map((s) => s.title)).toEqual(['c']);
    act(() => api.removeSteps([api.goalSteps[0]!.id]));
    expect(api.goalSteps).toEqual([]);
    expect(api.addGoal('   ')).toBeNull();
    act(() => tree.unmount());
  });
});
