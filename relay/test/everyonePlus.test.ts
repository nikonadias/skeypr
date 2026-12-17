import { describe, expect, it } from 'vitest';

import type { Env } from '../src/index';
import { app, callTool, connectAssistant, installFakeAg9, makeEnv, setPlus, SNAPSHOT } from './controlHelpers';
import { MemoryConnectNamespace, MemoryMeterNamespace } from './helpers';

/**
 * While Skeypr is free (EVERYONE_PLUS = "true") nothing is gated: an account
 * that never had Plus, or whose Plus lapsed, connects an assistant and gets
 * answers, and /me says Plus. With the switch off the tiers are exactly as
 * before; the rest of the suite runs that way.
 */

function freeForAll(): Env {
  const env = makeEnv();
  const connectNs = new MemoryConnectNamespace();
  connectNs.doEnv.EVERYONE_PLUS = 'true';
  return {
    ...env,
    EVERYONE_PLUS: 'true',
    METER: new MemoryMeterNamespace({ EVERYONE_PLUS: 'true' }) as unknown as DurableObjectNamespace,
    CONNECT: connectNs as unknown as DurableObjectNamespace,
  };
}

describe('EVERYONE_PLUS', () => {
  it('an account that never had Plus connects an assistant and is answered', async () => {
    installFakeAg9();
    const env = freeForAll();
    await setPlus(env, 'ep1', 'free');
    const { token } = await connectAssistant(env, 'ep1');
    await app(env, 'ep1', 'PUT', '/me/snapshot', { snapshot: SNAPSHOT });
    expect((await callTool(env, token, 'get_week')).isError).toBe(false);
    expect((await app(env, 'ep1', 'GET', '/me/connect')).body.plus.state).toBe('active');
    const me = (await app(env, 'ep1', 'GET', '/me')).body;
    expect(me.tier).toBe('plus');
    expect(me.usage.limit).toBe(300);
  });

  it('a lapsed subscription does not lock anything while the switch is on', async () => {
    installFakeAg9();
    const env = freeForAll();
    await setPlus(env, 'ep2', 'lapsed');
    const { token } = await connectAssistant(env, 'ep2');
    await app(env, 'ep2', 'PUT', '/me/snapshot', { snapshot: SNAPSHOT });
    expect((await callTool(env, token, 'get_week')).isError).toBe(false);
  });

  it('with the switch off a free account is still refused a connection code', async () => {
    installFakeAg9();
    const env = makeEnv();
    await setPlus(env, 'ep3', 'free');
    await expect(connectAssistant(env, 'ep3')).rejects.toThrow();
  });
});
