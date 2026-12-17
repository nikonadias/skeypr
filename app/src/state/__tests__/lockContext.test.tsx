/**
 * The app lock. What is pinned: only a phone with no passcode opens unasked,
 * a refusal or a native failure stays locked, turning the lock on has to pass
 * the check, the cover goes up whenever the app is not active, and 'inactive'
 * on the way back cannot restamp the idle clock.
 */
import { useEffect } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

const store = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => mockStore().get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => {
      mockStore().set(k, v);
    }),
  },
}));
function mockStore() {
  return store;
}

const mockCheck = jest.fn();
jest.mock('@/services/biometric', () => ({
  checkDeviceOwner: (...a: unknown[]) => mockCheck(...a),
}));
jest.mock('@/state/LanguageContext', () => ({
  useLanguage: () => ({ t: (k: string) => k }),
}));

/* eslint-disable import/first */
import renderer, { act } from 'react-test-renderer';

import { LockProvider, useLock } from '@/state/LockContext';
/* eslint-enable import/first */

let api: ReturnType<typeof useLock>;
function Probe() {
  const lock = useLock();
  useEffect(() => {
    api = lock;
  });
  return null;
}

let emit: (next: AppStateStatus) => void;

async function mount() {
  await act(async () => {
    renderer.create(
      <LockProvider>
        <Probe />
      </LockProvider>,
    );
  });
}

async function go(next: AppStateStatus) {
  await act(async () => {
    emit(next);
  });
}

beforeEach(() => {
  store.clear();
  mockCheck.mockReset();
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, cb: (s: AppStateStatus) => void) => {
    emit = cb;
    return { remove: () => undefined };
  }) as never);
});

describe('unlock', () => {
  beforeEach(() => store.set('skeypr_lock_enabled', 'true'));

  it('stays locked when the person refuses, which also covers a native failure', async () => {
    mockCheck.mockResolvedValue('refused');
    await mount();
    expect(api.locked).toBe(true);
    let ok = true;
    await act(async () => {
      ok = await api.unlock();
    });
    expect(ok).toBe(false);
    expect(api.locked).toBe(true);
  });

  it('opens after a pass', async () => {
    mockCheck.mockResolvedValue('passed');
    await mount();
    await act(async () => {
      await api.unlock();
    });
    expect(api.locked).toBe(false);
  });

  it('opens unasked only with no passcode on the phone', async () => {
    mockCheck.mockResolvedValue('no-passcode');
    await mount();
    await act(async () => {
      await api.unlock();
    });
    expect(api.locked).toBe(false);
  });

  it('runs one prompt when the auto prompt and the button race', async () => {
    mockCheck.mockResolvedValue('passed');
    await mount();
    await act(async () => {
      await Promise.all([api.unlock(), api.unlock()]);
    });
    expect(mockCheck).toHaveBeenCalledTimes(1);
  });
});

describe('turning the lock on', () => {
  it.each(['refused', 'no-passcode'])('stays off when the check says %s', async (answer) => {
    mockCheck.mockResolvedValue(answer);
    await mount();
    let on = true;
    await act(async () => {
      on = await api.setLockEnabled(true);
    });
    expect(on).toBe(false);
    expect(api.lockEnabled).toBe(false);
    expect(store.get('skeypr_lock_enabled')).toBeUndefined();
  });

  it('turns on after a pass, and off needs no prompt', async () => {
    mockCheck.mockResolvedValue('passed');
    await mount();
    await act(async () => {
      await api.setLockEnabled(true);
    });
    expect(api.lockEnabled).toBe(true);
    expect(store.get('skeypr_lock_enabled')).toBe('true');
    mockCheck.mockClear();
    await act(async () => {
      await api.setLockEnabled(false);
    });
    expect(mockCheck).not.toHaveBeenCalled();
    expect(api.lockEnabled).toBe(false);
  });
});

describe('the cover and the idle clock', () => {
  async function unlockedWithLockOn() {
    store.set('skeypr_lock_enabled', 'true');
    mockCheck.mockResolvedValue('passed');
    await mount();
    await act(async () => {
      await api.unlock();
    });
  }

  it('covers the app as soon as it is not active, before the switcher can snapshot it', async () => {
    await unlockedWithLockOn();
    expect(api.covered).toBe(false);
    await go('inactive');
    expect(api.covered).toBe(true);
    await go('active');
    expect(api.covered).toBe(false);
    expect(api.locked).toBe(false);
  });

  it('adds no cover for a person without the lock', async () => {
    await mount();
    await go('inactive');
    expect(api.covered).toBe(false);
  });

  it('locks after the idle timeout even when inactive fires on the way back', async () => {
    await unlockedWithLockOn();
    const now = jest.spyOn(Date, 'now');
    const t0 = 1_000_000_000;
    now.mockReturnValue(t0);
    await go('inactive');
    await go('background');
    now.mockReturnValue(t0 + 4 * 60 * 1000);
    await go('inactive');
    await go('active');
    now.mockRestore();
    expect(api.locked).toBe(true);
  });

  it('fails closed when the idle clock cannot be read', async () => {
    await unlockedWithLockOn();
    await go('background');
    const AsyncStorage = jest.requireMock('@react-native-async-storage/async-storage').default;
    AsyncStorage.getItem.mockRejectedValueOnce(new Error('disk'));
    await go('active');
    expect(api.locked).toBe(true);
  });
});
