import type { TransKey } from '@/lib/translations';

/**
 * Firebase Auth error codes → the one line the user should read. Anything
 * unrecognised gets the generic line rather than a code they cannot act on.
 */
export function authErrorKey(code: string | undefined): TransKey {
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/invalid-login-credentials':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'account.err.invalid';
    case 'auth/email-already-in-use':
      return 'account.err.inUse';
    case 'auth/weak-password':
      return 'account.err.weak';
    case 'auth/invalid-email':
    case 'auth/missing-email':
      return 'account.err.email';
    case 'auth/network-request-failed':
      return 'account.err.network';
    case 'auth/too-many-requests':
      return 'account.err.tooMany';
    case 'auth/user-disabled':
      return 'account.err.disabled';
    case 'auth/requires-recent-login':
      return 'account.err.recent';
    default:
      return 'account.err.generic';
  }
}
