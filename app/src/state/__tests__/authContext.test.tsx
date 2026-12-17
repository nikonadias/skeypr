/**
 * The account layer against a fake Firebase and a fake Apple sheet. What is
 * pinned: cancel is a decision (never an error), the Apple credential carries
 * the RAW nonce, and deletion runs re-auth → registered purges → Apple token
 * revocation → user deletion, in that order.
 */
const mockAuth = {
  currentUser: null as null | {
    uid: string;
    email: string | null;
    providerData: { providerId: string }[];
    getIdToken: () => Promise<string>;
  },
};
let authListener: ((u: unknown) => void) | null = null;
const calls: string[] = [];

jest.mock('@/services/firebase', () => ({
  firebaseReady: true,
  firebaseAuth: () => mockAuth,
  firebaseApp: () => ({}),
  FIREBASE_PROJECT_ID: 'your-firebase-project',
}));
jest.mock('@firebase/auth', () => ({
  onAuthStateChanged: (_auth: unknown, cb: (u: unknown) => void) => {
    authListener = cb;
    cb(mockAuth.currentUser);
    return () => undefined;
  },
  OAuthProvider: class {
    credential(opts: { idToken: string; rawNonce: string }) {
      calls.push(`credential:${opts.idToken}:${opts.rawNonce}`);
      return { providerId: 'apple.com', ...opts };
    }
  },
  EmailAuthProvider: { credential: (email: string, pw: string) => ({ providerId: 'password', email, pw }) },
  signInWithCredential: jest.fn(async () => {
    calls.push('signInWithCredential');
  }),
  signInWithEmailAndPassword: jest.fn(async () => {
    calls.push('signInWithEmailAndPassword');
  }),
  createUserWithEmailAndPassword: jest.fn(async () => {
    calls.push('createUserWithEmailAndPassword');
  }),
  sendPasswordResetEmail: jest.fn(async () => undefined),
  signOut: jest.fn(async () => {
    calls.push('signOut');
  }),
  reauthenticateWithCredential: jest.fn(async () => {
    calls.push('reauthenticate');
  }),
  revokeAccessToken: jest.fn(async (_auth: unknown, code: string) => {
    calls.push(`revoke:${code}`);
  }),
  deleteUser: jest.fn(async () => {
    calls.push('deleteUser');
  }),
}));

const mockRemovePush = jest.fn(async () => {
  calls.push('removePush');
  return true;
});
const mockHasOwnerKey = jest.fn(async () => true);
jest.mock('@/ai/connectClient', () => ({
  removePush: (...a: unknown[]) => (mockRemovePush as (...x: unknown[]) => Promise<boolean>)(...a),
}));
jest.mock('@/ai/ownerIdentity', () => ({
  hasOwnerKey: () => mockHasOwnerKey(),
  signDeviceProof: async (purpose: string, uid: string) => ({ deviceId: 'd', ts: 1, signature: `${purpose}:${uid}` }),
}));

const mockSignInAsync = jest.fn();
jest.mock('expo-apple-authentication', () => ({
  signInAsync: (...a: unknown[]) => mockSignInAsync(...a),
  AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
}));
jest.mock('expo-crypto', () => ({
  randomUUID: () => 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  digestStringAsync: async (_alg: string, s: string) => `sha256(${s})`,
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
}));

/* eslint-disable import/first -- babel-plugin-jest-hoist lifts jest.mock() above these */
import { useEffect } from 'react';
import renderer, { act } from 'react-test-renderer';

import { AuthError, AuthProvider, registerAccountPurge, useAuth } from '@/state/AuthContext';
/* eslint-enable import/first */

let api: ReturnType<typeof useAuth>;
function Probe() {
  const a = useAuth();
  useEffect(() => {
    api = a;
  });
  return null;
}

async function mount() {
  await act(async () => {
    renderer.create(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
  });
}

const appleUser = {
  uid: 'apple-uid',
  email: 'hidden@privaterelay.appleid.com',
  providerData: [{ providerId: 'apple.com' }],
  getIdToken: async () => 'id-token',
};

beforeEach(() => {
  calls.length = 0;
  mockAuth.currentUser = null;
  authListener = null;
  mockSignInAsync.mockReset();
});

describe('sign in with Apple', () => {
  it('hands Firebase the identity token with the RAW nonce, not the hash Apple saw', async () => {
    mockSignInAsync.mockResolvedValue({ identityToken: 'apple-jwt', authorizationCode: 'code-1' });
    await mount();
    expect(api.status).toBe('signedOut');

    let outcome!: 'ok' | 'cancelled';
    await act(async () => {
      outcome = await api.signInWithApple();
    });
    expect(outcome).toBe('ok');
    const rawNonce = 'aaaaaaaabbbb4ccc8dddeeeeeeeeeeeeaaaaaaaabbbb4ccc8dddeeeeeeeeeeee';
    expect(mockSignInAsync).toHaveBeenCalledWith(expect.objectContaining({ nonce: `sha256(${rawNonce})` }));
    expect(calls).toEqual([`credential:apple-jwt:${rawNonce}`, 'signInWithCredential']);
  });

  it('a cancelled sheet is "cancelled", not a throw', async () => {
    mockSignInAsync.mockRejectedValue({ code: 'ERR_REQUEST_CANCELED' });
    await mount();
    let outcome!: 'ok' | 'cancelled';
    await act(async () => {
      outcome = await api.signInWithApple();
    });
    expect(outcome).toBe('cancelled');
    expect(calls).toEqual([]);
  });

  it('reflects the session Firebase reports', async () => {
    mockAuth.currentUser = appleUser;
    await mount();
    expect(api.status).toBe('signedIn');
    expect(api.user).toEqual({ uid: 'apple-uid', email: 'hidden@privaterelay.appleid.com', provider: 'apple' });
    expect(await api.getIdToken()).toBe('id-token');

    await act(async () => {
      authListener?.(null);
    });
    expect(api.status).toBe('signedOut');
  });
});

describe('email accounts', () => {
  it('wraps Firebase errors with their code', async () => {
    const { signInWithEmailAndPassword } = jest.requireMock('@firebase/auth') as { signInWithEmailAndPassword: jest.Mock };
    signInWithEmailAndPassword.mockRejectedValueOnce({ code: 'auth/wrong-password' });
    await mount();
    let caught: unknown;
    await act(async () => {
      try {
        await api.signInWithEmail('a@b.c', 'secret123');
      } catch (e) {
        caught = e;
      }
    });
    expect(caught).toBeInstanceOf(AuthError);
    expect((caught as AuthError).code).toBe('auth/wrong-password');
  });
});

describe('delete account', () => {
  it('re-authenticates, runs the registered purges, revokes the Apple token, then deletes', async () => {
    mockAuth.currentUser = appleUser;
    mockSignInAsync.mockResolvedValue({ identityToken: 'apple-jwt-2', authorizationCode: 'code-2' });
    const purged: string[] = [];
    const off = registerAccountPurge(async (uid) => {
      purged.push(uid);
      calls.push('purge');
    });
    await mount();

    let outcome!: 'ok' | 'cancelled';
    await act(async () => {
      outcome = await api.deleteAccount();
    });
    off();
    expect(outcome).toBe('ok');
    expect(purged).toEqual(['apple-uid']);
    expect(calls.filter((c) => !c.startsWith('credential:'))).toEqual([
      'reauthenticate',
      'purge',
      'revoke:code-2',
      'deleteUser',
    ]);
  });

  it('a cancelled re-authentication deletes nothing', async () => {
    mockAuth.currentUser = appleUser;
    mockSignInAsync.mockRejectedValue({ code: 'ERR_REQUEST_CANCELED' });
    await mount();
    let outcome!: 'ok' | 'cancelled';
    await act(async () => {
      outcome = await api.deleteAccount();
    });
    expect(outcome).toBe('cancelled');
    expect(calls).toEqual([]);
  });

  it('a password account needs its password first', async () => {
    mockAuth.currentUser = { ...appleUser, providerData: [{ providerId: 'password' }], email: 'a@b.c' };
    await mount();
    let caught: unknown;
    await act(async () => {
      try {
        await api.deleteAccount();
      } catch (e) {
        caught = e;
      }
    });
    expect((caught as AuthError).code).toBe('auth/missing-password');
    expect(calls).toEqual([]);

    await act(async () => {
      await api.deleteAccount({ password: 'secret123' });
    });
    expect(calls).toEqual(['reauthenticate', 'deleteUser']);
  });
});

describe('sign out', () => {
  beforeEach(() => {
    mockRemovePush.mockClear();
    mockHasOwnerKey.mockReset();
    mockHasOwnerKey.mockResolvedValue(true);
  });

  it('drops the push token with a device proof while the token still works', async () => {
    mockAuth.currentUser = appleUser;
    await mount();
    await act(async () => {
      await api.signOut();
    });
    expect(calls).toEqual(['removePush', 'signOut']);
    expect(mockRemovePush).toHaveBeenCalledWith({ deviceId: 'd', ts: 1, signature: 'push-remove:apple-uid' }, 'id-token');
  });

  it('a relay failure never stops the sign out', async () => {
    mockAuth.currentUser = appleUser;
    mockRemovePush.mockRejectedValueOnce(new Error('offline'));
    await mount();
    await act(async () => {
      await api.signOut();
    });
    expect(calls).toContain('signOut');
  });

  it('a relay that hangs is given up on', async () => {
    jest.useFakeTimers();
    mockAuth.currentUser = appleUser;
    mockRemovePush.mockImplementationOnce(() => new Promise(() => undefined));
    await mount();
    await act(async () => {
      const out = api.signOut();
      await jest.advanceTimersByTimeAsync(3000);
      await out;
    });
    jest.useRealTimers();
    expect(calls).toContain('signOut');
  });

  it('a phone that never registered makes no key and no call', async () => {
    mockAuth.currentUser = appleUser;
    mockHasOwnerKey.mockResolvedValue(false);
    await mount();
    await act(async () => {
      await api.signOut();
    });
    expect(mockRemovePush).not.toHaveBeenCalled();
    expect(calls).toEqual(['signOut']);
  });
});
