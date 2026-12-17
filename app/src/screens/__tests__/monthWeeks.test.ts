import { monthWeeks } from '@/screens/MonthView';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

/** The month scroll shows each month's own weeks only: no week made entirely of the next month. */
describe('monthWeeks', () => {
  it('October 2026 starts on a Thursday and fills five weeks', () => {
    const weeks = monthWeeks(new Date(2026, 9, 1));
    expect(weeks).toHaveLength(5);
    expect(weeks[0]![4]!.getDate()).toBe(1);
    expect(weeks.every((w) => w.some((d) => d.getMonth() === 9))).toBe(true);
  });

  it('February 2026 (starts on Sunday, 28 days) is exactly four weeks', () => {
    expect(monthWeeks(new Date(2026, 1, 1))).toHaveLength(4);
  });

  it('a month that needs six rows keeps all six (August 2026)', () => {
    expect(monthWeeks(new Date(2026, 7, 1))).toHaveLength(6);
  });
});
