import { PAIRS, PAIR_MAX, STATEMENTS, clarityOf, isComplete, parseProfile, scoreAnswers, type Answer, type Answers } from '@/lib/typeProfile';
import { translate } from '@/lib/translations';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

const all = (pick: (letter: string) => Answer): Answers => Object.fromEntries(STATEMENTS.map((s) => [s.id, pick(s.letter)]));

describe('the type questionnaire', () => {
  it('has thirty two statements, four leaning to each letter, and words for each in both languages', () => {
    expect(STATEMENTS).toHaveLength(32);
    for (const p of PAIRS) for (const l of p.letters) expect(STATEMENTS.filter((s) => s.letter === l && s.pair === p.id)).toHaveLength(4);
    for (const s of STATEMENTS) for (const lang of ['en', 'es'] as const) expect(translate(lang, s.key)).not.toBe(s.key);
  });
  it('never asks about the same pair twice in a row', () => {
    for (let i = 1; i < STATEMENTS.length; i++) expect(STATEMENTS[i]!.pair).not.toBe(STATEMENTS[i - 1]!.pair);
  });
  it('lands in the middle for someone who agrees with everything', () => {
    const r = scoreAnswers(all(() => 5));
    expect(r.pairs.every((p) => p.score === 0 && p.clarity === 1)).toBe(true);
  });
  it('scores each pair on its own, to the full range', () => {
    const r = scoreAnswers(all((l) => ('INFP'.includes(l) ? 5 : 1)));
    expect(r.code).toBe('INFP');
    expect(r.pairs.every((p) => Math.abs(p.score) === PAIR_MAX && p.clarity === 4)).toBe(true);
    expect(scoreAnswers(all((l) => ('ESTJ'.includes(l) ? 4 : 2))).code).toBe('ESTJ');
  });
  it('names how clear a lean is', () => {
    expect([0, 0.19, 0.2, 0.44, 0.45, 0.69, 0.7, 1].map(clarityOf)).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
  });
  it('keeps a half finished set and knows it is not complete', () => {
    const half: Answers = { E1: 4, S1: 2 };
    expect(isComplete(half)).toBe(false);
    expect(parseProfile(JSON.stringify({ version: 1, answers: { ...half, bogus: 9 }, completedAt: '' }))!.answers).toEqual(half);
    expect(parseProfile('not json')).toBeNull();
  });
});
