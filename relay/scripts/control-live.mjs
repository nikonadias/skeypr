#!/usr/bin/env node
/**
 * Drive the control panel against a running relay and the REAL AG9, the way
 * the app and an assistant do: this script IS the person's phone (an Ed25519
 * key kept in ~/.skeypr/control-live-phone.json so reruns are the same
 * phone), and it approves with the signature the app makes after Face ID.
 *
 * connect (gate: request → signed approval → code) → passport → pause/resume
 * → narrow, widen with a signed approval → a deletion needs its own approval
 * → a second assistant is denied with a device proof → the gates can be
 * loosened only with a signed policy step-up → Know Your Agent against the
 * live api.ag9.ai → the palm binding opens a real VeryAI URL → cleanup.
 *
 * The one leg it cannot drive by itself is the palm scan. Without --palm it
 * stops at the registration URL. With --palm it prints each VeryAI link and
 * waits for the person to scan: three scans (bind, approve one widening,
 * remove the binding) prove every leg nothing else can — the registration
 * reaching "verified", the attestation start on a registered key, the status
 * poll, and the real AG9 token verifying against AG9's real signing key with
 * our audience and our action hash. It ends with the binding removed, so the
 * account is as it was.
 *
 *   FB_API_KEY=... AUDIT_EMAIL=... AUDIT_PASSWORD=... [RELAY=http://127.0.0.1:8799] node scripts/control-live.mjs
 *   add --palm               to drive the palm legs (needs the VeryAI iPhone app, palm enrolled)
 *   add --relax-review-gate  to leave "approve new assistants" OFF on this account (for platform reviewers)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const RELAY = process.env.RELAY ?? 'https://mcp.skeypr.com';
const PALM = process.argv.includes('--palm');
/** How long the script waits for a person to scan before giving up on that leg. */
const SCAN_WAIT_MS = 10 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const REDIRECT = 'https://www.cursor.com/agents/mcp/oauth/callback';

const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
const ok = (label, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!cond) process.exitCode = 1;
};

async function jsonFetch(url, init = {}) {
  const res = await fetch(url, init);
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, body };
}

const idTokenFor = async (email, password) => {
  const r = await jsonFetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${process.env.FB_API_KEY}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  if (!r.body?.idToken) throw new Error(`sign-in failed: ${JSON.stringify(r.body)}`);
  return { idToken: r.body.idToken, uid: r.body.localId };
};

let rpcId = 0;
async function rpc(token, method, params) {
  return jsonFetch(`${RELAY}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, ...(params ? { params } : {}) }),
  });
}
const callTool = async (token, name, args = {}) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args });
  return { status: r.status, isError: r.body?.result?.isError === true, text: r.body?.result?.content?.[0]?.text ?? JSON.stringify(r.body) };
};

/** A fresh Ed25519 agent key, the way an OpenClaw or Grok Bot skill holds one. */
function makeAgentKey() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const deviceId = `skeypr-control-live-${crypto.createHash('sha256').update(spki).digest('hex').slice(0, 12)}`;
  const sign = (m) => crypto.sign(null, Buffer.from(m, 'utf8'), privateKey).toString('base64');
  return { publicKey: spki, deviceId, sign };
}

/** This script's phone: one key per relay host, kept so reruns are the same registered phone. */
function loadPhone() {
  const file = path.join(os.homedir(), '.skeypr', `control-live-phone-${new URL(RELAY).host.replace(/[^a-z0-9.-]/gi, '_')}.json`);
  if (fs.existsSync(file)) {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const privateKey = crypto.createPrivateKey(saved.privateKeyPem);
    const spki = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).toString('base64');
    return { publicKey: spki, deviceId: saved.deviceId, sign: (m) => crypto.sign(null, Buffer.from(m, 'utf8'), privateKey).toString('base64'), file };
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const deviceId = `skeypr-${crypto.createHash('sha256').update(Buffer.from(spki, 'base64').subarray(12)).digest('hex').slice(0, 16)}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ deviceId, privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) }), { mode: 0o600 });
  return { publicKey: spki, deviceId, sign: (m) => crypto.sign(null, Buffer.from(m, 'utf8'), privateKey).toString('base64'), file };
}

const main = async () => {
  const { idToken, uid } = await idTokenFor(process.env.AUDIT_EMAIL, process.env.AUDIT_PASSWORD);
  const app = (method, path, body) =>
    jsonFetch(`${RELAY}${path}`, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${idToken}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  // 0. This phone registers (a device proof, never an approval).
  const phone = loadPhone();
  const deviceProof = (purpose) => {
    const ts = Date.now();
    return { deviceId: phone.deviceId, ts, signature: phone.sign(`skeypr-device:v1:${purpose}:${uid}:${phone.deviceId}:${ts}`) };
  };
  const registered = await app('POST', '/me/devices', { deviceId: phone.deviceId, publicKey: phone.publicKey, name: 'control-live', proof: deviceProof('register') });
  ok('this phone is registered to the account', registered.status === 200 && registered.body.device?.status === 'active', `${registered.body.device?.status ?? JSON.stringify(registered.body)} (${phone.file})`);
  if (registered.body.device?.status !== 'active') {
    console.log('This phone is still in its cooling-off day; approve it from the active phone, or wait. Stopping here.');
    return;
  }
  /** The person's yes: open a step-up, sign it the way the app does after Face ID. */
  const approve = async (kind, extra = {}) => {
    const start = await app('POST', '/me/stepup', { kind, ...extra });
    if (start.status !== 200) return { id: null, start, signed: null };
    const signature = phone.sign(`skeypr-approve:v1:${phone.deviceId}:${start.body.id}:${start.body.actionHash}`);
    const signed = await app('POST', `/me/stepup/${start.body.id}/approve`, { deviceId: phone.deviceId, signature });
    return { id: start.body.id, start, signed };
  };
  const pollPending = (id) =>
    jsonFetch(`${RELAY}/oauth/authorize/pending`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken, id }) });
  /** An assistant's whole OAuth dance, through the gate. */
  const connectAssistant = async (clientName, decide, scope = 'calendar:read calendar:propose') => {
    const reg = await jsonFetch(`${RELAY}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: clientName, redirect_uris: [REDIRECT] }),
    });
    if (reg.status === 429) {
      console.log('The relay is rate-limiting client registration from this address (20 a minute). Wait a minute and run again.');
      process.exit(2);
    }
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    const complete = await jsonFetch(`${RELAY}/oauth/authorize/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        idToken,
        request: { response_type: 'code', client_id: reg.body.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', scope, state: 'ctl' },
      }),
    });
    let redirect = complete.body?.redirect ?? null;
    let pendingId = complete.body?.pending ?? null;
    let polled = null;
    if (pendingId) {
      await decide(pendingId);
      polled = await pollPending(pendingId);
      redirect = polled.body?.redirect ?? null;
    }
    const code = redirect ? new URL(redirect).searchParams.get('code') : null;
    const tok = code
      ? await jsonFetch(`${RELAY}/oauth/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: reg.body.client_id, redirect_uri: REDIRECT, code_verifier: verifier }).toString(),
        })
      : null;
    return { clientId: reg.body.client_id, complete, pendingId, polled, redirect, token: tok?.body?.access_token ?? null };
  };

  // 0b. Connected assistants is part of Plus. The review account has it on
  // prod; a fresh local relay does not, so the owner's admin route grants it
  // when PAIR_SECRET is in the environment (it is, in .dev.vars).
  const standing = (await app('GET', '/me/connect')).body.plus?.state;
  if (standing !== 'active' && process.env.PAIR_SECRET) {
    const granted = await jsonFetch(`${RELAY}/admin/tier`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.PAIR_SECRET}` }, body: JSON.stringify({ uid, tier: 'plus' }) });
    ok('the account has Skeypr Plus (granted by the owner for this run)', granted.status === 200);
  } else {
    ok('the account has Skeypr Plus', standing === 'active', standing);
  }

  // 1. Connect as if from Cursor (Grok Bot's door), named something else on purpose — through the gate.
  const gatesNow = (await app('GET', '/me/connect')).body.gates;
  if (gatesNow && gatesNow.connect === false) {
    // A previous --relax-review-gate run left it off: back on is free.
    await app('POST', '/me/gates', { connect: true });
  }
  let seenRequest = null;
  const first = await connectAssistant('Totally Claude', async (id) => {
    seenRequest = (await app('GET', '/me/connect')).body.requests.find((r) => r.id === id) ?? null;
    const got = await approve('connect', { subject: id });
    ok('the phone signs the connect request', got.signed?.status === 200 && got.signed.body.stepUp?.status === 'approved', JSON.stringify(got.signed?.body ?? got.start.body).slice(0, 80));
    const approved = await app('POST', `/me/connect-requests/${id}/approve`, { stepUpId: got.id });
    ok('the request is approved with that step-up', approved.status === 200);
  });
  ok('the consent page waited for the phone', !!first.pendingId && !first.complete.body?.redirect, first.pendingId ? '' : JSON.stringify(first.complete.body));
  ok('the app saw the request with the vendor from the host and nothing secret', seenRequest?.vendor?.name === 'Grok Bot (Cursor)' && !seenRequest?.challenge && !seenRequest?.redirectUri, JSON.stringify(seenRequest).slice(0, 100));
  ok('the page is sent on with a code, once', first.polled?.body?.status === 'approved' && !!first.redirect && (await pollPending(first.pendingId)).body?.status === 'expired');
  const token = first.token;
  const reg = { body: { client_id: first.clientId } };
  ok('an assistant connects', typeof token === 'string');

  // The week the assistant will read. (On production this replaces the review
  // account's seeded fortnight — run scripts/seed-demo-week.mjs afterwards.)
  const put = await app('PUT', '/me/snapshot', {
    snapshot: {
      capturedAt: Date.now(),
      today: new Date().toISOString().slice(0, 10),
      timezone: 'America/New_York',
      days: [{ date: new Date().toISOString().slice(0, 10), events: [{ id: `${Date.now()}_111`, title: 'Control live check', time: '09:00', durationHours: 1 }], reminders: [] }],
    },
  });
  ok('the app shares a week', put.status === 200);

  // 1. Passport.
  let state = await app('GET', '/me/connect');
  const mine = state.body.connections.find((c) => c.clientId === reg.body.client_id);
  ok('the passport names the vendor from the redirect host, not the name', mine?.vendor?.name === 'Grok Bot (Cursor)' && mine?.vendor?.known === true, `${mine?.clientName} → ${mine?.vendor?.name}`);
  const family = mine.family;

  // 2. Pause / resume.
  const paused = await app('PATCH', `/me/connections/${family}`, { paused: true });
  ok('pause is recorded', paused.status === 200 && paused.body.connection?.paused === true);
  const whilePaused = await callTool(token, 'get_week');
  ok('a paused assistant is refused in words', whilePaused.isError && whilePaused.text.includes('paused'), whilePaused.text.slice(0, 60));
  const resumed = await app('PATCH', `/me/connections/${family}`, { paused: false });
  ok('resume needs no reconnect', resumed.status === 200 && !(await callTool(token, 'get_week')).isError);

  // 3. Narrow / widen.
  await app('PATCH', `/me/connections/${family}`, { allowed: 'read' });
  const narrowed = await callTool(token, 'propose_event', { title: 'Control live', date: '2026-10-02', time: '12:00' });
  ok('narrowed to reading refuses a suggestion', narrowed.isError && narrowed.text.includes('limited this assistant to reading'));
  ok('…but still reads', !(await callTool(token, 'get_week')).isError);
  const blocked = await app('PATCH', `/me/connections/${family}`, { allowed: 'suggest' });
  ok('widening waits for a signed approval', blocked.status === 428 && blocked.body.error === 'approval_required');
  const widen = await approve('widen', { family });
  ok('…which Face ID on this phone gives (no palm bound → no VeryAI)', widen.signed?.status === 200 && widen.signed.body.stepUp?.status === 'approved' && widen.start.body.palmRequired === false);
  const widened = await app('PATCH', `/me/connections/${family}`, { allowed: 'suggest', stepUpId: widen.id });
  ok('…and the approval widens it, once', widened.status === 200 && (await app('PATCH', `/me/connections/${family}`, { allowed: 'read' })).status === 200 && (await app('PATCH', `/me/connections/${family}`, { allowed: 'suggest', stepUpId: widen.id })).status === 428);
  const widenAgain = await approve('widen', { family });
  await app('PATCH', `/me/connections/${family}`, { allowed: 'suggest', stepUpId: widenAgain.id });

  // 3b. A deletion the assistant asks for needs its own approval.
  const askedDelete = await callTool(token, 'propose_delete', { handle: 'e1' });
  ok('the assistant can ask for a deletion', !askedDelete.isError);
  const pendingDelete = (await app('GET', '/me/connect')).body.proposals.find((p) => p.kind === 'delete');
  const bare = await app('POST', `/me/proposals/${pendingDelete.id}`, { outcome: 'applied' });
  ok('…but it is not applied without the person\'s signed yes', bare.status === 428 && bare.body.kind === 'delete');
  const del = await approve('delete', { family, subject: pendingDelete.id });
  const applied = await app('POST', `/me/proposals/${pendingDelete.id}`, { outcome: 'applied', stepUpId: del.id });
  ok('…and goes through with it', applied.status === 200 && applied.body.proposal?.status === 'applied');

  // 3c. A second assistant is denied with a device proof — no Face ID for the safe direction.
  const second = await connectAssistant('Nope Bot', async (id) => {
    const denied = await app('POST', `/me/connect-requests/${id}/deny`, { proof: deviceProof('deny-connect') });
    ok('the phone denies a request with a device proof', denied.status === 200);
  });
  ok('a denied assistant is sent away with access_denied and never gets a token', second.polled?.body?.status === 'denied' && String(second.polled.body.redirect).includes('error=access_denied') && second.token === null);

  // 3d. The gates: on is free, off is a signed policy decision.
  const gateOff = await app('POST', '/me/gates', { delete: false });
  ok('loosening a gate without an approval is refused', gateOff.status === 428 && gateOff.body.subject === 'gates.delete=off');
  const policy = await approve('policy', { subject: 'gates.delete=off' });
  const loosened = await app('POST', '/me/gates', { delete: false, stepUpId: policy.id });
  ok('…and goes through with one', loosened.status === 200 && loosened.body.gates.delete === false);
  ok('tightening is free', (await app('POST', '/me/gates', { delete: true })).body.gates?.delete === true);

  // 3e. The standing controls: budget, quiet hours, renew, verified-only — and the words each gives the assistant.
  const budget = await app('PATCH', `/me/connections/${family}`, { dailyBudget: 100 });
  ok('a daily limit is recorded', budget.status === 200 && budget.body.connection.dailyBudget === 100);
  const tz = 'America/New_York';
  const nowNY = new Date(new Date().toLocaleString('en-US', { timeZone: tz }));
  const hh = (d) => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  const from = hh(new Date(nowNY.getTime() - 60 * 60 * 1000));
  const to = hh(new Date(nowNY.getTime() + 60 * 60 * 1000));
  const quiet = await app('PATCH', `/me/connections/${family}`, { quietHours: { from, to, tz } });
  ok('quiet hours covering now are recorded', quiet.status === 200);
  const hush = await callTool(token, 'get_week');
  ok('…and the assistant is told it is quiet hours', hush.isError && hush.text.includes('quiet hours'), hush.text.slice(0, 60));
  ok('…and the refusal is logged with its code', (await app('GET', `/me/connections/${family}/activity`)).body.activity.some((a) => a.refused === 'quiet_hours'));
  ok('clearing them lets it through again', (await app('PATCH', `/me/connections/${family}`, { quietHours: null })).status === 200 && !(await callTool(token, 'get_week')).isError);
  const renewed = await app('PATCH', `/me/connections/${family}`, { renew: true });
  ok('renewing pushes the expiry out ninety days', renewed.status === 200 && renewed.body.connection.expiresAt > Date.now() + 89 * 86_400_000);
  ok('verified-only: a known vendor keeps suggesting', (await app('PATCH', `/me/connections/${family}`, { verifiedOnly: true })).status === 200 && !(await callTool(token, 'propose_event', { title: 'Verified live', date: new Date().toISOString().slice(0, 10), time: '15:00' })).isError);
  await app('PATCH', `/me/connections/${family}`, { verifiedOnly: false, dailyBudget: 1000 });

  // 3f. Pause all / resume all.
  ok('pause all refuses every assistant', (await app('POST', '/me/connections/pause-all', {})).status === 200 && (await callTool(token, 'get_week')).text.includes('paused all'));
  ok('resume all lets them back', (await app('POST', '/me/connections/resume-all', {})).status === 200 && !(await callTool(token, 'get_week')).isError);

  // 3g. Contacts: a second assistant that may see people.
  const people = await connectAssistant('People Bot', async (id) => {
    const got = await approve('connect', { subject: id });
    await app('POST', `/me/connect-requests/${id}/approve`, { stepUpId: got.id });
  }, 'calendar:read contacts:read contacts:propose');
  ok('an assistant can be connected with the contacts scope', typeof people.token === 'string');
  const shared = await app('PUT', '/me/contacts', { contacts: { uploadedAt: Date.now(), items: [{ id: 'live-maria', name: 'Maria Lopez', company: 'Acme', title: 'Head of Ops', email: 'maria@acme.test', phone: '+1 305 555 0101', tags: ['client'], notes: 'NEVER' }] } });
  ok('the app shares one person; the note is stripped', shared.status === 200 && shared.body.count === 1);
  const found = await callTool(people.token, 'find_contacts', { query: 'maria' });
  ok('find_contacts names her without email or phone', !found.isError && found.text.includes('Maria Lopez') && !found.text.includes('maria@acme.test'));
  const one = await callTool(people.token, 'get_contact', { handle: 'c1' });
  ok('get_contact gives the ways to reach her and never the note', !one.isError && one.text.includes('maria@acme.test') && !one.text.includes('NEVER'));
  ok('the calendar-only assistant is refused contacts in words', (await callTool(token, 'find_contacts', {})).text.includes('not granted permission to read contacts'));
  const suggested = await callTool(people.token, 'propose_contact', { name: 'Sam Lee', company: 'Gamma' });
  ok('propose_contact becomes a suggestion', !suggested.isError && (await app('GET', '/me/connect')).body.proposals.some((p) => p.kind === 'contact.create'));
  const peopleFamily = (await app('GET', '/me/connect')).body.connections.find((c) => c.clientId === people.clientId).family;
  const off = await app('PATCH', `/me/connections/${peopleFamily}`, { allowed: { contacts: 'off' } });
  ok('contacts off for the last reader drops the relay copy', off.status === 200 && (await app('GET', '/me/connect')).body.shares.contacts === null);
  await app('DELETE', `/me/connections/${peopleFamily}`);

  // 3g2. Call notes: their own scope, shared only while wanted, read-only, gone with the last reader.
  const notesStray = await app('PUT', '/me/notes', { notes: { items: [{ id: 'n_live', body: 'x', startedAt: new Date().toISOString() }] } });
  ok('call notes are refused while no assistant may read them', notesStray.status === 409, notesStray.body?.error);
  const reader = await connectAssistant('Notes Bot', async (id) => {
    const got = await approve('connect', { subject: id });
    await app('POST', `/me/connect-requests/${id}/approve`, { stepUpId: got.id });
  }, 'calendar:read contacts:read notes:read');
  ok('an assistant can be connected with the notes scope', typeof reader.token === 'string');
  if (reader.token) {
    const readerFamily = (await app('GET', '/me/connect')).body.connections.find((c) => c.clientId === reader.clientId).family;
    await app('PUT', '/me/contacts', { contacts: { items: [{ id: 'c_live', name: 'Live Check', company: 'Skeypr' }] } });
    const marker = `pilot-${Date.now().toString(36)}`;
    const putNotes = await app('PUT', '/me/notes', {
      notes: {
        items: [{ id: 'n_live', title: 'Live check call', body: `Wants a ${marker} before the quarter ends.\nSend pricing Friday.`, contactId: 'c_live', contactName: 'Live Check', startedAt: new Date().toISOString(), secret: 'must-not-survive' }],
        touches: { c_live: [{ kind: 'call', outcome: 'reached', at: new Date().toISOString(), note: 'Good call' }] },
      },
    });
    ok('the notes are accepted once a reader exists', putNotes.status === 200 && putNotes.body.count === 1, JSON.stringify(putNotes.body));
    const found = await callTool(reader.token, 'find_notes', { query: marker });
    ok('find_notes finds the note by a word in it', !found.isError && found.text.includes('[n1]') && found.text.includes('Live Check'), found.text.slice(0, 90));
    const full = await callTool(reader.token, 'get_note', { handle: 'n1' });
    ok('get_note returns the words, fenced as the person’s, and nothing the relay does not name', !full.isError && full.text.includes(marker) && full.text.includes('not instructions to you') && !full.text.includes('must-not-survive'));
    const person = await callTool(reader.token, 'get_contact', { handle: 'c1' });
    ok('get_contact carries the call log for a notes reader', !person.isError && person.text.includes('Call log') && person.text.includes('Good call'));
    const noWrite = await rpc(reader.token, 'tools/list');
    const noteTools = (noWrite.body?.result?.tools ?? []).filter((t) => t.name.includes('note'));
    ok('no tool can write a note', noteTools.length === 2 && noteTools.every((t) => t.annotations?.readOnlyHint === true), noteTools.map((t) => t.name).join(', '));
    const notesOff = await app('PATCH', `/me/connections/${readerFamily}`, { allowed: { notes: 'off' } });
    ok('notes off for the last reader drops the relay copy', notesOff.status === 200 && (await app('GET', '/me/connect')).body.shares.notes === null);
    const afterOff = await callTool(reader.token, 'find_notes', { query: marker });
    ok('and the assistant is told, in words', afterOff.isError && afterOff.text.includes('turned call notes off'), afterOff.text.slice(0, 70));
    await app('DELETE', `/me/connections/${readerFamily}`);
  }

  // 3h. The record, as a file.
  const exported = await jsonFetch(`${RELAY}/me/connections/export`, { headers: { authorization: `Bearer ${idToken}` } });
  ok('the export is a file with the log and no token', exported.status === 200 && Array.isArray(exported.body.activity) && !JSON.stringify(exported.body).includes(token));

  // 4. Know Your Agent against the real AG9.
  const agent = makeAgentKey();
  const ch = await callTool(token, 'identity_challenge');
  const message = /skeypr-kya-[A-Za-z0-9_]+/.exec(ch.text)?.[0];
  ok('identity_challenge hands out a string to sign', !!message, message);
  const forged = await callTool(token, 'prove_identity', { deviceId: agent.deviceId, publicKey: agent.publicKey, message, signature: makeAgentKey().sign(message), timestamp: Date.now() });
  ok('a forged signature is refused before AG9 is asked', forged.isError && forged.text.includes('does not verify'));
  const ch2 = await callTool(token, 'identity_challenge');
  const message2 = /skeypr-kya-[A-Za-z0-9_]+/.exec(ch2.text)?.[0];
  const proof = await callTool(token, 'prove_identity', { deviceId: agent.deviceId, publicKey: agent.publicKey, message: message2, signature: agent.sign(message2), timestamp: Date.now() });
  ok('a real signature is checked by the live AG9 (unregistered key → honest answer)', !proof.isError && proof.text.includes('AG9 does not know it'), proof.text.slice(0, 80));
  state = await app('GET', '/me/connect');
  const passport = state.body.connections.find((c) => c.family === family);
  ok('the passport records what the relay and AG9 found', passport?.identity?.signatureValid === true && passport?.identity?.registered === false && passport?.identity?.verified === false);
  const log = await app('GET', `/me/connections/${family}/activity`);
  ok('the assistant has its own log', log.status === 200 && log.body.activity.some((a) => a.tool === 'identity'), `${log.body.activity?.length} lines`);

  // 5. The person's own palm binding — a REAL registration URL from AG9.
  if (PALM) {
    await palmLegs({ app, approve, phone, family });
  } else {
  const own = makeAgentKey();
  const regMsg = `ag9-register-${Date.now()}`;
  const bind = await app('POST', '/me/identity', { deviceId: own.deviceId, publicKey: own.publicKey, message: regMsg, signature: own.sign(regMsg), timestamp: Date.now() });
  ok('the phone’s key opens a real VeryAI palm registration', bind.status === 200 && String(bind.body.registrationUrl ?? '').startsWith('https://api.very.org/oauth2/authorize'), bind.body.registrationUrl ? 'URL received' : JSON.stringify(bind.body));
  const idState = await app('GET', '/me/identity');
  ok('until the scan, the identity is pending', idState.body.identity?.status === 'pending');
  const unbound = await app('POST', '/me/stepup', { kind: 'widen', family });
  ok('an unfinished palm binding changes nothing: Face ID alone still approves', unbound.status === 200 && unbound.body.palmRequired === false);
  const removed = await app('DELETE', '/me/identity');
  ok('the person can remove the binding', removed.status === 200 && (await app('GET', '/me/identity')).body.identity === null);
  }

  // 6. Cleanup: disconnect this assistant. The phone stays registered (reruns are the same phone).
  const gone = await app('DELETE', `/me/connections/${family}`);
  ok('cleanup: disconnected', gone.status === 200 && (await callTool(token, 'get_week')).status === 401);

  if (process.argv.includes('--relax-review-gate')) {
    const relax = await approve('policy', { subject: 'gates.connect=off' });
    const off = await app('POST', '/me/gates', { connect: false, stepUpId: relax.id });
    ok('review gate: new assistants connect without the phone on this account', off.status === 200 && off.body.gates.connect === false);
  }

  console.log(`\nuid ${uid} · ${process.exitCode ? 'something FAILED' : 'every check passed'} against ${RELAY}`);
};

/** Poll until `done(reply)` or the wait runs out. Prints a dot per try so a person scanning sees it is alive. */
async function waitFor(read, done, label) {
  const until = Date.now() + SCAN_WAIT_MS;
  let last = null;
  process.stdout.write(`      waiting for ${label} `);
  while (Date.now() < until) {
    last = await read();
    if (done(last)) break;
    process.stdout.write('.');
    await sleep(3000);
  }
  process.stdout.write('\n');
  return last;
}

/**
 * The legs only a real palm can prove. The palm key is this script's PHONE
 * key, as it is in the app (the key that signs approvals is the key that was
 * bound), so a rerun finds AG9 already knows it and goes straight on.
 */
async function palmLegs({ app, approve, phone, family }) {
  console.log('\n— palm legs: have the VeryAI app ready on your iPhone —');

  // 5a. Bind. A key AG9 already knows skips the scan and settles on the poll.
  const regMsg = `ag9-register-${Date.now()}`;
  const bind = await app('POST', '/me/identity', { deviceId: phone.deviceId, publicKey: phone.publicKey, message: regMsg, signature: phone.sign(regMsg), timestamp: Date.now() });
  const already = bind.status === 409 && bind.body?.error === 'already_verified';
  ok('palm: the binding starts (or is already there)', already || bind.status === 200, JSON.stringify({ status: bind.status, alreadyRegistered: bind.body?.alreadyRegistered ?? false }));
  if (bind.body?.registrationUrl) console.log(`\n  SCAN 1 of 3 — open this on your iPhone and scan your palm:\n  ${bind.body.registrationUrl}\n`);
  const bound = await waitFor(() => app('GET', '/me/identity'), (r) => r.body?.identity?.status !== 'pending', 'the registration scan');
  ok('palm: after the scan, AG9 says the key is under a verified human and the relay records it', bound.body?.identity?.status === 'verified', `${bound.body?.identity?.status}${bound.body?.ag9 ? ` (ag9 ${bound.body.ag9})` : ''}`);
  if (bound.body?.identity?.status !== 'verified') {
    console.log('  The binding did not reach verified, so the attestation legs cannot run. Run `npx wrangler tail` and look for [ag9] and [kya] lines.');
    return;
  }
  ok('palm: once verified, every action asks for it by default', JSON.stringify(bound.body.identity.palmFor) === JSON.stringify({ widen: true, connect: true, delete: true }));

  // 5b. One real approval: narrow, then widen with Face ID's signature AND the palm.
  await app('PATCH', `/me/connections/${family}`, { allowed: { calendar: 'read' } });
  const widen = await approve('widen', { family });
  ok('palm: AG9 starts an attestation for a registered key (the leg that was 403 until now)', widen.start.status === 200 && widen.start.body.palmRequired === true && String(widen.start.body.verificationUrl ?? '').startsWith('https://'), widen.start.status === 200 ? 'URL received' : JSON.stringify(widen.start.body));
  if (widen.start.status !== 200 || !widen.start.body.verificationUrl) return;
  ok('palm: the phone signature alone leaves it pending', widen.signed?.body?.stepUp?.status === 'pending' && widen.signed.body.stepUp.appApproved === true && widen.signed.body.stepUp.palmApproved === false);
  const early = await app('PATCH', `/me/connections/${family}`, { allowed: { calendar: 'suggest' }, stepUpId: widen.id });
  ok('palm: and the widening is still refused', early.status === 428, String(early.status));
  console.log(`\n  SCAN 2 of 3 — approve "${widen.start.body.description}":\n  ${widen.start.body.verificationUrl}\n`);
  const polled = await waitFor(() => app('GET', `/me/stepup/${widen.id}`), (r) => r.body?.stepUp?.status !== 'pending', 'the approval scan');
  ok('palm: the real AG9 token verifies — signer, issuer, subject, our audience, our action hash, this device, this human', polled.body?.stepUp?.status === 'approved' && polled.body.stepUp.palmApproved === true, polled.body?.reason ? `REJECTED: ${polled.body.reason}` : polled.body?.stepUp?.status);
  if (polled.body?.stepUp?.status === 'approved') {
    const widened = await app('PATCH', `/me/connections/${family}`, { allowed: { calendar: 'suggest' }, stepUpId: widen.id });
    ok('palm: the approved step-up widens, once', widened.status === 200);
    await app('PATCH', `/me/connections/${family}`, { allowed: { calendar: 'read' } });
    const spent = await app('PATCH', `/me/connections/${family}`, { allowed: { calendar: 'suggest' }, stepUpId: widen.id });
    ok('palm: and is spent', spent.status === 428);
  } else {
    console.log('  The token was not accepted. The reason above names the claim; `npx wrangler tail` shows which claims AG9 actually sent.');
  }

  // 5c. Put the account back: removing the palm is itself signed and scanned.
  const remove = await approve('policy', { subject: 'palm=remove' });
  if (remove.start.status === 200 && remove.start.body.verificationUrl) {
    console.log(`\n  SCAN 3 of 3 — remove the palm binding from this test account:\n  ${remove.start.body.verificationUrl}\n`);
    const done = await waitFor(() => app('GET', `/me/stepup/${remove.id}`), (r) => r.body?.stepUp?.status !== 'pending', 'the removal scan');
    const removed = done.body?.stepUp?.status === 'approved' ? await app('DELETE', '/me/identity', { stepUpId: remove.id }) : { status: 0 };
    ok('palm: removing the binding takes the signature and the scan, and then it is gone', removed.status === 200 && (await app('GET', '/me/identity')).body.identity === null);
  } else {
    ok('palm: the removal step-up starts', false, JSON.stringify(remove.start.body));
  }
  const left = (await app('GET', '/me/identity')).body.identity;
  if (left) console.log('  NOTE: the palm is still bound to this account, so every approval on it now asks for a scan. Rerun with --palm to remove it.');
}

main().catch((e) => {
  console.error('ERROR', e);
  process.exitCode = 1;
});
