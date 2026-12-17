import { authErrorKey } from '../authErrors';

describe('authErrorKey', () => {
  it('maps the credential family to one line', () => {
    for (const code of ['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found']) {
      expect(authErrorKey(code)).toBe('account.err.invalid');
    }
  });

  it('maps the actionable ones', () => {
    expect(authErrorKey('auth/email-already-in-use')).toBe('account.err.inUse');
    expect(authErrorKey('auth/weak-password')).toBe('account.err.weak');
    expect(authErrorKey('auth/invalid-email')).toBe('account.err.email');
    expect(authErrorKey('auth/network-request-failed')).toBe('account.err.network');
    expect(authErrorKey('auth/requires-recent-login')).toBe('account.err.recent');
  });

  it('never shows a code the user cannot act on', () => {
    expect(authErrorKey('auth/internal-error')).toBe('account.err.generic');
    expect(authErrorKey(undefined)).toBe('account.err.generic');
  });
});
