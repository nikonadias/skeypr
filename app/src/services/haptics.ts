import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';

import {
  DEFAULT_FLOOR,
  createWavePlayer,
  sampleWave,
  styleForIntensity,
  type HapticWave,
  type SampleOptions,
} from '@/services/hapticWave';

/**
 * Every haptic in the app goes through here.
 *
 * One gate, read from a module-level cache rather than context, because the
 * callers are gesture handlers and scroll callbacks that fire dozens of times
 * a second — they cannot afford a hook subscription or an await on storage
 * before deciding whether to buzz. `loadHapticsEnabled()` primes the cache at
 * startup; the Settings toggle keeps it in sync.
 *
 * Nothing here throws or rejects: a device with no taptic engine (or the
 * simulator) should fall silent, never break the interaction it decorates.
 *
 * ---------------------------------------------------------------------------
 * SLOTS AND WAVES
 *
 * Every feel in the app is a *wave* — an intensity curve, rendered into
 * impacts by src/services/hapticWave.ts. Each named SLOT below is one such
 * curve, and the curves live here, in source: retuning one is an edit to this
 * file and a rebuild. Builds up to 1.0.0(6) also carried an on-device editor
 * for them; it was cut, but a wave it saved still overrides that slot's
 * default everywhere in the app, so anything tuned back then survives.
 *
 * The legacy `RollStep[]` shape is still exported (SWIPE_ROLL, TICK_ROLL), but
 * it is now *derived* — the wave is the source of truth and the step list is
 * what that wave renders to.
 */

export const HAPTICS_STORAGE_KEY = 'skeypr_haptics_enabled';
export const HAPTIC_WAVES_STORAGE_KEY = 'skeypr_haptic_waves';

/** Default ON — the toggle exists to turn a felt behaviour off. */
let enabled = true;
let primed = false;

export function hapticsEnabled(): boolean {
  return enabled;
}

/** True once the stored preference has been read at least once. */
export function hapticsPrimed(): boolean {
  return primed;
}

/** Read the stored preference into the cache. Call once at startup. */
export async function loadHapticsEnabled(): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(HAPTICS_STORAGE_KEY);
    if (raw === 'false') enabled = false;
    else if (raw === 'true') enabled = true;
  } catch {
    // Unreadable storage keeps the default rather than disabling silently.
  }
  primed = true;
  return enabled;
}

/** Flip the preference and persist it. The cache updates immediately. */
export async function setHapticsEnabled(next: boolean): Promise<void> {
  enabled = next;
  try {
    await AsyncStorage.setItem(HAPTICS_STORAGE_KEY, next ? 'true' : 'false');
  } catch {
    // The in-memory value still took effect for this session.
  }
}

// --- slots --------------------------------------------------------------

/** The tunable feels. Adding one here is all it takes to have it. */
export type HapticSlot =
  | 'touch'
  | 'swipe'
  | 'tick'
  | 'selection'
  | 'tap'
  | 'heavy'
  | 'complete';

export interface SlotSpec {
  readonly slot: HapticSlot;
  /** Human name for this feel. */
  readonly label: string;
  /** What triggers it, in the app. */
  readonly where: string;
  readonly wave: HapticWave;
  /**
   * Sampling for this slot.
   *
   * The two regimes matter here. `swipe` and `tick` sit around 30ms spacing,
   * *below* the ~50ms at which the engine keeps impacts distinct — that is
   * deliberate, it is what makes them blend into one swell rather than read
   * as separate taps. Everything meant to be counted stays above 60ms.
   */
  readonly sample?: SampleOptions;
}

/**
 * Curves chosen to render to exactly the step lists these patterns have always
 * had, so re-expressing them as waves changed no felt behaviour. This table is
 * where they are retuned — draft a curve in `npm run haptics`, feel it on the
 * phone, write it here.
 */
export const DEFAULT_SLOTS: readonly SlotSpec[] = [
  {
    slot: 'touch',
    label: 'Touch',
    where: 'EVERY touch in the app, the instant your finger lands',
    // The universal baseline. Light and single, because it fires on literally
    // every press — anything heavier becomes noise by the tenth tap. Buttons
    // that also confirm on release (tap, complete) stack their feel on top of
    // this, which is the contact-then-confirmation pattern the iOS keyboard
    // uses. To switch the baseline off everywhere, take this to the floor: at
    // zero intensity it renders to no impacts at all.
    wave: { points: [{ t: 0, i: 0.22 }] },
  },
  {
    slot: 'swipe',
    label: 'Swipe',
    where: 'Changing week or month on the calendar',
    // 0.1 → 1.0 over 116ms at a constant ~29ms: five impacts, soft → rigid.
    wave: { points: [{ t: 0, i: 0.1 }, { t: 0.116, i: 1 }], curve: 'linear' },
    sample: { maxGap: 0.029, minGap: 0.029, floor: 0.04 },
  },
  {
    slot: 'tick',
    label: 'Tick',
    where: 'Smaller movements — day steps, segment changes',
    // 0.3 → 0.7 over 66ms at ~33ms: three impacts, light → heavy.
    wave: { points: [{ t: 0, i: 0.3 }, { t: 0.066, i: 0.7 }], curve: 'linear' },
    sample: { maxGap: 0.033, minGap: 0.033, floor: 0.04 },
  },
  {
    slot: 'selection',
    label: 'Selection',
    where: 'A segment, a picker notch, a tab change',
    wave: { points: [{ t: 0, i: 0.3 }] },
  },
  {
    slot: 'tap',
    label: 'Tap',
    where: 'A button or a menu row was pressed',
    wave: { points: [{ t: 0, i: 0.5 }] },
  },
  {
    slot: 'heavy',
    label: 'Heavy',
    where: 'A weightier commitment — long-press, destructive confirm',
    wave: { points: [{ t: 0, i: 0.7 }] },
  },
  {
    slot: 'complete',
    label: 'Complete',
    where: 'Checking a reminder off',
    // Heavier and slower than a tick, so finishing something lands with more
    // weight than moving between things: medium → heavy → rigid over 90ms.
    wave: { points: [{ t: 0, i: 0.45 }, { t: 0.09, i: 0.9 }], curve: 'linear' },
    sample: { maxGap: 0.045, minGap: 0.045, floor: 0.04 },
  },
];

const specOf = (slot: HapticSlot): SlotSpec =>
  DEFAULT_SLOTS.find((s) => s.slot === slot) ?? DEFAULT_SLOTS[0];

/** Saved overrides, cached at module level for the same reason as the gate. */
let overrides: Partial<Record<HapticSlot, HapticWave>> = {};

/** The wave currently in force for a slot — the override, else the default. */
export function getSlotWave(slot: HapticSlot): HapticWave {
  return overrides[slot] ?? specOf(slot).wave;
}

/** True when something has been saved over this slot's default. */
export function isSlotOverridden(slot: HapticSlot): boolean {
  return overrides[slot] != null;
}

/** Read saved waves into the cache. Call once at startup, beside the gate. */
export async function loadHapticWaves(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(HAPTIC_WAVES_STORAGE_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      // Only keep entries that still look like waves — a shape change in a
      // later version must not brick every haptic in the app.
      const next: Partial<Record<HapticSlot, HapticWave>> = {};
      for (const spec of DEFAULT_SLOTS) {
        const w = (parsed as Record<string, unknown>)[spec.slot];
        if (isWave(w)) next[spec.slot] = w;
      }
      overrides = next;
    }
  } catch {
    // Unreadable or corrupt: every slot falls back to its default.
  }
}

function isWave(v: unknown): v is HapticWave {
  if (!v || typeof v !== 'object') return false;
  const pts = (v as HapticWave).points;
  return (
    Array.isArray(pts) &&
    pts.length > 0 &&
    pts.every(
      (p) =>
        p != null &&
        typeof p.t === 'number' &&
        typeof p.i === 'number' &&
        Number.isFinite(p.t) &&
        Number.isFinite(p.i),
    )
  );
}

/** Save a wave for a slot. Takes effect immediately, before the write lands. */
export async function setSlotWave(slot: HapticSlot, wave: HapticWave): Promise<void> {
  overrides = { ...overrides, [slot]: wave };
  await persistOverrides();
}

/** Drop the override and go back to the shipped default. */
export async function resetSlotWave(slot: HapticSlot): Promise<void> {
  const next = { ...overrides };
  delete next[slot];
  overrides = next;
  await persistOverrides();
}

async function persistOverrides(): Promise<void> {
  try {
    await AsyncStorage.setItem(HAPTIC_WAVES_STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    // The in-memory value still took effect for this session.
  }
}

/** Test seam — reset the module cache between cases. */
export function __resetHapticsForTest(): void {
  enabled = true;
  primed = false;
  overrides = {};
  suppressDepth = 0;
  lastTouchAt = 0;
  cancelRoll();
}

// --- playback -----------------------------------------------------------

const player = createWavePlayer(hapticsEnabled);

const fire = (run: () => Promise<void>): void => {
  if (!enabled) return;
  void run().catch(() => {
    // No taptic engine, or the OS declined. Not worth surfacing.
  });
};

/**
 * One step of a roll: how far into the gesture it lands, and how hard.
 *
 * Retained because it is what a wave renders down to, and it is the shape the
 * scheduler actually plays.
 */
export interface RollStep {
  /** Milliseconds from the start of the roll. */
  at: number;
  style: Haptics.ImpactFeedbackStyle;
}

/** Render a slot's wave to the legacy step shape. */
export function slotSteps(slot: HapticSlot): RollStep[] {
  return sampleWave(getSlotWave(slot), specOf(slot).sample).map((s) => ({
    at: Math.round(s.t * 1000),
    style: s.style,
  }));
}

/**
 * A swipe's worth of haptics — a swell, not a strike.
 *
 * expo-haptics only exposes one-shot impacts; there is no continuous Core
 * Haptics pattern behind it. So a roll is built by hand: five impacts of
 * rising weight, spaced close enough (~30ms) that they blend into one
 * accelerating sensation rather than reading as five separate taps, landing
 * on Rigid so the movement has a definite end. The whole thing takes 116ms,
 * comfortably inside the calendar's 540ms period transition.
 *
 * This constant is the DEFAULT wave rendered once at module load. It is a
 * snapshot for reference and for callers passing an explicit pattern; live
 * playback reads the slot, so an override is felt without a reload.
 */
export const SWIPE_ROLL: RollStep[] = slotSteps('swipe');

/** A shorter, lighter swell for smaller movements. */
export const TICK_ROLL: RollStep[] = slotSteps('tick');

/** Drop any roll still in flight. */
export function cancelRoll(): void {
  player.cancel();
}

/**
 * Play a roll. A new roll cancels one still running, so swiping quickly
 * through weeks gives a clean swell per swipe instead of overlapping
 * patterns mushing into noise. Each step re-checks the gate, so turning
 * haptics off mid-roll silences the rest of it.
 *
 * Pass a slot name to play whatever is currently in force for it, or an
 * explicit step list to play exactly that.
 */
export function rollFeedback(pattern: HapticSlot | RollStep[] = 'swipe'): void {
  if (!enabled) return;
  if (Array.isArray(pattern)) {
    player.playSteps(pattern.map((s) => ({ t: s.at / 1000, style: s.style, i: 0 })));
    return;
  }
  player.play(getSlotWave(pattern), specOf(pattern).sample);
}

/** Fire a slot's wave. The single-point slots below are the common case. */
function playSlot(slot: HapticSlot): void {
  const wave = getSlotWave(slot);
  // Fast path: a one-shot skips the sampler entirely, because these fire from
  // scroll and gesture callbacks many times a second, and because going
  // through the player would cancel any roll still in flight — tapping a
  // button mid-swipe should not cut the swipe's feel short.
  if (wave.points.length === 1) {
    const i = wave.points[0].i;
    // The same floor the sampler applies. Without this, a slot taken to zero
    // goes silent on the sampled path and keeps firing here.
    if (i < (specOf(slot).sample?.floor ?? DEFAULT_FLOOR)) return;
    fire(() => Haptics.impactAsync(styleForIntensity(i)));
    return;
  }
  player.play(wave, specOf(slot).sample);
}

/**
 * Discrete step: a segment, a picker notch, a tab change.
 * A Light impact rather than `selectionAsync`, which is the faintest thing
 * iOS offers and goes unnoticed in a pocket or through a case.
 */
export function selectionFeedback(): void {
  playSlot('selection');
}

/** A button or menu row was pressed. */
export function tapFeedback(): void {
  playSlot('tap');
}

/** A weightier commitment — long-press, destructive confirm. */
export function heavyFeedback(): void {
  playSlot('heavy');
}

// --- the universal touch baseline ------------------------------------------

/**
 * Fires on every touch-down in the app, from a capture handler at the root of
 * the tree (src/app/_layout.tsx). Nothing has to opt in, which is the point:
 * 241 onPress props across 32 files could never be kept wired by hand, and the
 * ones that got missed were exactly the complaint.
 */
let suppressDepth = 0;
let lastTouchAt = 0;

/**
 * Silence the baseline for a screen that owns the whole surface — the launch
 * film, whose own score would otherwise fight a buzz on every tap of Skip.
 * Returns the release function; call it on unmount.
 */
export function suppressTouchFeedback(): () => void {
  suppressDepth++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    suppressDepth = Math.max(0, suppressDepth - 1);
  };
}

export function touchFeedbackSuppressed(): boolean {
  return suppressDepth > 0;
}

/**
 * A multi-finger press produces several touch-downs in the same instant, and
 * the engine renders those as one indistinct smear. Collapse anything inside
 * this window into a single baseline tap.
 */
const TOUCH_COALESCE_MS = 55;

/** Called by the root capture handler. Not for general use. */
export function touchFeedback(): void {
  if (suppressDepth > 0) return;
  const now = Date.now();
  if (now - lastTouchAt < TOUCH_COALESCE_MS) return;
  lastTouchAt = now;
  playSlot('touch');
}

/** Something completed or failed. */
export function notifyFeedback(kind: 'success' | 'warning' | 'error' = 'success'): void {
  const map = {
    success: Haptics.NotificationFeedbackType.Success,
    warning: Haptics.NotificationFeedbackType.Warning,
    error: Haptics.NotificationFeedbackType.Error,
  } as const;
  fire(() => Haptics.notificationAsync(map[kind]));
}
