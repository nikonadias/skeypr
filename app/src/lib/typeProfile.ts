import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useState } from 'react';

import type { TransKey } from '@/lib/translations';

/**
 * The type questionnaire (Eli, 2026-11-18: "build an intro and then the
 * questionnaire that will be based off of Myers Briggs tests ... how the
 * results are factored and how those type of people would respond ... i want
 * to know their learning styles").
 *
 * What was looked up, and what follows from it:
 *
 * - The real instrument sorts a person on four pairs from Jung's theory of
 *   types: Extraversion or Introversion (where energy comes from), Sensing or
 *   Intuition (how things are taken in), Thinking or Feeling (how decisions
 *   are made), Judging or Perceiving (how the outer world is handled). Each
 *   pair is scored on its own and the four letters make one of sixteen types.
 *   Its results also carry a clarity for each pair (Slight, Moderate, Clear,
 *   Very Clear), which says how consistently a person chose one side, never
 *   how much of the trait they have or how good they are at anything.
 * - Its questions are copyrighted and its name is a trademark, so neither is
 *   in this app. The best known open alternative (the Open Extended Jungian
 *   Type Scales) is licensed non commercial, so its items are not here
 *   either. Every statement below was written for Skeypr.
 * - Learning advice by type is a rule of thumb, not a proven result. The
 *   words on the result screen say "tend to" for that reason.
 *
 * Thirty two statements, eight per pair, four leaning to each side, answered
 * 1 (strongly disagree) to 5 (strongly agree). Balanced, so agreeing with
 * everything lands in the middle. A pair's score is the lean toward its first
 * letter minus the lean toward its second, from -16 to 16.
 *
 * This is a different thing from lib/timeProfile.ts (the sixteen statement
 * time type, an early feature): that one is Skeypr's own four axes about
 * time; this one is the classic four pairs.
 */

export type PairId = 'energy' | 'intake' | 'decide' | 'world';
export type Letter = 'E' | 'I' | 'S' | 'N' | 'T' | 'F' | 'J' | 'P';
export type Answer = 1 | 2 | 3 | 4 | 5;
export type Clarity = 1 | 2 | 3 | 4;

export interface Pair {
  id: PairId;
  /** The letter a positive score lands on, and the other one. */
  letters: [Letter, Letter];
}

export interface Statement {
  id: string;
  pair: PairId;
  /** Agreeing leans toward this letter. */
  letter: Letter;
  key: TransKey;
}

export const PAIRS: Pair[] = [
  { id: 'energy', letters: ['E', 'I'] },
  { id: 'intake', letters: ['S', 'N'] },
  { id: 'decide', letters: ['T', 'F'] },
  { id: 'world', letters: ['J', 'P'] },
];

const ROUND: [PairId, Letter][] = [
  ['energy', 'E'],
  ['intake', 'S'],
  ['decide', 'T'],
  ['world', 'J'],
  ['energy', 'I'],
  ['intake', 'N'],
  ['decide', 'F'],
  ['world', 'P'],
];

/** Four rounds of eight, one statement per letter each round, so no pair comes up twice in a row. */
export const STATEMENTS: Statement[] = [1, 2, 3, 4].flatMap((n) =>
  ROUND.map(([pair, letter]) => ({ id: `${letter}${n}`, pair, letter, key: `ty.s.${letter}${n}` as TransKey })),
);

/** The largest score one pair can reach: four statements each way, two points each. */
export const PAIR_MAX = 16;

export type Answers = Record<string, Answer>;

export interface TypeProfile {
  version: 1;
  answers: Answers;
  completedAt: string;
}

export interface PairResult {
  pair: PairId;
  letter: Letter;
  /** Signed score, negative leans to the second letter. */
  score: number;
  /** 0 (dead centre) to 1 (every statement at the extreme). */
  strength: number;
  /** 1 slight, 2 moderate, 3 clear, 4 very clear. */
  clarity: Clarity;
}

export interface TypeResult {
  code: string;
  pairs: PairResult[];
}

const key = (prefix: string) => (l: Letter) => `${prefix}.${l}` as TransKey;
export const LETTER_NAME_KEY = key('ty.name');
export const LETTER_DESC_KEY = key('ty.desc');
export const LETTER_LEARN_KEY = key('ty.learn');
export const LETTER_PLAN_KEY = key('ty.plan');
export const CLARITY_KEY = (c: Clarity) => `ty.clarity.${c}` as TransKey;

export function isAnswer(v: unknown): v is Answer {
  return v === 1 || v === 2 || v === 3 || v === 4 || v === 5;
}

export function isComplete(answers: Answers): boolean {
  return STATEMENTS.every((s) => isAnswer(answers[s.id]));
}

export function clarityOf(strength: number): Clarity {
  return strength < 0.2 ? 1 : strength < 0.45 ? 2 : strength < 0.7 ? 3 : 4;
}

/** Score the answers. A missing answer counts as the middle. A dead even pair goes to its first letter, at the lowest clarity. */
export function scoreAnswers(answers: Answers): TypeResult {
  const pairs = PAIRS.map((pair) => {
    let score = 0;
    for (const s of STATEMENTS) {
      if (s.pair !== pair.id) continue;
      const a = answers[s.id];
      const lean = (isAnswer(a) ? a : 3) - 3;
      score += s.letter === pair.letters[0] ? lean : -lean;
    }
    const strength = Math.min(1, Math.abs(score) / PAIR_MAX);
    return { pair: pair.id, letter: score >= 0 ? pair.letters[0] : pair.letters[1], score, strength, clarity: clarityOf(strength) };
  });
  return { code: pairs.map((p) => p.letter).join(''), pairs };
}

// --- Storage ---------------------------------------------------------------------

const KEY = 'skeypr_type_profile';
const listeners = new Set<(p: TypeProfile | null) => void>();
let cached: TypeProfile | null | undefined;

export function parseProfile(raw: string | null): TypeProfile | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as Partial<TypeProfile>;
    if (!j || j.version !== 1 || typeof j.answers !== 'object' || !j.answers) return null;
    const answers: Answers = {};
    for (const s of STATEMENTS) {
      const v = (j.answers as Record<string, unknown>)[s.id];
      if (isAnswer(v)) answers[s.id] = v;
    }
    return { version: 1, answers, completedAt: typeof j.completedAt === 'string' ? j.completedAt : '' };
  } catch {
    return null;
  }
}

export async function loadTypeProfile(): Promise<TypeProfile | null> {
  if (cached !== undefined) return cached;
  try {
    cached = parseProfile(await AsyncStorage.getItem(KEY));
  } catch {
    cached = null;
  }
  return cached;
}

/** Saved after every answer, so leaving half way keeps the place. */
export async function saveTypeProfile(answers: Answers, now: Date = new Date()): Promise<TypeProfile> {
  const profile: TypeProfile = { version: 1, answers, completedAt: isComplete(answers) ? now.toISOString() : '' };
  cached = profile;
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(profile));
  } catch {
    // kept for this run
  }
  for (const fn of listeners) fn(profile);
  return profile;
}

export function useTypeProfile(): { profile: TypeProfile | null; loaded: boolean } {
  const [state, setState] = useState<{ profile: TypeProfile | null; loaded: boolean }>({ profile: cached ?? null, loaded: cached !== undefined });
  useEffect(() => {
    let live = true;
    void loadTypeProfile().then((profile) => {
      if (live) setState({ profile, loaded: true });
    });
    const fn = (profile: TypeProfile | null) => setState({ profile, loaded: true });
    listeners.add(fn);
    return () => {
      live = false;
      listeners.delete(fn);
    };
  }, []);
  return state;
}

export function useSaveTypeProfile(): (answers: Answers) => Promise<TypeProfile> {
  return useCallback((answers: Answers) => saveTypeProfile(answers), []);
}

/** For tests. */
export function resetTypeProfileCache(): void {
  cached = undefined;
}
