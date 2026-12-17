import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useState } from 'react';

import type { TransKey } from '@/lib/translations';

/**
 * The time type questionnaire (Eli, 2026-11-04: "a Myers Briggs style
 * statement scale that yields a time profile"; 2026-11-05: "the questionnaire
 * so we can better understand our customers, then the suggestive features").
 *
 * Sixteen statements, four per axis, answered 1 (strongly disagree) to 5
 * (strongly agree). Each axis has two poles; half of its statements lean to
 * the first pole and half to the second, so a person who agrees with
 * everything lands in the middle instead of at an extreme. The result is a
 * four letter code (PMDS, INTG, ...) plus a strength per axis. It stays on
 * the phone; the Add agent gets a one paragraph English summary so what it
 * suggests, and when, fits the person.
 */

export type AxisId = 'structure' | 'energy' | 'focus' | 'recharge';
export type Pole = 'P' | 'I' | 'M' | 'N' | 'D' | 'T' | 'S' | 'G';
export type Answer = 1 | 2 | 3 | 4 | 5;

export interface Axis {
  id: AxisId;
  /** The pole a positive score lands on, and the other one. */
  poles: [Pole, Pole];
}

export interface Statement {
  id: string;
  axis: AxisId;
  /** Agreeing leans toward this pole. */
  pole: Pole;
  key: TransKey;
}

export const AXES: Axis[] = [
  { id: 'structure', poles: ['P', 'I'] },
  { id: 'energy', poles: ['M', 'N'] },
  { id: 'focus', poles: ['D', 'T'] },
  { id: 'recharge', poles: ['S', 'G'] },
];

export const STATEMENTS: Statement[] = [
  { id: 'a1', axis: 'structure', pole: 'P', key: 'tp.s.a1' },
  { id: 'b1', axis: 'energy', pole: 'M', key: 'tp.s.b1' },
  { id: 'c1', axis: 'focus', pole: 'D', key: 'tp.s.c1' },
  { id: 'd1', axis: 'recharge', pole: 'S', key: 'tp.s.d1' },
  { id: 'a2', axis: 'structure', pole: 'I', key: 'tp.s.a2' },
  { id: 'b2', axis: 'energy', pole: 'N', key: 'tp.s.b2' },
  { id: 'c2', axis: 'focus', pole: 'T', key: 'tp.s.c2' },
  { id: 'd2', axis: 'recharge', pole: 'G', key: 'tp.s.d2' },
  { id: 'a3', axis: 'structure', pole: 'P', key: 'tp.s.a3' },
  { id: 'b3', axis: 'energy', pole: 'M', key: 'tp.s.b3' },
  { id: 'c3', axis: 'focus', pole: 'D', key: 'tp.s.c3' },
  { id: 'd3', axis: 'recharge', pole: 'S', key: 'tp.s.d3' },
  { id: 'a4', axis: 'structure', pole: 'I', key: 'tp.s.a4' },
  { id: 'b4', axis: 'energy', pole: 'N', key: 'tp.s.b4' },
  { id: 'c4', axis: 'focus', pole: 'T', key: 'tp.s.c4' },
  { id: 'd4', axis: 'recharge', pole: 'G', key: 'tp.s.d4' },
];

/** The largest score one axis can reach: four statements, two points each way. */
export const AXIS_MAX = 8;

export type Answers = Record<string, Answer>;

export interface TimeProfile {
  version: 1;
  answers: Answers;
  completedAt: string;
}

export interface AxisResult {
  axis: AxisId;
  pole: Pole;
  /** Signed score, negative leans to the second pole. */
  score: number;
  /** 0 (dead centre) to 1 (every statement at the extreme). */
  strength: number;
}

export interface TimeType {
  code: string;
  axes: AxisResult[];
}

export const POLE_NAME_KEY: Record<Pole, TransKey> = {
  P: 'tp.pole.P',
  I: 'tp.pole.I',
  M: 'tp.pole.M',
  N: 'tp.pole.N',
  D: 'tp.pole.D',
  T: 'tp.pole.T',
  S: 'tp.pole.S',
  G: 'tp.pole.G',
};

export const POLE_DESC_KEY: Record<Pole, TransKey> = {
  P: 'tp.desc.P',
  I: 'tp.desc.I',
  M: 'tp.desc.M',
  N: 'tp.desc.N',
  D: 'tp.desc.D',
  T: 'tp.desc.T',
  S: 'tp.desc.S',
  G: 'tp.desc.G',
};

/** English, for the agent's system prompt (the model reasons in English; the reply follows the person's language). */
const POLE_EN: Record<Pole, { name: string; guidance: string }> = {
  P: { name: 'Planner', guidance: 'likes to know the day before it starts, so suggest blocks ahead of time' },
  I: { name: 'Improviser', guidance: 'wants room to move, so keep suggestions light and leave open space' },
  M: { name: 'Morning', guidance: 'sharpest before noon, so important work goes early' },
  N: { name: 'Night', guidance: 'sharpest late, so important work goes to the evening' },
  D: { name: 'Deep focus', guidance: 'one thing at a time, so suggest long blocks and guard them' },
  T: { name: 'Many threads', guidance: 'variety keeps them going, so suggest shorter blocks and mix them' },
  S: { name: 'Solo recharge', guidance: 'recharges alone, so protect quiet time like a meeting' },
  G: { name: 'Social recharge', guidance: 'recharges with people, so time with others goes on the calendar on purpose' },
};

export function isAnswer(v: unknown): v is Answer {
  return v === 1 || v === 2 || v === 3 || v === 4 || v === 5;
}

export function isComplete(answers: Answers): boolean {
  return STATEMENTS.every((s) => isAnswer(answers[s.id]));
}

/** Score the answers. Missing answers count as neutral, so a partial set still yields a type. */
export function scoreAnswers(answers: Answers): TimeType {
  const axes = AXES.map((axis) => {
    let score = 0;
    for (const s of STATEMENTS) {
      if (s.axis !== axis.id) continue;
      const a = answers[s.id];
      const lean = (isAnswer(a) ? a : 3) - 3;
      score += s.pole === axis.poles[0] ? lean : -lean;
    }
    const pole = score >= 0 ? axis.poles[0] : axis.poles[1];
    return { axis: axis.id, pole, score, strength: Math.min(1, Math.abs(score) / AXIS_MAX) };
  });
  return { code: axes.map((a) => a.pole).join(''), axes };
}

/** One English paragraph for the Add agent's system prompt. Null when there is no profile. */
export function timeTypeForAgent(profile: TimeProfile | null): string | null {
  if (!profile || !isComplete(profile.answers)) return null;
  const type = scoreAnswers(profile.answers);
  const names = type.axes.map((a) => POLE_EN[a.pole].name).join(', ');
  const guidance = type.axes
    .filter((a) => a.strength >= 0.25)
    .map((a) => POLE_EN[a.pole].guidance)
    .join('; ');
  return `Their time type, from the questionnaire: ${names} (${type.code}).${guidance ? ` Shape what you suggest and when to it: ${guidance}.` : ''}`;
}

// --- Storage ---------------------------------------------------------------------

const KEY = 'skeypr_time_profile';
const listeners = new Set<(p: TimeProfile | null) => void>();
let cached: TimeProfile | null | undefined;

export function parseProfile(raw: string | null): TimeProfile | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as Partial<TimeProfile>;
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

export async function loadTimeProfile(): Promise<TimeProfile | null> {
  if (cached !== undefined) return cached;
  try {
    cached = parseProfile(await AsyncStorage.getItem(KEY));
  } catch {
    cached = null;
  }
  return cached;
}

export async function saveTimeProfile(answers: Answers, now: Date = new Date()): Promise<TimeProfile> {
  const profile: TimeProfile = { version: 1, answers, completedAt: now.toISOString() };
  cached = profile;
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(profile));
  } catch {
    // kept for this run
  }
  for (const fn of listeners) fn(profile);
  return profile;
}

export async function clearTimeProfile(): Promise<void> {
  cached = null;
  try {
    await AsyncStorage.removeItem(KEY);
  } catch {
    // nothing to clear
  }
  for (const fn of listeners) fn(null);
}

/** Test seam: forget the in memory copy so the next load reads storage again. */
export function resetTimeProfileCache(): void {
  cached = undefined;
}

/** The stored profile and its type, live across screens. */
export function useTimeProfile(): { profile: TimeProfile | null; type: TimeType | null; loaded: boolean } {
  const [profile, setProfile] = useState<TimeProfile | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let alive = true;
    loadTimeProfile().then((p) => {
      if (!alive) return;
      setProfile(p);
      setLoaded(true);
    });
    const fn = (p: TimeProfile | null) => {
      if (alive) setProfile(p);
    };
    listeners.add(fn);
    return () => {
      alive = false;
      listeners.delete(fn);
    };
  }, []);
  const type = profile && isComplete(profile.answers) ? scoreAnswers(profile.answers) : null;
  return { profile, type, loaded };
}

export function useTimeProfileSummary(): string | null {
  const { profile } = useTimeProfile();
  return timeTypeForAgent(profile);
}

/** Stable callback for screens that write answers. */
export function useSaveTimeProfile(): (answers: Answers) => Promise<TimeProfile> {
  return useCallback((answers: Answers) => saveTimeProfile(answers), []);
}
