import {
  effectiveAllowed,
  fetchConnectState,
  NoDeviceError,
  pollStepUp,
  startPalmBinding,
  startStepUp,
  updateConnection,
  ConnectUnavailableError,
} from '../connectClient';

/**
 * The app's half of the control panel, against a scripted relay. What is
 * pinned: a 428 becomes `palm_required` with the kind and family the caller
 * needs to open a step-up, a 409 is `beyond_grant`, the person's identity
 * parses with its policy defaulting to "ask", and effectiveAllowed is the
 * grant narrowed by the person — never wider.
 */

jest.mock('../privacy', () => ({ requireConsent: jest.fn(async () => undefined) }));

const reply = (status: number, body: unknown) =>
  jest.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;

describe('updateConnection', () => {
  it('returns the connection on success', async () => {
    const fetchImpl = reply(200, { ok: true, connection: { family: 'f1', clientId: 'c', clientName: 'Claude', scope: ['calendar:read'], createdAt: 1, lastUsedAt: 2, paused: true } });
    const out = await updateConnection('f1', { paused: true }, 'tok', fetchImpl);
    expect(out).toEqual({ ok: true, connection: expect.objectContaining({ family: 'f1', paused: true }) });
    const [url, init] = (fetchImpl as jest.Mock).mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/me\/connections\/f1$/);
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(String(init.body))).toEqual({ paused: true });
  });

  it('turns 428 into approval_required with what the caller needs', async () => {
    const out = await updateConnection('f1', { allowed: 'suggest' }, 'tok', reply(428, { error: 'approval_required', kind: 'widen', family: 'f1' }));
    expect(out).toEqual({ ok: false, reason: 'approval_required', kind: 'widen', family: 'f1' });
  });

  it('turns 409 into beyond_grant and 404 into not_found; anything else throws', async () => {
    expect(await updateConnection('f1', { allowed: 'suggest' }, 'tok', reply(409, { error: 'beyond_grant' }))).toEqual({ ok: false, reason: 'beyond_grant' });
    expect(await updateConnection('f1', { paused: true }, 'tok', reply(404, { error: 'not_found' }))).toEqual({ ok: false, reason: 'not_found' });
    await expect(updateConnection('f1', { paused: true }, 'tok', reply(500, {}))).rejects.toBeInstanceOf(ConnectUnavailableError);
  });
});

describe('the palm', () => {
  it('startPalmBinding hands back the Very app link and the page for another phone, or says the key was already known', async () => {
    const challenge = { deviceId: 'skeypr-abc', publicKey: 'A'.repeat(60), message: 'kya-register:v1:skeypr-abc:kid:1', signature: 'B'.repeat(88), timestamp: 1 };
    expect(await startPalmBinding(challenge, 'tok', reply(200, { ok: true, status: 'pending', registrationUrl: 'very://kya/approve/x', qrUrl: 'https://very.org/kya/a/x' }))).toEqual({ registrationUrl: 'very://kya/approve/x', qrUrl: 'https://very.org/kya/a/x', alreadyRegistered: false });
    expect(await startPalmBinding(challenge, 'tok', reply(409, { error: 'already_verified' }))).toEqual({ registrationUrl: null, qrUrl: null, alreadyRegistered: true });
  });

  it('startStepUp needs an id and a hash; no_device is its own error; pollStepUp reads only the statuses it knows', async () => {
    const started = await startStepUp(
      'widen',
      { family: 'f1' },
      'tok',
      reply(200, { ok: true, id: 's_1', kind: 'widen', family: 'f1', subject: null, actionHash: 'h', palmRequired: true, palm: { message: 'kya-approve:v2:d:k:1:b', timestamp: 1, audience: 'mcp.skeypr.com' }, verificationUrl: null, description: 'Allow Claude to suggest', status: 'pending' }),
    );
    expect(started).toMatchObject({ id: 's_1', actionHash: 'h', palmRequired: true, palm: { message: 'kya-approve:v2:d:k:1:b', timestamp: 1, audience: 'mcp.skeypr.com' }, verificationUrl: null, description: 'Allow Claude to suggest', status: 'pending' });
    await expect(startStepUp('widen', { family: 'f1' }, 'tok', reply(409, { error: 'no_device', detail: 'Open Skeypr first.' }))).rejects.toBeInstanceOf(NoDeviceError);
    await expect(startStepUp('widen', { family: 'f1' }, 'tok', reply(503, { error: 'ag9_unavailable' }))).rejects.toThrow(/ag9_unavailable/);
    expect((await pollStepUp('s_1', 'tok', reply(200, { stepUp: { id: 's_1', status: 'approved' } }))).status).toBe('approved');
    expect((await pollStepUp('s_1', 'tok', reply(200, { stepUp: { id: 's_1', status: 'whatever' } }))).status).toBe('pending');
  });

  it('fetchConnectState carries the person’s identity, with the policy defaulting to ask', async () => {
    const state = await fetchConnectState(
      'tok',
      reply(200, {
        proposals: [],
        connections: [{ family: 'f1', clientId: 'c', clientName: 'x', scope: ['calendar:read', 'calendar:propose'], createdAt: 1, lastUsedAt: 1, vendor: { host: 'claude.ai', name: 'Claude', known: true, local: false }, allowed: 'read' }],
        activity: [],
        snapshot: null,
        identity: { deviceId: 'skeypr-abc', status: 'verified', createdAt: 5, verifiedAt: 9, palmFor: { widen: true, connect: false } },
      }),
    );
    expect(state.identity).toEqual({ deviceId: 'skeypr-abc', status: 'verified', createdAt: 5, verifiedAt: 9, palmFor: { widen: true, connect: false, delete: true }, removalAt: null });
    expect(state.connections[0]!.vendor?.name).toBe('Claude');
    expect(effectiveAllowed(state.connections[0]!)).toBe('read');
  });

  it('effectiveAllowed is the grant narrowed by the person, never wider', () => {
    expect(effectiveAllowed({ scope: ['calendar:read', 'calendar:propose'] })).toBe('suggest');
    expect(effectiveAllowed({ scope: ['calendar:read', 'calendar:propose'], allowed: 'read' })).toBe('read');
    expect(effectiveAllowed({ scope: ['calendar:read'], allowed: 'suggest' })).toBe('read');
  });
});
