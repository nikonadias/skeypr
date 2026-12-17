import renderer, { act } from 'react-test-renderer';

import { contrastRatio } from '@/lib/contrast';
import { eventPyramidPieces } from '@/lib/elementBands';
import { PyramidTimeline, type PyramidEvent } from '../PyramidTimeline';

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: jest.fn(async () => ({ granted: false })),
  getLastKnownPositionAsync: jest.fn(async () => null),
  getCurrentPositionAsync: jest.fn(async () => null),
  Accuracy: { Balanced: 3 },
}));

const ev = (title: string, start: number, dur: number, color: string): PyramidEvent[] =>
  eventPyramidPieces(start, dur).map((piece, i) => ({
    ...piece,
    label: i === 0 ? title : undefined,
    color,
  }));

/** A day built to collide: three events sharing 9–11, plus noon and midnight wraps. */
const DAY: PyramidEvent[] = [
  ...ev('Standup', 9, 0.5, '#00FFFF'),
  ...ev('Design review', 9, 2, '#FF007F'),
  ...ev('Pair on relay', 9.5, 1.5, '#FCD12A'),
  ...ev('Lunch', 11.5, 1, '#FF8700'),
  ...ev('Deep work', 14, 3, '#8F00FF'),
  ...ev('Call', 15, 1, '#FFFFFF'),
  ...ev('Sleep', 23, 2, '#191970'),
];

const HOURS = Object.fromEntries(
  Array.from({ length: 24 }, (_, h) => [h, { temp: 70 + h, code: h % 4 === 0 ? 0 : h % 4 }]),
);

describe('PyramidTimeline', () => {
  it('renders a colliding day with hourly weather without throwing', () => {
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(
        <PyramidTimeline
          width={344}
          height={500}
          events={DAY}
          hourWeather={HOURS}
          nowRow={9}
          nowSide="pm"
          markedHours={[6, 9, 20]}
          halfRows={[0, 1]}
          allDay={[{ label: 'Veterans Day', color: '#00FF00' }, { label: 'Second' }, { label: 'Third' }, { label: 'Fourth' }, { label: 'Fifth' }]}
          onHourPress={() => {}}
          onHourLongPress={() => {}}
        />,
      );
    });
    expect(tree!.toJSON()).toBeTruthy();
    act(() => tree!.unmount());
  });

  it('renders an empty day', () => {
    let tree: renderer.ReactTestRenderer | undefined;
    act(() => {
      tree = renderer.create(<PyramidTimeline width={344} height={500} events={[]} />);
    });
    expect(tree!.toJSON()).toBeTruthy();
    act(() => tree!.unmount());
  });
});

describe('event label ink', () => {
  // Regression: labels were hardcoded dark teal, which vanished on the dark end
  // of the palette (Elements navy #191970, racing green #004225). Caught by
  // actually looking at the day view on a simulator, not by any unit test.
  const inkFor = (bar: string) =>
    contrastRatio('#06363a', bar) >= contrastRatio('#FFFFFF', bar) ? '#06363a' : '#FFFFFF';

  it('goes light on dark element colors', () => {
    expect(inkFor('#191970')).toBe('#FFFFFF'); // navy
    expect(inkFor('#004225')).toBe('#FFFFFF'); // racing green
  });

  it('stays dark on bright signal colors', () => {
    expect(inkFor('#00FFFF')).toBe('#06363a'); // cyan
    expect(inkFor('#FCD12A')).toBe('#06363a'); // gold
    expect(inkFor('#FFFFFF')).toBe('#06363a'); // white
  });

  it('always clears AA-large against its bar', () => {
    for (const bar of ['#191970', '#004225', '#00FFFF', '#FCD12A', '#FFFFFF', '#FF8700', '#CC0000']) {
      expect(contrastRatio(inkFor(bar), bar)).toBeGreaterThanOrEqual(3);
    }
  });
});
