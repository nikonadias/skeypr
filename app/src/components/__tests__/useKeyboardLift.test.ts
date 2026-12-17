import { dockedLift, keyboardIsHidden, liftFor, restingFrom } from '@/components/useKeyboardLift';

describe('liftFor', () => {
  it('lifts a covered row so it sits the gap above the keyboard', () => {
    // Row bottom at 1540, keyboard top at 1240 (the 2026-09-23 screenshot): rise 310.
    expect(liftFor(1540, 1240)).toBe(310);
    expect(liftFor(1540, 1240, 0)).toBe(300);
  });

  it('does nothing when the row is already above the keyboard', () => {
    expect(liftFor(900, 1240)).toBe(0);
    expect(liftFor(1229, 1240)).toBe(0); // exactly the gap away
    expect(liftFor(1231, 1240)).toBe(1);
  });
});

describe('restingFrom', () => {
  it('recovers where the row rests from where it was measured while lifted', () => {
    // Measured at 1230 while lifted 310: it rests at 1540, so the lift it needs is unchanged.
    expect(restingFrom(1230, 310)).toBe(1540);
    expect(liftFor(restingFrom(1230, 310), 1240)).toBe(310);
    expect(restingFrom(1540, 0)).toBe(1540);
    expect(restingFrom(1540, -5)).toBe(1540);
  });
});

describe('dockedLift', () => {
  it('lifts a docked row by the keyboard height less what already sits below it', () => {
    // iPhone 17 Pro simulator, 2026-11-03: keyboard 335 tall, 34 pt home indicator, 40 pt clearance.
    expect(dockedLift(335, 34, 40)).toBe(341);
    expect(dockedLift(335, 0, 40)).toBe(375);
    expect(dockedLift(0, 34, 40)).toBe(6);
    expect(dockedLift(10, 60, 40)).toBe(0);
  });
});

describe('keyboardIsHidden', () => {
  it('reads a frame at or below the window bottom, or with no height, as hidden', () => {
    expect(keyboardIsHidden({ screenY: 852, height: 0 }, 852)).toBe(true);
    expect(keyboardIsHidden({ screenY: 852, height: 336 }, 852)).toBe(true);
    expect(keyboardIsHidden({ screenY: 900, height: 336 }, 852)).toBe(true);
    expect(keyboardIsHidden({ screenY: 516, height: 336 }, 852)).toBe(false);
  });
});
