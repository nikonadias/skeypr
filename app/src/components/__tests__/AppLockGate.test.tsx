/**
 * Where the lock renders. Modal routes sit above the root view, so the cover
 * has to go through FullWindowOverlay, and each route has to carry its own
 * for a sheet that opens after the lock.
 */
import { Text } from 'react-native';

const mockLock = { locked: false, covered: false, unlocking: false, unlock: jest.fn(async () => true) };
jest.mock('@/state/LockContext', () => ({ useLock: () => mockLock }));
jest.mock('@/state/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k }) }));
jest.mock('@/services/biometric', () => ({ getBiometryLabel: async () => 'Face ID' }));
jest.mock('@/components/geometry/HeptagonRings', () => ({ HeptagonRings: () => null }));
jest.mock('react-native-screens', () => {
  const { View } = jest.requireActual('react-native');
  const { createElement } = jest.requireActual('react');
  return { FullWindowOverlay: (p: { children: unknown }) => createElement(View, { testID: 'full-window' }, p.children) };
});

/* eslint-disable import/first */
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import { AppLockGate, LockScreenLayout } from '@/components/AppLockGate';
/* eslint-enable import/first */

async function render(node: React.ReactElement) {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(node);
  });
  return tree;
}
const ids = (tree: ReactTestRenderer, id: string) => tree.root.findAll((n) => n.props.testID === id && typeof n.type === 'string');

beforeEach(() => {
  mockLock.locked = false;
  mockLock.covered = false;
  mockLock.unlock.mockClear();
});

describe('AppLockGate', () => {
  it('renders the lock inside the full window layer, and prompts once', async () => {
    mockLock.locked = true;
    const tree = await render(<AppLockGate><Text>secret</Text></AppLockGate>);
    const layer = tree.root.findAll((n) => n.props.testID === 'full-window' && typeof n.type === 'string')[0]!;
    expect(layer.findAll((n) => n.props.testID === 'lock-panel').length).toBeGreaterThan(0);
    expect(mockLock.unlock).toHaveBeenCalledTimes(1);
  });

  it('a plain cover says nothing about a lock and asks for nothing', async () => {
    mockLock.covered = true;
    const tree = await render(<AppLockGate><Text>secret</Text></AppLockGate>);
    expect(ids(tree, 'full-window')).toHaveLength(1);
    expect(ids(tree, 'lock-cover')).toHaveLength(1);
    expect(ids(tree, 'lock-panel')).toHaveLength(0);
    expect(mockLock.unlock).not.toHaveBeenCalled();
  });

  it('adds nothing while open', async () => {
    const tree = await render(<AppLockGate><Text>secret</Text></AppLockGate>);
    expect(ids(tree, 'full-window')).toHaveLength(0);
  });
});

describe('LockScreenLayout', () => {
  it('a route opened while locked arrives covered, with the way out on it', async () => {
    mockLock.locked = true;
    const tree = await render(<LockScreenLayout><Text>secret</Text></LockScreenLayout>);
    expect(ids(tree, 'lock-panel')).toHaveLength(1);
  });

  it('adds nothing while open', async () => {
    const tree = await render(<LockScreenLayout><Text>open</Text></LockScreenLayout>);
    expect(ids(tree, 'lock-panel')).toHaveLength(0);
    expect(ids(tree, 'lock-cover')).toHaveLength(0);
  });
});
