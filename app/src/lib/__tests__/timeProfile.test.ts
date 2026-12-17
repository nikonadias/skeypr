import {
  AXES,
  STATEMENTS,
  isComplete,
  parseProfile,
  scoreAnswers,
  timeTypeForAgent,
  type Answers,
} from '@/lib/timeProfile';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

const all = (v: 1 | 2 | 3 | 4 | 5): Answers => Object.fromEntries(STATEMENTS.map((s) => [s.id, v])) as Answers;

/** Every statement answered toward the pole it leans to (5), or away from it (1). */
const leaning = (toward: 'first' | 'second'): Answers =>
  Object.fromEntries(
    STATEMENTS.map((s) => {
      const axis = AXES.find((a) => a.id === s.axis)!;
      const first = s.pole === axis.poles[0];
      const agree = (toward === 'first') === first;
      return [s.id, agree ? 5 : 1];
    }),
  ) as Answers;

describe('time type statements', () => {
  it('has sixteen statements, four per axis, two per pole', () => {
    expect(STATEMENTS).toHaveLength(16);
    for (const axis of AXES) {
      const mine = STATEMENTS.filter((s) => s.axis === axis.id);
      expect(mine).toHaveLength(4);
      expect(mine.filter((s) => s.pole === axis.poles[0])).toHaveLength(2);
      expect(mine.filter((s) => s.pole === axis.poles[1])).toHaveLength(2);
    }
  });
});

describe('scoreAnswers', () => {
  it('agreeing with everything lands in the middle, on the first poles', () => {
    const t = scoreAnswers(all(5));
    expect(t.code).toBe('PMDS');
    expect(t.axes.every((a) => a.score === 0 && a.strength === 0)).toBe(true);
  });
  it('leaning every statement to its first pole gives full strength first poles', () => {
    const t = scoreAnswers(leaning('first'));
    expect(t.code).toBe('PMDS');
    expect(t.axes.every((a) => a.strength === 1)).toBe(true);
  });
  it('leaning every statement to its second pole gives the second poles', () => {
    expect(scoreAnswers(leaning('second')).code).toBe('INTG');
  });
  it('treats a missing answer as neutral', () => {
    const partial = { ...leaning('second') };
    delete (partial as Record<string, unknown>).a2;
    delete (partial as Record<string, unknown>).a4;
    const t = scoreAnswers(partial);
    expect(isComplete(partial)).toBe(false);
    expect(t.axes[0]!.score).toBe(-4);
    expect(t.code).toBe('INTG');
  });
});

describe('timeTypeForAgent', () => {
  it('is null without a complete profile', () => {
    expect(timeTypeForAgent(null)).toBeNull();
    expect(timeTypeForAgent({ version: 1, answers: { a1: 5 }, completedAt: '' })).toBeNull();
  });
  it('names the type and the guidance in English', () => {
    const line = timeTypeForAgent({ version: 1, answers: leaning('second'), completedAt: '2026-11-05T00:00:00Z' })!;
    expect(line).toContain('(INTG)');
    expect(line).toContain('Improviser, Night, Many threads, Social recharge');
    expect(line).toContain('leave open space');
  });
  it('drops guidance for an axis near the centre', () => {
    const line = timeTypeForAgent({ version: 1, answers: all(5), completedAt: '' })!;
    expect(line).toContain('(PMDS)');
    expect(line).not.toContain('Shape what you suggest');
  });
});

describe('parseProfile', () => {
  it('keeps only valid answers and rejects other shapes', () => {
    expect(parseProfile(null)).toBeNull();
    expect(parseProfile('nope')).toBeNull();
    expect(parseProfile(JSON.stringify({ version: 2, answers: {} }))).toBeNull();
    const p = parseProfile(JSON.stringify({ version: 1, answers: { a1: 5, b1: 9, zz: 3 }, completedAt: 'x' }));
    expect(p).toEqual({ version: 1, answers: { a1: 5 }, completedAt: 'x' });
  });
});
