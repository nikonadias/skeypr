import { router, type Href } from 'expo-router';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { hasCompletedAiOnboarding } from '@/ai/privacy';
import { markTourDone } from '@/lib/onboardingFlags';
import type { TransKey } from '@/lib/translations';
import { notifyFeedback } from '@/services/haptics';

/**
 * Game-style guided tour ("Skeypr talks to you").
 *
 * State machine for the walkthrough rendered by
 * src/components/tour/TourOverlay.tsx (mounted once in src/app/_layout.tsx,
 * drawn above every sheet).
 *
 * Eli, 2026-11-18: "we need the tutorial to go through everything and i want
 * it to be built so it feels like a video game walk through and then lets add
 * a voice to it too". So it runs in four levels. A level is a run of steps of
 * three kinds:
 * - a line that is read (the app dims, Next moves on);
 * - a move the person makes (the control lights up, the app is usable, and
 *   the step clears itself with a "Done" the moment they make it);
 * - a screen the guide opens for them (the sheet comes up, lightly dimmed so
 *   it can be seen, and the line says what it is for).
 * Every line is also spoken (src/services/tourVoice.ts).
 *
 * start() is exported via useTour() so Settings can run it again; finishing
 * or skipping persists 'skeypr_tour_done' so it never launches by itself
 * twice. When it ends and the AI privacy onboarding has not been completed,
 * the /onboarding consent modal is pushed, as before.
 */

export interface TourStep {
  /** What Skeypr says (translations.ts key, en + es). */
  textKey: TransKey;
  /** Which level this step belongs to, from 1. Never goes down along the list. */
  level: number;
  /** Navigate here before showing the bubble (omit = stay put). */
  route?: Href;
  /** Every sheet comes down and the calendar is in front again. */
  home?: boolean;
  /**
   * A screen the guide opens for the person. It is pushed as a sheet; the one
   * the guide opened for the step before is lifted off first, so the walk
   * never piles sheets up.
   */
  open?: Href;
  /** The screen under the bubble is what this step is about: dim it only a little. */
  show?: boolean;
  /**
   * The person does this step themselves. The name of the thing they have to
   * do: the app says it happened with tourSignal(), and the tour moves on.
   * While it waits the overlay stops blocking, so the app can be used.
   */
  waitFor?: string;
  /**
   * The control this step is about: everything else dims a little and a ring
   * pulses on it. The control reports where it is with useTourTarget().
   */
  target?: string;
  /** A gesture drawn on the screen for the person to copy. */
  gesture?: 'swipe';
  /** The bubble sits at the top, clear of the controls at the bottom of the calendar. */
  top?: boolean;
}

export type TourRect = { x: number; y: number; w: number; h: number };
const targets = new Map<string, TourRect>();
const targetListeners = new Set<() => void>();

/**
 * For a control the tour points at: spread the result on it. It measures
 * itself in the window whenever it is laid out, so the tour can ring it.
 */
export function useTourTarget(name: string) {
  // Loosely typed: it is handed to plain Views and to the app's Pressable alike,
  // and all that is asked of either is measureInWindow.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ref = useRef<any>(null);
  const onLayout = useCallback(() => {
    ref.current?.measureInWindow?.((x: number, y: number, w: number, h: number) => {
      if (!(w > 0 && h > 0)) return;
      targets.set(name, { x, y, w, h });
      for (const fn of targetListeners) fn();
    });
  }, [name]);
  return { ref, onLayout };
}

/** Where a named control is, or null while it has not been laid out. */
export function useTourTargetRect(name: string | undefined): TourRect | null {
  const [, bump] = useState(0);
  useEffect(() => {
    if (!name) return;
    const fn = () => bump((n) => n + 1);
    targetListeners.add(fn);
    return () => {
      targetListeners.delete(fn);
    };
  }, [name]);
  return name ? (targets.get(name) ?? null) : null;
}

const signalListeners = new Set<(name: string) => void>();
/**
 * Something the tour may be waiting for just happened: 'mode:day',
 * 'mode:week', 'mode:month', 'mode:list', 'day:swipe', 'menu:open',
 * 'route:/settings'. Costs nothing when no tour is running.
 */
export function tourSignal(name: string): void {
  for (const fn of signalListeners) fn(name);
}

/** The name of each level, in order. */
export const TOUR_LEVELS: readonly TransKey[] = ['tour.l1', 'tour.l2', 'tour.l3', 'tour.l4'];

/** A sheet's own slide, and a little more: how long to wait between lifting one off and laying the next on. */
const SHEET_MS = 460;
/** How long the "Done" stays up after a move before the next line. */
const CLEARED_MS = 750;

export const TOUR_STEPS: readonly TourStep[] = [
  // Level 1, the week: the four views and the day's swipe, all by hand.
  { level: 1, textKey: 'tour.g1', route: '/calendar', top: true },
  { level: 1, textKey: 'tour.g2', waitFor: 'mode:day', target: 'mode-day', top: true },
  { level: 1, textKey: 'tour.g3', waitFor: 'day:swipe', gesture: 'swipe', top: true },
  { level: 1, textKey: 'tour.g4', top: true },
  { level: 1, textKey: 'tour.g5', waitFor: 'mode:month', target: 'mode-month', top: true },
  { level: 1, textKey: 'tour.g6', waitFor: 'mode:list', target: 'mode-list', top: true },
  { level: 1, textKey: 'tour.g7', waitFor: 'mode:week', target: 'mode-week', top: true },
  // Level 2, the heptagon: the menu and the way into Utilities.
  { level: 2, textKey: 'tour.g8', waitFor: 'menu:open', target: 'menu-button', top: true },
  { level: 2, textKey: 'tour.g9', top: true },
  { level: 2, textKey: 'tour.g10', waitFor: 'route:/settings', target: 'utilities', top: true },
  // Level 3, Utilities: the guide opens each one in turn.
  { level: 3, textKey: 'tour.g11', show: true },
  { level: 3, textKey: 'tour.g12', open: '/you', show: true },
  { level: 3, textKey: 'tour.g13', open: '/type-profile' as Href, show: true },
  { level: 3, textKey: 'tour.g14', open: '/assistant', show: true },
  { level: 3, textKey: 'tour.g15', open: '/sessions', show: true },
  { level: 3, textKey: 'tour.g16', open: '/connect', show: true },
  // Level 4, make it yours: Settings, then home.
  { level: 4, textKey: 'tour.g17', open: { pathname: '/settings', params: { section: 'settings' } }, show: true },
  { level: 4, textKey: 'tour.g18', home: true, top: true },
];

interface TourContextType {
  /** True while the overlay dialog is up. */
  active: boolean;
  /** Current step index into TOUR_STEPS (0-based). */
  index: number;
  steps: readonly TourStep[];
  /** The person just made this step's move; the "Done" is up and the next line is on its way. */
  cleared: boolean;
  /** (Re)start the tour from step 1, on the calendar. */
  start: () => void;
  /** Advance; on the last step this is finish(). */
  next: () => void;
  /** Bail out early. Still marks the tour done. */
  skip: () => void;
  /** Complete the tour and persist the done flag. */
  finish: () => void;
}

const TourContext = createContext<TourContextType | null>(null);

/** Best-effort navigation: a routing hiccup must not crash the tour. */
function safely(fn: () => void) {
  try {
    fn();
  } catch {
    // navigation not ready, or nothing to dismiss: the bubble still shows where we are
  }
}

export function TourProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState(false);
  const [index, setIndex] = useState(0);
  const [cleared, setCleared] = useState(false);
  // The step, readable at once by a timer or a signal without waiting on a render.
  const at = useRef(0);
  const running = useRef(false);
  // Guards double-taps on Next/Skip racing the async end-of-tour work.
  const ending = useRef(false);
  // True while a sheet the guide opened is up above Utilities.
  const walked = useRef(false);
  // Next is deaf until this time: a sheet is still on its way up or down.
  const busyUntil = useRef(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const later = useCallback((fn: () => void, ms: number) => {
    timers.current.push(setTimeout(fn, ms));
  }, []);
  const dropTimers = useCallback(() => {
    for (const id of timers.current) clearTimeout(id);
    timers.current = [];
  }, []);
  useEffect(() => dropTimers, [dropTimers]);

  const end = useCallback(() => {
    if (ending.current) return;
    ending.current = true;
    running.current = false;
    walked.current = false;
    dropTimers();
    setActive(false);
    setCleared(false);
    // Whatever sheets the tour walked through come down with it.
    safely(() => router.dismissAll());
    markTourDone()
      .then(() => hasCompletedAiOnboarding())
      .then((done) => {
        // Fresh installs still owe the AI privacy consent screen (App Store
        // 5.1.2(i)); it used to be index.tsx's first redirect.
        if (!done) router.push('/onboarding');
      })
      .catch(() => {
        // flag write / consent read failed: the tour still closed cleanly
      })
      .finally(() => {
        ending.current = false;
      });
  }, [dropTimers]);

  /** Put the app where a step needs it. */
  const enter = useCallback(
    (step: TourStep) => {
      if (step.home) {
        walked.current = false;
        safely(() => router.dismissAll());
        busyUntil.current = Date.now() + SHEET_MS;
        return;
      }
      if (step.route) {
        const route = step.route;
        safely(() => router.navigate(route));
      }
      if (step.open) {
        const open = step.open;
        if (walked.current) {
          // Lift the last one off, then lay this one on, so each arrives by itself.
          safely(() => router.back());
          busyUntil.current = Date.now() + 2 * SHEET_MS;
          later(() => {
            if (running.current) safely(() => router.push(open));
          }, SHEET_MS);
        } else {
          safely(() => router.push(open));
          busyUntil.current = Date.now() + SHEET_MS;
        }
        walked.current = true;
      }
    },
    [later],
  );

  const start = useCallback(() => {
    ending.current = false;
    running.current = true;
    walked.current = false;
    busyUntil.current = 0;
    dropTimers();
    at.current = 0;
    setIndex(0);
    setCleared(false);
    setActive(true);
    // Started from Settings: lift those sheets off first, so it begins on the calendar.
    safely(() => router.dismissAll());
    enter(TOUR_STEPS[0]!);
  }, [dropTimers, enter]);

  const advance = useCallback(() => {
    if (!running.current) return;
    const nextIndex = at.current + 1;
    if (nextIndex >= TOUR_STEPS.length) {
      end();
      return;
    }
    at.current = nextIndex;
    setIndex(nextIndex);
    setCleared(false);
    enter(TOUR_STEPS[nextIndex]!);
  }, [end, enter]);

  const next = useCallback(() => {
    // A second tap while a sheet is still moving would lift off the wrong one.
    if (Date.now() < busyUntil.current) return;
    advance();
  }, [advance]);

  // A step the person does themselves: clear it when the app says they did it.
  const waiting = active && !cleared ? TOUR_STEPS[index]?.waitFor : undefined;
  useEffect(() => {
    if (!waiting) return;
    const heard = (name: string) => {
      if (name !== waiting) return;
      signalListeners.delete(heard);
      setCleared(true);
      notifyFeedback('success');
      later(advance, CLEARED_MS);
    };
    signalListeners.add(heard);
    return () => {
      signalListeners.delete(heard);
    };
  }, [waiting, advance, later]);

  const value = useMemo(
    () => ({ active, index, steps: TOUR_STEPS, cleared, start, next, skip: end, finish: end }),
    [active, index, cleared, start, next, end],
  );

  return <TourContext.Provider value={value}>{children}</TourContext.Provider>;
}

export function useTour(): TourContextType {
  const ctx = useContext(TourContext);
  if (!ctx) throw new Error('useTour must be used within a TourProvider');
  return ctx;
}
