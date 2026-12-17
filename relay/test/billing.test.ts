import { exportPKCS8, exportSPKI, generateKeyPair, importSPKI, jwtVerify } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  __resetBillingCacheForTests,
  appStoreJwt,
  billingConfigFromEnv,
  decodeJwsPayload,
  entitlementFrom,
  JWT_TTL_SECONDS,
  parseNotification,
  parseStatusResponse,
  SUBSCRIPTION_STATUS,
  type BillingConfig,
  type SubscriptionSnapshot,
} from '../src/billing';
import { appAccountTokenFor, uuidV5 } from '../src/uuid';
import { fakeJws } from './helpers';

const BUNDLE = 'com.skeypr.app';
const NOW = Date.UTC(2026, 8, 20, 12, 0, 0);
const DAY = 86_400_000;

let token = '';
beforeAll(async () => {
  token = await appAccountTokenFor('user-one');
});

function snap(
  over: Partial<SubscriptionSnapshot['transaction']> = {},
  status: number = SUBSCRIPTION_STATUS.active,
  renewal?: SubscriptionSnapshot['renewal'],
): SubscriptionSnapshot {
  return {
    status,
    transaction: {
      transactionId: 't-2',
      originalTransactionId: 't-1',
      bundleId: BUNDLE,
      productId: 'com.skeypr.app.plus.monthly',
      expiresDate: NOW + 20 * DAY,
      appAccountToken: token,
      environment: 'Sandbox',
      ...over,
    },
    ...(renewal ? { renewal } : {}),
  };
}

describe('uuidV5', () => {
  it('matches the RFC 4122 example vector', async () => {
    expect(await uuidV5('6ba7b810-9dad-11d1-80b4-00c04fd430c8', 'www.example.com')).toBe(
      '2ed6657d-e927-568b-95e1-2665a8aea6a2',
    );
  });

  it('is deterministic per uid and different across uids', async () => {
    expect(await appAccountTokenFor('a')).toBe(await appAccountTokenFor('a'));
    expect(await appAccountTokenFor('a')).not.toBe(await appAccountTokenFor('b'));
  });
});

describe('entitlementFrom', () => {
  // Built per test: `token` is resolved in beforeAll, after describe collection.
  let expect_: { bundleId: string; appAccountToken: string; nowMs: number };
  beforeAll(() => {
    expect_ = { bundleId: BUNDLE, appAccountToken: token, nowMs: NOW };
  });

  it('grants an active subscription until its expiry', () => {
    expect(entitlementFrom([snap()], expect_)).toEqual({
      entitled: true,
      until: NOW + 20 * DAY,
      productId: 'com.skeypr.app.plus.monthly',
      originalTransactionId: 't-1',
      status: 1,
    });
  });

  it('continues service through a billing grace period', () => {
    const e = entitlementFrom(
      [snap({ expiresDate: NOW - DAY }, SUBSCRIPTION_STATUS.gracePeriod, { gracePeriodExpiresDate: NOW + 10 * DAY })],
      expect_,
    );
    expect(e).toMatchObject({ entitled: true, until: NOW + 10 * DAY, status: 4 });
  });

  it('refuses expired, revoked and billing-retry, naming which', () => {
    expect(entitlementFrom([snap({ expiresDate: NOW - 1 }, SUBSCRIPTION_STATUS.expired)], expect_)).toMatchObject({
      entitled: false,
      reason: 'expired',
      originalTransactionId: 't-1',
    });
    expect(entitlementFrom([snap({ revocationDate: NOW - DAY })], expect_)).toMatchObject({ reason: 'revoked' });
    expect(entitlementFrom([snap({}, SUBSCRIPTION_STATUS.revoked)], expect_)).toMatchObject({ reason: 'revoked' });
    expect(entitlementFrom([snap({}, SUBSCRIPTION_STATUS.billingRetry)], expect_)).toMatchObject({ reason: 'billing_retry' });
    // An "active" status with the expiry behind us is still expired.
    expect(entitlementFrom([snap({ expiresDate: NOW - 1 })], expect_)).toMatchObject({ reason: 'expired' });
  });

  it('refuses another bundle, another product, another account', () => {
    expect(entitlementFrom([snap({ bundleId: 'com.other.app' })], expect_)).toMatchObject({ reason: 'wrong_bundle' });
    expect(entitlementFrom([snap({ productId: 'com.skeypr.app.tipjar' })], expect_)).toMatchObject({ reason: 'wrong_product' });
    expect(entitlementFrom([snap({ appAccountToken: '00000000-0000-5000-8000-000000000000' })], expect_)).toMatchObject({
      reason: 'wrong_account',
    });
    expect(entitlementFrom([snap({ appAccountToken: undefined })], expect_)).toMatchObject({ reason: 'wrong_account' });
    expect(entitlementFrom([], expect_)).toEqual({ entitled: false, reason: 'not_found' });
  });

  it('compares the account token case-insensitively', () => {
    expect(entitlementFrom([snap({ appAccountToken: token.toUpperCase() })], expect_)).toMatchObject({ entitled: true });
  });

  it('takes the most generous valid subscription when several exist', () => {
    const e = entitlementFrom(
      [
        snap({ productId: 'com.skeypr.app.plus.monthly', expiresDate: NOW - DAY }, SUBSCRIPTION_STATUS.expired),
        snap({ productId: 'com.skeypr.app.plus.yearly', originalTransactionId: 'y-1', expiresDate: NOW + 300 * DAY }),
      ],
      expect_,
    );
    expect(e).toMatchObject({ entitled: true, productId: 'com.skeypr.app.plus.yearly', originalTransactionId: 'y-1' });
  });

  it('never lets a valid subscription on someone else’s token count for this account', () => {
    const e = entitlementFrom(
      [
        snap({ appAccountToken: '11111111-1111-5111-8111-111111111111', expiresDate: NOW + 300 * DAY }),
        snap({ expiresDate: NOW - 1 }, SUBSCRIPTION_STATUS.expired),
      ],
      expect_,
    );
    expect(e).toMatchObject({ entitled: false, reason: 'expired' });
  });
});

describe('parsing Apple payloads', () => {
  it('decodes a JWS payload and rejects junk', () => {
    expect(decodeJwsPayload(fakeJws({ a: 1 }))).toEqual({ a: 1 });
    expect(decodeJwsPayload('not.a.jws')).toBeNull();
    expect(decodeJwsPayload(42)).toBeNull();
    expect(decodeJwsPayload('')).toBeNull();
  });

  it('reads a status response into snapshots and drops malformed entries', () => {
    const body = {
      environment: 'Sandbox',
      bundleId: BUNDLE,
      data: [
        {
          subscriptionGroupIdentifier: '2100',
          lastTransactions: [
            {
              originalTransactionId: 't-1',
              status: 1,
              signedTransactionInfo: fakeJws({
                transactionId: 't-2',
                originalTransactionId: 't-1',
                bundleId: BUNDLE,
                productId: 'com.skeypr.app.plus.monthly',
                expiresDate: NOW + DAY,
                appAccountToken: token.toUpperCase(),
                environment: 'Sandbox',
              }),
              signedRenewalInfo: fakeJws({ autoRenewStatus: 1, gracePeriodExpiresDate: NOW + 2 * DAY }),
            },
            { originalTransactionId: 'junk', status: 1, signedTransactionInfo: 'garbage' },
          ],
        },
      ],
    };
    const parsed = parseStatusResponse(body);
    expect(parsed.environment).toBe('Sandbox');
    expect(parsed.snapshots).toHaveLength(1);
    expect(parsed.snapshots[0]).toMatchObject({
      status: 1,
      transaction: { transactionId: 't-2', originalTransactionId: 't-1', appAccountToken: token },
      renewal: { autoRenewStatus: 1, gracePeriodExpiresDate: NOW + 2 * DAY },
    });
    expect(parseStatusResponse(null).snapshots).toEqual([]);
    expect(parseStatusResponse({ data: 'nope' }).snapshots).toEqual([]);
  });

  it('reads a V2 notification down to the transaction it is about', () => {
    const hint = parseNotification({
      signedPayload: fakeJws({
        notificationType: 'DID_RENEW',
        subtype: 'BILLING_RECOVERY',
        data: {
          environment: 'Sandbox',
          signedTransactionInfo: fakeJws({
            transactionId: 't-9',
            originalTransactionId: 't-1',
            bundleId: BUNDLE,
            productId: 'com.skeypr.app.plus.monthly',
          }),
        },
      }),
    });
    expect(hint).toEqual({
      notificationType: 'DID_RENEW',
      subtype: 'BILLING_RECOVERY',
      transactionId: 't-9',
      originalTransactionId: 't-1',
      environment: 'Sandbox',
    });
    expect(parseNotification({ signedPayload: fakeJws({ notificationType: 'TEST' }) })).toEqual({ notificationType: 'TEST' });
    expect(parseNotification({})).toBeNull();
    expect(parseNotification({ signedPayload: 'x' })).toBeNull();
  });
});

describe('the App Store Server API token', () => {
  let config: BillingConfig;
  let publicPem = '';

  beforeAll(async () => {
    const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
    publicPem = await exportSPKI(publicKey);
    config = {
      issuerId: '57246542-96fe-1a63-e053-0824d011072a',
      keyId: 'ABC123DEFG',
      bundleId: BUNDLE,
      privateKeyPem: await exportPKCS8(privateKey),
    };
  });

  it('carries exactly the claims Apple checks, signed ES256 with the key id in the header', async () => {
    __resetBillingCacheForTests();
    const jwt = await appStoreJwt(config, NOW);
    const { payload, protectedHeader } = await jwtVerify(jwt, await importSPKI(publicPem, 'ES256'), {
      issuer: config.issuerId,
      audience: 'appstoreconnect-v1',
      currentDate: new Date(NOW),
    });
    expect(protectedHeader).toMatchObject({ alg: 'ES256', kid: 'ABC123DEFG', typ: 'JWT' });
    expect(payload.bid).toBe(BUNDLE);
    expect(payload.iat).toBe(Math.floor(NOW / 1000));
    expect(payload.exp! - payload.iat!).toBe(JWT_TTL_SECONDS);
    expect(JWT_TTL_SECONDS).toBeLessThanOrEqual(60 * 60);
  });

  it('reuses a token until it nears expiry, then mints a new one', async () => {
    __resetBillingCacheForTests();
    const first = await appStoreJwt(config, NOW);
    expect(await appStoreJwt(config, NOW + 5 * 60_000)).toBe(first);
    expect(await appStoreJwt(config, NOW + (JWT_TTL_SECONDS - 30) * 1000)).not.toBe(first);
  });

  it('accepts a key pasted with literal \\n or without its PEM armour', async () => {
    __resetBillingCacheForTests();
    const escaped = config.privateKeyPem.replace(/\n/g, '\\n');
    const fromEscaped = billingConfigFromEnv({
      ASC_ISSUER_ID: config.issuerId,
      ASC_IAP_KEY_ID: config.keyId,
      ASC_IAP_PRIVATE_KEY: escaped,
      APPLE_BUNDLE_ID: BUNDLE,
    });
    expect(fromEscaped).not.toBeNull();
    await expect(appStoreJwt(fromEscaped!, NOW)).resolves.toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);

    const bare = config.privateKeyPem
      .replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '')
      .replace(/\s+/g, '');
    const fromBare = billingConfigFromEnv({
      ASC_ISSUER_ID: config.issuerId,
      ASC_IAP_KEY_ID: config.keyId,
      ASC_IAP_PRIVATE_KEY: bare,
      APPLE_BUNDLE_ID: BUNDLE,
    });
    __resetBillingCacheForTests();
    await expect(appStoreJwt(fromBare!, NOW)).resolves.toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
  });

  it('is disabled unless every piece of configuration is present', () => {
    expect(billingConfigFromEnv({})).toBeNull();
    expect(billingConfigFromEnv({ ASC_ISSUER_ID: 'i', ASC_IAP_KEY_ID: 'k', APPLE_BUNDLE_ID: BUNDLE })).toBeNull();
    expect(billingConfigFromEnv({ ASC_ISSUER_ID: 'i', ASC_IAP_KEY_ID: 'k', ASC_IAP_PRIVATE_KEY: 'p' })).toBeNull();
  });
});
