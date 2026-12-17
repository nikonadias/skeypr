/** A render error shows a way back, and Try again remounts what is inside. */
import { Text } from 'react-native';

jest.mock('@/state/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k }) }));

/* eslint-disable import/first */
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import { ErrorBoundary } from '@/components/ErrorBoundary';
/* eslint-enable import/first */

let broken = true;
function Bomb() {
  if (broken) throw new Error('boom');
  return <Text>fine</Text>;
}

it('catches a render error and recovers on Try again', async () => {
  const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>,
    );
  });
  expect(tree.root.findAll((n) => n.props.testID === 'error-boundary').length).toBeGreaterThan(0);
  broken = false;
  const retry = tree.root.findAll((n) => n.props.testID === 'error-boundary-retry' && typeof n.props.onPress === 'function')[0]!;
  await act(async () => {
    retry.props.onPress();
  });
  expect(tree.root.findAll((n) => n.props.testID === 'error-boundary')).toHaveLength(0);
  expect(tree.root.findByType(Text).props.children).toBe('fine');
  quiet.mockRestore();
  warn.mockRestore();
});
