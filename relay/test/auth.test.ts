import { beforeAll, describe, expect, it } from 'vitest';

import { verifyFirebaseIdToken } from '../src/auth';
import { idToken, installTestJwks, TEST_PROJECT } from './helpers';
import { appAccountTokenFor, uuidV5 } from '../src/uuid';

beforeAll(installTestJwks);

describe('verifyFirebaseIdToken', () => {
  it('accepts a token for this project and returns the account', async () => {
    const who = await verifyFirebaseIdToken(await idToken('abc123'), TEST_PROJECT, Date.now());
    expect(who).toEqual({ uid: 'abc123', email: 'abc123@example.test', provider: 'password' });
  });

  it('rejects another project, an expired token, garbage, and a missing project id', async () => {
    const now = Date.now();
    expect(await verifyFirebaseIdToken(await idToken('x', { audience: 'other' }), TEST_PROJECT, now)).toBeNull();
    expect(
      await verifyFirebaseIdToken(await idToken('x', { issuer: 'https://securetoken.google.com/other' }), TEST_PROJECT, now),
    ).toBeNull();
    expect(await verifyFirebaseIdToken(await idToken('x', { expiresIn: '-10s' }), TEST_PROJECT, now)).toBeNull();
    expect(await verifyFirebaseIdToken('not.a.jwt', TEST_PROJECT, now)).toBeNull();
    expect(await verifyFirebaseIdToken(null, TEST_PROJECT, now)).toBeNull();
    expect(await verifyFirebaseIdToken(await idToken('x'), undefined, now)).toBeNull();
  });

  it('rejects a token signed by a key it does not know', async () => {
    expect(await verifyFirebaseIdToken(await idToken('x', { kid: 'stranger' }), TEST_PROJECT, Date.now())).toBeNull();
  });

  it('refuses a subject that could not be a Firebase uid', async () => {
    const weird = await idToken('has spaces and/slashes');
    expect(await verifyFirebaseIdToken(weird, TEST_PROJECT, Date.now())).toBeNull();
  });
});

describe('uuidV5', () => {
  it('matches the RFC 4122 test vector', async () => {
    // DNS namespace, "python.org" → RFC-documented value.
    expect(await uuidV5('6ba7b810-9dad-11d1-80b4-00c04fd430c8', 'python.org')).toBe(
      '886313e1-3b8a-5372-9b90-0c9aee199e5d',
    );
  });

  it('is deterministic per account and different across accounts', async () => {
    expect(await appAccountTokenFor('u1')).toBe(await appAccountTokenFor('u1'));
    expect(await appAccountTokenFor('u1')).not.toBe(await appAccountTokenFor('u2'));
  });
});
