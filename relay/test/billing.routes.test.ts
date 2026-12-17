import { exportPKCS8, generateKeyPair } from 'jose';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { __resetBillingCacheForTests } from '../src/billing';
import worker, { type Env } from '../src/index';
import { appAccountTokenFor } from '../src/uuid';
import { fakeJws, idToken, installTestJwks, MemoryConnectNamespace, MemoryKV, MemoryMeterNamespace, TEST_PROJECT } from './helpers';

/**
 * /billing/verify and /billing/notify at the Worker level, with Apple's API
 * stubbed. What is pinned: the tier follows Apple's answer for THIS account,
 * a forged notification grants nothing, an unreachable Apple changes nothing,
 * and account deletion forgets the mapping.
 */

const BUNDLE = 'com.skeypr.app';
const DAY = 86_400_000;
let pem = '';

beforeAll(async () => {
  await installTestJwks();
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  pem = await exportPKCS8(privateKey);
});

afterEach(() => {
  vi.unstubAllGlobals();
  __resetBillingCacheForTests();
});

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    PAIRINGS: new MemoryKV() as unknown as KVNamespace,
    SESSION: {} as DurableObjectNamespace,
    METER: new MemoryMeterNamespace({ FREE_DAILY_CAPTURES: '3', PLUS_DAILY_CAPTURES: '300' }) as unknown as DurableObjectNamespace,
    CONNECT: new MemoryConnectNamespace() as unknown as DurableObjectNamespace,
    DRY_RUN: 'true',
    TOKEN_SECRET: 'test-token-secret',
    PAIR_SECRET: 'test-pair-secret',
    FIREBASE_PROJECT_ID: TEST_PROJECT,
    APPLE_BUNDLE_ID: BUNDLE,
    ASC_ISSUER_ID: '57246542-96fe-1a63-e053-0824d011072a',
    ASC_IAP_KEY_ID: 'ABC123DEFG',
    ASC_IAP_PRIVATE_KEY: pem,
    ...overrides,
  };
}

interface AppleSub {
  status?: number;
  productId?: string;
  transactionId?: string;
  originalTransactionId?: string;
  expiresDate?: number;
  appAccountToken: string;
  bundleId?: string;
  revocationDate?: number;
}

function statusBody(subs: AppleSub[], environment: 'Production' | 'Sandbox' = 'Sandbox') {
  return {
    environment,
    bundleId: BUNDLE,
    appAppleId: 6756876182,
    data: [
      {
        subscriptionGroupIdentifier: '21000000',
        lastTransactions: subs.map((s) => ({
          originalTransactionId: s.originalTransactionId ?? '2000000000000001',
          status: s.status ?? 1,
          signedTransactionInfo: fakeJws({
            transactionId: s.transactionId ?? '2000000000000002',
            originalTransactionId: s.originalTransactionId ?? '2000000000000001',
            bundleId: s.bundleId ?? BUNDLE,
            productId: s.productId ?? 'com.skeypr.app.plus.monthly',
            expiresDate: s.expiresDate ?? Date.now() + 30 * DAY,
            appAccountToken: s.appAccountToken,
            environment,
            type: 'Auto-Renewable Subscription',
            inAppOwnershipType: 'PURCHASED',
            ...(s.revocationDate !== undefined ? { revocationDate: s.revocationDate } : {}),
          }),
          signedRenewalInfo: fakeJws({ autoRenewStatus: 1 }),
        })),
      },
    ],
  };
}

/**
 * Stand in for Apple: production 404s (sandbox purchase), sandbox answers
 * with `subs`. Records every call so a test can prove Apple was (not) asked.
 */
function stubApple(subs: AppleSub[] | null, opts: { productionStatus?: number; sandboxStatus?: number } = {}) {
  const calls: { url: string; auth: string | null }[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    calls.push({ url, auth: headers.get('Authorization') });
    if (url.startsWith('https://api.storekit.itunes.apple.com/')) {
      return new Response('{"errorCode":4040010}', { status: opts.productionStatus ?? 404 });
    }
    if (url.startsWith('https://api.storekit-sandbox.itunes.apple.com/')) {
      const status = opts.sandboxStatus ?? (subs ? 200 : 404);
      return new Response(status === 200 ? JSON.stringify(statusBody(subs ?? [])) : '{}', { status });
    }
    return new Response('unexpected host', { status: 500 });
  });
  return calls;
}

const verify = (token: string, body: unknown = { transactionId: '2000000000000002' }) =>
  new Request('https://relay.test/billing/verify', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });

const notify = (payload: Record<string, unknown>) =>
  new Request('https://relay.test/billing/notify', { method: 'POST', body: JSON.stringify({ signedPayload: fakeJws(payload) }) });

const me = (token: string, method = 'GET') =>
  new Request('https://relay.test/me', { method, headers: { Authorization: `Bearer ${token}` } });

const tierOf = async (env: Env, token: string) =>
  ((await (await worker.fetch(me(token), env)).json()) as { tier: string; until: number | null }).tier;

describe('POST /billing/verify', () => {
  it('needs an account, a configuration and a transaction id', async () => {
    expect((await worker.fetch(verify(''), makeEnv())).status).toBe(401);
    const disabled = await worker.fetch(verify(await idToken()), makeEnv({ ASC_IAP_PRIVATE_KEY: undefined }));
    expect(disabled.status).toBe(503);
    expect(await disabled.json()).toMatchObject({ error: 'billing_disabled' });
    expect((await worker.fetch(verify(await idToken(), { transactionId: '' }), makeEnv())).status).toBe(400);
    expect((await worker.fetch(verify(await idToken(), { transactionId: 'x'.repeat(65) }), makeEnv())).status).toBe(400);
  });

  it('grants Plus for a live subscription bought by this account, with Apple asked over a signed JWT', async () => {
    const env = makeEnv();
    const token = await idToken('buyer');
    const calls = stubApple([{ appAccountToken: await appAccountTokenFor('buyer') }]);

    const response = await worker.fetch(verify(token), env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ tier: 'plus', productId: 'com.skeypr.app.plus.monthly', environment: 'Sandbox', status: 1 });
    expect(body.until).toBeGreaterThan(Date.now());

    // Production first, then sandbox; each call carried the API token.
    expect(calls.map((c) => new URL(c.url).host)).toEqual(['api.storekit.itunes.apple.com', 'api.storekit-sandbox.itunes.apple.com']);
    expect(calls.every((c) => c.auth?.startsWith('Bearer ey'))).toBe(true);
    expect(calls[1]!.url).toContain('/inApps/v1/subscriptions/2000000000000002');

    const status = (await (await worker.fetch(me(token), env)).json()) as { tier: string; until: number; usage: { limit: number } };
    expect(status.tier).toBe('plus');
    expect(status.usage.limit).toBe(300);
  });

  it('refuses a subscription that belongs to another account, and grants nothing', async () => {
    const env = makeEnv();
    stubApple([{ appAccountToken: await appAccountTokenFor('someone-else') }]);
    const response = await worker.fetch(verify(await idToken('thief')), env);
    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({ error: 'not_entitled', reason: 'wrong_account', tier: 'free' });
    expect(await tierOf(env, await idToken('thief'))).toBe('free');
  });

  it('lapses Plus when Apple says this account’s subscription expired', async () => {
    const env = makeEnv();
    const token = await idToken('lapsed');
    const mine = await appAccountTokenFor('lapsed');
    stubApple([{ appAccountToken: mine }]);
    expect((await worker.fetch(verify(token), env)).status).toBe(200);
    expect(await tierOf(env, token)).toBe('plus');

    stubApple([{ appAccountToken: mine, status: 2, expiresDate: Date.now() - DAY }]);
    const response = await worker.fetch(verify(token), env);
    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({ reason: 'expired', tier: 'free' });
    expect(await tierOf(env, token)).toBe('free');
  });

  it('changes nothing when Apple cannot be reached, and says so', async () => {
    const env = makeEnv();
    const token = await idToken('unlucky');
    const mine = await appAccountTokenFor('unlucky');
    stubApple([{ appAccountToken: mine }]);
    expect((await worker.fetch(verify(token), env)).status).toBe(200);

    stubApple(null, { productionStatus: 500 });
    const response = await worker.fetch(verify(token), env);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: 'apple_unavailable' });
    expect(await tierOf(env, token)).toBe('plus');
  });

  it('a transaction Apple has never heard of is not_found, and grants nothing', async () => {
    const env = makeEnv();
    stubApple(null);
    const response = await worker.fetch(verify(await idToken('nobody')), env);
    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({ reason: 'not_found' });
  });

  it('never lets billing downgrade a tier the owner set by hand', async () => {
    const env = makeEnv();
    const token = await idToken('reviewer');
    await worker.fetch(
      new Request('https://relay.test/admin/tier', {
        method: 'POST',
        headers: { Authorization: 'Bearer test-pair-secret' },
        body: JSON.stringify({ uid: 'reviewer', tier: 'plus' }),
      }),
      env,
    );
    stubApple([{ appAccountToken: await appAccountTokenFor('reviewer'), status: 2, expiresDate: Date.now() - DAY }]);
    expect((await worker.fetch(verify(token), env)).status).toBe(402);
    expect(await tierOf(env, token)).toBe('plus');
  });
});

describe('POST /billing/notify', () => {
  const renewal = (originalTransactionId = '2000000000000001', transactionId = '2000000000000009') => ({
    notificationType: 'DID_RENEW',
    data: {
      environment: 'Sandbox',
      bundleId: BUNDLE,
      signedTransactionInfo: fakeJws({
        transactionId,
        originalTransactionId,
        bundleId: BUNDLE,
        productId: 'com.skeypr.app.plus.monthly',
        environment: 'Sandbox',
      }),
    },
  });

  it('answers Apple’s test notification and shrugs at junk', async () => {
    const env = makeEnv();
    expect(await (await worker.fetch(notify({ notificationType: 'TEST' }), env)).json()).toMatchObject({ ok: true, test: true });
    const junk = await worker.fetch(new Request('https://relay.test/billing/notify', { method: 'POST', body: 'not json' }), env);
    expect(junk.status).toBe(200);
    expect(await junk.json()).toMatchObject({ ok: true, ignored: 'invalid_json' });
    const noSig = await worker.fetch(new Request('https://relay.test/billing/notify', { method: 'POST', body: '{}' }), env);
    expect(await noSig.json()).toMatchObject({ ok: true, ignored: 'unreadable' });
  });

  it('a forged notification for an unknown transaction grants nothing and never asks Apple', async () => {
    const env = makeEnv();
    const calls = stubApple([{ appAccountToken: await appAccountTokenFor('victim') }]);
    const response = await worker.fetch(notify(renewal('9999999999999999')), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, ignored: 'unknown_account' });
    expect(calls).toHaveLength(0);
    expect(await tierOf(env, await idToken('victim'))).toBe('free');
  });

  it('a notification for a verified account re-asks Apple and applies the answer both ways', async () => {
    const env = makeEnv();
    const token = await idToken('subscriber');
    const mine = await appAccountTokenFor('subscriber');
    stubApple([{ appAccountToken: mine }]);
    expect((await worker.fetch(verify(token), env)).status).toBe(200);

    // Apple now says expired: the notification (whatever it claims) lapses the tier.
    stubApple([{ appAccountToken: mine, status: 2, expiresDate: Date.now() - DAY }]);
    const lapsed = await worker.fetch(notify(renewal()), env);
    expect(lapsed.status).toBe(200);
    expect(await lapsed.json()).toMatchObject({ ok: true, refreshed: 'not_entitled', reason: 'expired' });
    expect(await tierOf(env, token)).toBe('free');

    // And back: a real renewal re-grants without the app doing anything.
    stubApple([{ appAccountToken: mine, transactionId: '2000000000000009', expiresDate: Date.now() + 60 * DAY }]);
    const renewed = await worker.fetch(notify(renewal()), env);
    expect(await renewed.json()).toMatchObject({ ok: true, refreshed: 'entitled' });
    expect(await tierOf(env, token)).toBe('plus');
  });

  it('a forged notification naming a real account cannot downgrade it: Apple’s answer still rules', async () => {
    const env = makeEnv();
    const token = await idToken('target');
    const mine = await appAccountTokenFor('target');
    stubApple([{ appAccountToken: mine }]);
    expect((await worker.fetch(verify(token), env)).status).toBe(200);

    const forged = await worker.fetch(
      notify({ ...renewal(), notificationType: 'REFUND', subtype: 'REVOKED' }),
      env,
    );
    expect(forged.status).toBe(200);
    expect(await forged.json()).toMatchObject({ refreshed: 'entitled' });
    expect(await tierOf(env, token)).toBe('plus');
  });

  it('asks Apple to retry when Apple itself is down', async () => {
    const env = makeEnv();
    const token = await idToken('patient');
    stubApple([{ appAccountToken: await appAccountTokenFor('patient') }]);
    expect((await worker.fetch(verify(token), env)).status).toBe(200);
    stubApple(null, { productionStatus: 503, sandboxStatus: 503 });
    expect((await worker.fetch(notify(renewal()), env)).status).toBe(503);
    expect(await tierOf(env, token)).toBe('plus');
  });
});

describe('DELETE /me and billing', () => {
  it('forgets the transaction mapping so a later notification finds nobody', async () => {
    const env = makeEnv();
    const token = await idToken('leaver');
    stubApple([{ appAccountToken: await appAccountTokenFor('leaver') }]);
    expect((await worker.fetch(verify(token), env)).status).toBe(200);
    expect((await worker.fetch(me(await idToken('leaver', { claims: { auth_time: Math.floor(Date.now() / 1000) - 30 } }), 'DELETE'), env)).status).toBe(204);

    const calls = stubApple([{ appAccountToken: await appAccountTokenFor('leaver') }]);
    const after = await worker.fetch(
      notify({
        notificationType: 'DID_RENEW',
        data: {
          environment: 'Sandbox',
          signedTransactionInfo: fakeJws({
            transactionId: '2000000000000009',
            originalTransactionId: '2000000000000001',
            bundleId: BUNDLE,
            productId: 'com.skeypr.app.plus.monthly',
          }),
        },
      }),
      env,
    );
    expect(await after.json()).toMatchObject({ ignored: 'unknown_account' });
    expect(calls).toHaveLength(0);
    expect(await tierOf(env, token)).toBe('free');
  });
});
