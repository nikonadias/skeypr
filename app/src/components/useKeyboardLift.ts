import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Dimensions, Keyboard, LayoutAnimation, Platform, type KeyboardEvent, type ViewInstance } from 'react-native';

/**
 * Keeps a bottom-docked row (the Add composer, the Ramble bar, the Vault
 * input) above the keyboard.
 *
 * Why not KeyboardAvoidingView: it measures its own frame relative to its
 * PARENT, then compares that with the keyboard's WINDOW coordinates. Nested
 * under a safe-area view and a title, it comes up short by roughly the
 * safe-area top plus the title height, and on iOS 26 the composer ended up
 * entirely behind the keyboard (Eli, 2026-09-23; `.maestro/07-add-keyboard.yaml`
 * shows it). This hook measures the row itself in window coordinates and pads
 * exactly the overlap, so the arithmetic cannot drift with the tree above it.
 *
 * Rewritten 2026-11-03 after testers (iPhone 17 Pro, iOS 27) and Eli ("the
 * chat window doesn't move up with the keyboard on a few instances") saw the
 * row stay put. Traced on the simulator, build by build, with the numbers
 * drawn on screen. What was actually wrong, in order of discovery:
 *   - the row was measured once at mount, and a mount-time number was 62 pt
 *     short because the screen was still sliding in;
 *   - every later keyboard frame re-measured a row already lifted and the
 *     lift drifted short;
 *   - a keyboard that came up before the row existed (an autofocused field,
 *     a sheet opened over a keyboard) was never handled;
 *   - and the one that mattered most: the lift fed an Animated.Value on
 *     paddingBottom, then plain state on paddingBottom, then a spacer View
 *     whose height changed, and on React Native 0.88 none of them moved the
 *     row unless something ELSE in the column re-rendered. The JS side had
 *     committed the right number (a trace in the title said so) while the
 *     native layout stayed put: the spacer was a flattened View, and a
 *     flattened View's height change is not relaid out. collapsable={false}
 *     on the spacer is the fix, and the three screens carry it.
 * So the hook now hands back a plain number. A screen that knows how far its
 * row sits above the window's bottom edge (the `below` argument: the safe
 * area inset, a sheet's home indicator clearance) gets pure arithmetic on
 * the keyboard's height and no measurement at all; otherwise the row is
 * measured when the keyboard rises and the row is still at rest, or where it
 * is plus the lift it carries, once. The highest keyboard edge seen while it
 * is up is kept, because iOS 26 reports the frame with and without its
 * predictions strip. The caller renders the spacer, collapsable={false},
 * with height set to the lift, beside its flex column, never inside the
 * padded container.
 */

/** Pure: how far the row must rise so its bottom sits `gap` above the keyboard. */
export function liftFor(rowBottom: number, keyboardTop: number, gap = 10): number {
  return Math.max(0, rowBottom + gap - keyboardTop);
}

/** Pure: a keyboard frame at or below the window's bottom edge is a hidden keyboard. */
export function keyboardIsHidden(endCoordinates: { screenY: number; height: number }, windowHeight: number): boolean {
  return endCoordinates.height <= 0 || endCoordinates.screenY >= windowHeight;
}

/**
 * Pure: where the row's bottom would be with no lift, given where it was
 * measured and how far it is lifted right now. Padding below the row moves
 * it up by exactly the lift, so resting is measured plus lift.
 */
export function restingFrom(measuredBottom: number, liftApplied: number): number {
  return measuredBottom + Math.max(0, liftApplied);
}

/** Pure: the lift for a row docked `below` points above the window's bottom edge. */
export function dockedLift(keyboardHeight: number, below: number, gap = 10): number {
  return Math.max(0, keyboardHeight - Math.max(0, below) + gap);
}

/** The share of the keyboard’s own duration the row takes to travel. */
const LEAD = 0.6;

export function useKeyboardLift(
  rowRef: RefObject<ViewInstance | null>,
  gap = 10,
  /**
   * How far the row's bottom edge sits above the window's bottom edge at rest
   * (the safe area inset, a sheet's home indicator clearance). When the
   * caller knows it, the lift is pure arithmetic on the keyboard's height
   * and no measurement is taken at all. The 2026-11-03 trace showed
   * measureInWindow on this React Native reading every row about 50 pt
   * short of where it is drawn, so the docked screens pass this.
   */
  below?: number,
): { lift: number; keyboardUp: boolean; onRowLayout: () => void } {
  const [lift, setLift] = useState(0);
  const [keyboardUp, setKeyboardUp] = useState(false);
  // The lift the row carries, in a ref so a measurement can read it synchronously.
  const liftApplied = useRef(0);
  // The row's bottom edge in window coordinates with no lift. Measured once.
  const restingBottom = useRef<number | null>(null);
  // The keyboard's top edge in window coordinates while it is up; null when hidden.
  const keyboardTop = useRef<number | null>(null);

  // How long the keyboard says its own move takes, so the row travels with it.
  const moveMs = useRef(250);

  const apply = useCallback((to: number) => {
    const next = Math.round(to);
    if (liftApplied.current === next) return;
    liftApplied.current = next;
    // Eli, 2026-11-18: "on ramble when i click on the fresh page on the bottom
    // have it slide up like the rest of the tabs". The spacer's height was set
    // in one frame, so the composer jumped to its place while the keyboard was
    // still sliding. The next layout now rides the keyboard's own curve and
    // duration. Asked for only when the lift really changes: a config left
    // pending would animate some unrelated layout later.
    if (Platform.OS === 'ios' && moveMs.current > 0) {
      // Measured on the simulator at 20 frames a second: with the keyboard
      // curve and its full duration the row arrived 200 ms after the keyboard
      // and spent the trip hidden behind it. The event reaches JS a frame or
      // two late, so the row gets a shorter run that eases out and stays ahead.
      const ms = Math.round(moveMs.current * LEAD);
      LayoutAnimation.configureNext({
        duration: ms,
        update: { type: LayoutAnimation.Types.easeOut },
        create: { type: LayoutAnimation.Types.easeOut, property: LayoutAnimation.Properties.opacity },
        delete: { type: LayoutAnimation.Types.easeOut, property: LayoutAnimation.Properties.opacity },
      });
    }
    setLift(next);
  }, []);

  /** Lift for the keyboard that is up, from the resting bottom once it is known. */
  const settle = useCallback(() => {
    const top = keyboardTop.current;
    if (top === null) {
      apply(0);
      return;
    }
    if (below !== undefined) {
      apply(dockedLift(Dimensions.get('window').height - top, below, gap));
      return;
    }
    if (restingBottom.current !== null && liftApplied.current > 0) {
      apply(liftFor(restingBottom.current, top, gap));
      return;
    }
    // The row is at rest (no lift yet), so this is the moment to measure it:
    // a number taken at mount can be off by the screen's own entrance
    // transition (seen 62 pt short on the simulator), while a row the keyboard
    // is about to cover is exactly where it lives. If the keyboard came before
    // the row existed, the lift it carries is added back.
    rowRef.current?.measureInWindow((_x, y, _w, h) => {
      if (!Number.isFinite(y) || !Number.isFinite(h) || h <= 0) return;
      restingBottom.current = restingFrom(y + h, liftApplied.current);
      if (keyboardTop.current !== null) apply(liftFor(restingBottom.current, keyboardTop.current, gap));
    });
  }, [apply, below, gap, rowRef]);

  // Called from the row's onLayout. At rest it records where the row sits;
  // under an open keyboard it settles the lift from that.
  const onRowLayout = useCallback(() => {
    if (keyboardTop.current === null && liftApplied.current === 0) {
      rowRef.current?.measureInWindow((_x, y, _w, h) => {
        if (Number.isFinite(y) && Number.isFinite(h) && h > 0) restingBottom.current = y + h;
      });
      return;
    }
    settle();
  }, [rowRef, settle]);

  useEffect(() => {
    const onFrame = (e: KeyboardEvent) => {
      const windowHeight = Dimensions.get('window').height;
      // A keyboard already up when the screen mounts reports 0: no slide then.
      moveMs.current = typeof e.duration === 'number' ? e.duration : 250;
      if (keyboardIsHidden(e.endCoordinates, windowHeight)) {
        keyboardTop.current = null;
        setKeyboardUp(false);
        apply(0);
        return;
      }
      // While the keyboard stays up, keep the highest top edge seen: iOS 26
      // follows the full frame with a second, shorter one (the predictive
      // strip reported apart), and taking the last one left the row 65 pt
      // under the drawn keyboard on the simulator. A keyboard that really
      // shrinks leaves a little extra room, which costs nothing.
      const top = e.endCoordinates.screenY;
      keyboardTop.current = keyboardTop.current === null ? top : Math.min(keyboardTop.current, top);
      setKeyboardUp(true);
      settle();
    };

    // A keyboard that was up before this screen (an autofocused field, a sheet
    // opened over it) sends this listener no frame event; read it directly.
    const metrics = Keyboard.metrics();
    if (metrics && Keyboard.isVisible()) onFrame({ endCoordinates: metrics, duration: 0 } as unknown as KeyboardEvent);

    if (Platform.OS === 'ios') {
      const will = Keyboard.addListener('keyboardWillChangeFrame', onFrame);
      const did = Keyboard.addListener('keyboardDidShow', onFrame);
      const hid = Keyboard.addListener('keyboardDidHide', onFrame);
      return () => {
        will.remove();
        did.remove();
        hid.remove();
      };
    }
    const show = Keyboard.addListener('keyboardDidShow', onFrame);
    const hide = Keyboard.addListener('keyboardDidHide', onFrame);
    return () => {
      show.remove();
      hide.remove();
    };
  }, [apply, settle]);

  return { lift, keyboardUp, onRowLayout };
}
