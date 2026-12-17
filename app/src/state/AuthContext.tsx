// `@firebase/auth`, not `firebase/auth` — see src/services/firebase.ts.
import {
  createUserWithEmailAndPassword,
  deleteUser,
  EmailAuthProvider,
  GoogleAuthProvider,
  OAuthProvider,
  onAuthStateChanged,
  reauthenticateWithCredential,
  revokeAccessToken,
  sendPasswordResetEmail,
  signInWithCredential,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  type User,
} from '@firebase/auth';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as Crypto from 'expo-crypto';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { removePush } from '@/ai/connectClient';
import { hasOwnerKey, signDeviceProof } from '@/ai/ownerIdentity';
import { firebaseAuth, firebaseReady } from '@/services/firebase';
import { googleIdToken, GoogleSignInError } from '@/services/googleSignIn';

/**
 * The account, beside the local profile — not instead of it. Skeypr works
 * fully signed out; signing in adds sync (Stage 8) and Skeypr AI (Stage 7).
 *
 * Two providers: Sign in with Apple (native sheet → Firebase credential with
 * the raw nonce, as Firebase requires) and email/password. Deletion follows
 * Apple's rule for apps offering Sign in with Apple: the Apple token is
 * revoked, then the Firebase user is removed; both need a fresh sign-in, so
 * deletion re-authenticates first.
 *
 * Other layers register cleanups for deletion (relay purge, Firestore
 * subtree) through `registerAccountPurge`, so this file never learns about
 * them and the order stays: purge what the account holds → revoke → delete.
 */

export type AuthProviderKind = 'apple' | 'google' | 'password' | 'unknown';
export type AuthStatus = 'unavailable' | 'loading' | 'signedOut' | 'signedIn';

export interface AuthUser {
  uid: string;
  email: string | null;
  provider: AuthProviderKind;
}

export class AuthError extends Error {
  constructor(
    readonly code: string,
    message = code,
  ) {
    super(message);
  }
}

type Purge = (uid: string, getIdToken: () => Promise<string | null>) => Promise<void>;
const purges: Purge[] = [];

/** Register a cleanup that runs before the account is deleted. Returns an unregister. */
export function registerAccountPurge(fn: Purge): () => void {
  purges.push(fn);
  return () => {
    const i = purges.indexOf(fn);
    if (i >= 0) purges.splice(i, 1);
  };
}

interface AuthContextType {
  status: AuthStatus;
  user: AuthUser | null;
  /** True once the persisted session (if any) has been read. */
  ready: boolean;
  getIdToken: (forceRefresh?: boolean) => Promise<string | null>;
  signInWithApple: () => Promise<'ok' | 'cancelled'>;
  /** Google through the system browser session (services/googleSignIn). */
  signInWithGoogle: () => Promise<'ok' | 'cancelled'>;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  createAccount: (email: string, password: string) => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** Password accounts pass their password; Apple accounts re-run the Apple sheet. */
  deleteAccount: (opts?: { password?: string }) => Promise<'ok' | 'cancelled'>;
}

const AuthContext = createContext<AuthContextType | null>(null);

function providerOf(user: User): AuthProviderKind {
  const ids = user.providerData.map((p) => p.providerId);
  if (ids.includes('apple.com')) return 'apple';
  if (ids.includes('google.com')) return 'google';
  if (ids.includes('password')) return 'password';
  return 'unknown';
}

function toAuthUser(user: User | null): AuthUser | null {
  return user ? { uid: user.uid, email: user.email, provider: providerOf(user) } : null;
}

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  return typeof code === 'string' ? code : 'unknown';
}

function wrap(error: unknown): AuthError {
  if (error instanceof AuthError) return error;
  return new AuthError(codeOf(error), error instanceof Error ? error.message : String(error));
}

/** Random nonce for Sign in with Apple, plus its SHA-256 (what Apple receives). */
async function makeNonce(): Promise<{ raw: string; hashed: string }> {
  const raw = (Crypto.randomUUID() + Crypto.randomUUID()).replace(/-/g, '');
  const hashed = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, raw);
  return { raw, hashed };
}

/** Run the native Apple sheet; 'cancelled' is a decision, not an error. */
async function appleCredential(): Promise<
  { credential: ReturnType<OAuthProvider['credential']>; authorizationCode: string | null } | 'cancelled'
> {
  const { raw, hashed } = await makeNonce();
  let result: AppleAuthentication.AppleAuthenticationCredential;
  try {
    result = await AppleAuthentication.signInAsync({
      requestedScopes: [
        AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
        AppleAuthentication.AppleAuthenticationScope.EMAIL,
      ],
      nonce: hashed,
    });
  } catch (error) {
    if (codeOf(error) === 'ERR_REQUEST_CANCELED') return 'cancelled';
    throw wrap(error);
  }
  if (!result.identityToken) throw new AuthError('auth/apple-no-token');
  const credential = new OAuthProvider('apple.com').credential({ idToken: result.identityToken, rawNonce: raw });
  return { credential, authorizationCode: result.authorizationCode ?? null };
}

/** Longest a sign out waits on the relay. Leaving always wins over tidying up. */
const SIGN_OUT_PUSH_WAIT_MS = 3000;

/**
 * Tell the relay to stop pushing to this phone, while there is still a token
 * to say it with. Best effort: a phone that never registered has no key, and
 * a failure here must never stop the person signing out.
 */
async function dropPushToken(uid: string, getToken: () => Promise<string | null>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const removal = (async () => {
    if (!(await hasOwnerKey())) return;
    const token = await getToken();
    if (!token) return;
    await removePush(await signDeviceProof('push-remove', uid), token);
  })().catch(() => undefined);
  await Promise.race([removal, new Promise<void>((done) => (timer = setTimeout(done, SIGN_OUT_PUSH_WAIT_MS)))]);
  clearTimeout(timer);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const auth = useMemo(() => firebaseAuth(), []);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [ready, setReady] = useState(!auth);
  // Kept only for the session in which Apple issued it: revocation at
  // deletion needs a fresh code anyway, so this is a convenience, not a store.
  const appleCode = useRef<string | null>(null);

  useEffect(() => {
    if (!auth) return;
    const off = onAuthStateChanged(auth, (u) => {
      setUser(toAuthUser(u));
      setReady(true);
    });
    return off;
  }, [auth]);

  const getIdToken = useCallback(
    async (forceRefresh = false): Promise<string | null> => {
      const current = auth?.currentUser;
      if (!current) return null;
      try {
        return await current.getIdToken(forceRefresh);
      } catch {
        return null;
      }
    },
    [auth],
  );

  const signInWithApple = useCallback(async (): Promise<'ok' | 'cancelled'> => {
    if (!auth) throw new AuthError('auth/unavailable');
    const apple = await appleCredential();
    if (apple === 'cancelled') return 'cancelled';
    try {
      await signInWithCredential(auth, apple.credential);
    } catch (error) {
      throw wrap(error);
    }
    appleCode.current = apple.authorizationCode;
    return 'ok';
  }, [auth]);

  const signInWithGoogle = useCallback(async (): Promise<'ok' | 'cancelled'> => {
    if (!auth) throw new AuthError('auth/unavailable');
    let google: Awaited<ReturnType<typeof googleIdToken>>;
    try {
      google = await googleIdToken();
    } catch (error) {
      throw error instanceof GoogleSignInError ? new AuthError(error.code, error.message) : wrap(error);
    }
    if (google === 'cancelled') return 'cancelled';
    try {
      await signInWithCredential(auth, GoogleAuthProvider.credential(google.idToken, google.accessToken ?? undefined));
    } catch (error) {
      throw wrap(error);
    }
    return 'ok';
  }, [auth]);

  const signInWithEmail = useCallback(
    async (email: string, password: string) => {
      if (!auth) throw new AuthError('auth/unavailable');
      try {
        await signInWithEmailAndPassword(auth, email.trim(), password);
      } catch (error) {
        throw wrap(error);
      }
    },
    [auth],
  );

  const createAccount = useCallback(
    async (email: string, password: string) => {
      if (!auth) throw new AuthError('auth/unavailable');
      try {
        await createUserWithEmailAndPassword(auth, email.trim(), password);
      } catch (error) {
        throw wrap(error);
      }
    },
    [auth],
  );

  const resetPassword = useCallback(
    async (email: string) => {
      if (!auth) throw new AuthError('auth/unavailable');
      try {
        await sendPasswordResetEmail(auth, email.trim());
      } catch (error) {
        throw wrap(error);
      }
    },
    [auth],
  );

  const signOut = useCallback(async () => {
    if (!auth) return;
    appleCode.current = null;
    const current = auth.currentUser;
    if (current) await dropPushToken(current.uid, getIdToken);
    await firebaseSignOut(auth);
  }, [auth, getIdToken]);

  const deleteAccount = useCallback(
    async (opts: { password?: string } = {}): Promise<'ok' | 'cancelled'> => {
      if (!auth) throw new AuthError('auth/unavailable');
      const current = auth.currentUser;
      if (!current) return 'ok';
      const kind = providerOf(current);

      // 1. Re-authenticate first: both revocation and deletion refuse a stale
      //    session, and finding that out after the purges would strand the
      //    account half-deleted.
      let authorizationCode: string | null = null;
      try {
        if (kind === 'apple') {
          const apple = await appleCredential();
          if (apple === 'cancelled') return 'cancelled';
          await reauthenticateWithCredential(current, apple.credential);
          authorizationCode = apple.authorizationCode;
        } else if (kind === 'google') {
          const google = await googleIdToken();
          if (google === 'cancelled') return 'cancelled';
          await reauthenticateWithCredential(current, GoogleAuthProvider.credential(google.idToken, google.accessToken ?? undefined));
        } else if (kind === 'password') {
          if (!opts.password) throw new AuthError('auth/missing-password');
          await reauthenticateWithCredential(
            current,
            EmailAuthProvider.credential(current.email ?? '', opts.password),
          );
        }
      } catch (error) {
        throw wrap(error);
      }

      // 2. What the account holds elsewhere: relay meter, synced data.
      for (const purge of purges) await purge(current.uid, getIdToken);

      // 3. Apple requires the Sign in with Apple token to be revoked when the
      //    account goes; then the user itself.
      try {
        if (kind === 'apple' && authorizationCode) await revokeAccessToken(auth, authorizationCode);
        await deleteUser(current);
      } catch (error) {
        throw wrap(error);
      }
      appleCode.current = null;
      return 'ok';
    },
    [auth, getIdToken],
  );

  const status: AuthStatus = !firebaseReady || !auth ? 'unavailable' : !ready ? 'loading' : user ? 'signedIn' : 'signedOut';

  const value = useMemo<AuthContextType>(
    () => ({
      status,
      user,
      ready,
      getIdToken,
      signInWithApple,
      signInWithGoogle,
      signInWithEmail,
      createAccount,
      resetPassword,
      signOut,
      deleteAccount,
    }),
    [status, user, ready, getIdToken, signInWithApple, signInWithGoogle, signInWithEmail, createAccount, resetPassword, signOut, deleteAccount],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextType {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
}
