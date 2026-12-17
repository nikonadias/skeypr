import { describe, expect, it } from 'vitest';
import {
  buildTokenPayload,
  hasScope,
  scopesForRole,
  signToken,
  TOKEN_TTL_SECONDS,
  verifyToken,
} from '../src/tokens';

const SECRET = 'test-secret';
const T0 = Date.UTC(2026, 6, 3, 9, 0, 0);

describe('token scoping', () => {
  it('desktop tokens get receive/result scopes only', () => {
    const payload = buildTokenPayload('sess-1', 'desktop', T0);
    expect(payload.scope).toEqual(['relay:receive', 'relay:result']);
    expect(hasScope(payload, 'relay:receive')).toBe(true);
    expect(hasScope(payload, 'relay:send')).toBe(false);
    expect(hasScope(payload, 'relay:read')).toBe(false);
  });

  it('phone tokens get send/read scopes only', () => {
    const payload = buildTokenPayload('sess-1', 'phone', T0);
    expect(payload.scope).toEqual(['relay:send', 'relay:read']);
    expect(hasScope(payload, 'relay:send')).toBe(true);
    expect(hasScope(payload, 'relay:result')).toBe(false);
  });

  it('scopesForRole returns a copy, not the shared array', () => {
    const a = scopesForRole('phone');
    a.push('relay:everything');
    expect(scopesForRole('phone')).toEqual(['relay:send', 'relay:read']);
  });
});

describe('sign/verify lifecycle', () => {
  it('round-trips a valid token', async () => {
    const payload = buildTokenPayload('sess-1', 'phone', T0);
    const token = await signToken(payload, SECRET);
    const verified = await verifyToken(token, SECRET, T0 + 1000);
    expect(verified).toEqual(payload);
  });

  it('tokens are short-lived: expiry is iat + TTL', () => {
    const payload = buildTokenPayload('sess-1', 'desktop', T0);
    expect(payload.exp - payload.iat).toBe(TOKEN_TTL_SECONDS);
  });

  it('rejects an expired token', async () => {
    const payload = buildTokenPayload('sess-1', 'phone', T0);
    const token = await signToken(payload, SECRET);
    const afterExpiry = T0 + (TOKEN_TTL_SECONDS + 1) * 1000;
    expect(await verifyToken(token, SECRET, afterExpiry)).toBeNull();
    // still valid one second before expiry
    const beforeExpiry = T0 + (TOKEN_TTL_SECONDS - 1) * 1000;
    expect(await verifyToken(token, SECRET, beforeExpiry)).not.toBeNull();
  });

  it('rejects a token signed with a different secret', async () => {
    const payload = buildTokenPayload('sess-1', 'phone', T0);
    const token = await signToken(payload, 'other-secret');
    expect(await verifyToken(token, SECRET, T0)).toBeNull();
  });

  it('rejects a tampered payload (scope escalation attempt)', async () => {
    const payload = buildTokenPayload('sess-1', 'phone', T0);
    const token = await signToken(payload, SECRET);
    const sig = token.split('.')[1]!;
    const escalated = { ...payload, scope: [...payload.scope, 'relay:result'] };
    const tamperedBody = btoa(JSON.stringify(escalated))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(await verifyToken(`${tamperedBody}.${sig}`, SECRET, T0)).toBeNull();
  });

  it('rejects malformed tokens', async () => {
    expect(await verifyToken('', SECRET, T0)).toBeNull();
    expect(await verifyToken('no-dot-here', SECRET, T0)).toBeNull();
    expect(await verifyToken('a.b.c!!', SECRET, T0)).toBeNull();
    expect(await verifyToken('.onlysig', SECRET, T0)).toBeNull();
  });
});
