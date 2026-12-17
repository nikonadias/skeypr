import { describe, expect, it } from 'vitest';

import worker from '../src/index';
import { MAX_CONTACTS_ITEMS } from '../src/connect/types';
import { effectiveLevel, narrow, normalizeAllowed } from '../src/connect/policy';
import { app, approve, callTool, connectAssistant, installFakeAg9, ISSUER, makeEnv, phoneFor, SNAPSHOT } from './controlHelpers';

/**
 * Contacts: the second thing an assistant may reach, and the first that is
 * about other people. What is pinned: the person opts in per connection on
 * the consent page; the relay keeps exactly six fields and strips the rest;
 * a search never shows how to reach someone; nothing is uploaded while no
 * assistant may see it and the copy goes when the last one loses the right;
 * an assistant can suggest adding or editing a person but there is no way
 * to suggest deleting one.
 */

const CONTACTS = {
  uploadedAt: Date.now(),
  items: [
    { id: 'c_maria', name: 'Maria Lopez', company: 'Acme', title: 'Head of Ops', email: 'maria@acme.test', phone: '+1 305 555 0101', tags: ['client'], lastTouched: '2026-09-12', list: 'Clients' },
    { id: 'c_jon', name: 'Jon Park', company: 'Beta Co', email: 'jon@beta.test', tags: ['lead', 'miami'] },
    { id: 'c_notes', name: 'Ana Ruiz', notes: 'SECRET NOTE', touches: [{ note: 'called' }], address: '1 Main St', birthday: '1990-01-01' },
  ],
};

const WITH_CONTACTS = 'calendar:read calendar:propose contacts:read contacts:propose';

describe('the consent page and the scope', () => {
  it('lists the contacts lines unchecked by default, and the calendar lines checked', async () => {
    const env = makeEnv();
    const reg = (await (
      await worker.fetch(new Request(`${ISSUER}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }) }), env)
    ).json()) as { client_id: string };
    const page = await worker.fetch(
      new Request(`${ISSUER}/oauth/authorize?response_type=code&client_id=${reg.client_id}&redirect_uri=${encodeURIComponent('https://claude.ai/api/mcp/auth_callback')}&code_challenge=${'a'.repeat(43)}&code_challenge_method=S256&scope=${encodeURIComponent(WITH_CONTACTS)}`),
      env,
    );
    const html = await page.text();
    expect(html).toContain('value="calendar:read" checked');
    expect(html).toContain('value="calendar:propose" checked');
    expect(html).toContain('value="contacts:read" ');
    expect(html).not.toContain('value="contacts:read" checked');
    expect(html).toContain('Not your call notes or call logs');
    expect(html).toContain('never files.');
    expect(html).toContain('Assistants can’t delete contacts.');
    expect(html).toContain('wants to see your Skeypr week and your contacts and suggest changes.');
  });

  it('a client that asks for nothing gets the calendar, never contacts or notes; metadata lists all five', async () => {
    installFakeAg9();
    const env = makeEnv();
    const { scope } = await connectAssistant(env, 's1', 'Claude', '');
    expect(scope).toBe('calendar:read calendar:propose');
    const meta = (await (await worker.fetch(new Request(`${ISSUER}/.well-known/oauth-authorization-server`), env)).json()) as { scopes_supported: string[] };
    expect(meta.scopes_supported).toEqual(['calendar:read', 'calendar:propose', 'contacts:read', 'contacts:propose', 'notes:read']);
  });

  it('a connection without the contacts scope is refused the contacts tools in words', async () => {
    installFakeAg9();
    const env = makeEnv();
    const { token } = await connectAssistant(env, 's2');
    const refused = await callTool(env, token, 'find_contacts', { query: 'maria' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('not granted permission to read contacts');
    expect((await callTool(env, token, 'propose_contact', { name: 'X' })).text).toContain('suggest changes to contacts');
  });
});

describe('sharing the people', () => {
  it('is refused while no assistant may see them, then stores six fields and nothing else', async () => {
    installFakeAg9();
    const env = makeEnv();
    await connectAssistant(env, 'p1');
    const stray = await app(env, 'p1', 'PUT', '/me/contacts', { contacts: CONTACTS });
    expect(stray.status).toBe(409);
    expect(stray.body.error).toBe('contacts_not_wanted');

    const { token } = await connectAssistant(env, 'p1', 'Claude', WITH_CONTACTS);
    expect((await app(env, 'p1', 'GET', '/me/connect')).body.contactsWanted).toBe(true);
    const put = await app(env, 'p1', 'PUT', '/me/contacts', { contacts: CONTACTS });
    expect(put.status).toBe(200);
    expect(put.body.count).toBe(3);
    expect((await app(env, 'p1', 'GET', '/me/connect')).body.shares.contacts).toMatchObject({ count: 3 });

    const ana = await callTool(env, token, 'get_contact', { handle: 'c3' });
    expect(ana.text).toContain('Ana Ruiz');
    expect(ana.text).not.toContain('SECRET');
    expect(ana.text).not.toContain('Main St');
    expect(ana.text).not.toContain('1990');
    expect(ana.text).not.toContain('called');
  });

  it('caps the upload at 300 people and refuses a body over 48 KB', async () => {
    installFakeAg9();
    const env = makeEnv();
    await connectAssistant(env, 'p2', 'Claude', WITH_CONTACTS);
    const tooMany = { items: Array.from({ length: MAX_CONTACTS_ITEMS + 1 }, (_, i) => ({ id: `c${i}`, name: `Person ${i}` })) };
    expect((await app(env, 'p2', 'PUT', '/me/contacts', { contacts: tooMany })).status).toBe(400);
    const tooBig = { items: Array.from({ length: 200 }, (_, i) => ({ id: `c${i}`, name: 'x'.repeat(80), company: 'y'.repeat(80), title: 'z'.repeat(80), email: 'e'.repeat(120) })) };
    expect((await app(env, 'p2', 'PUT', '/me/contacts', { contacts: tooBig })).status).toBe(413);
    expect((await app(env, 'p2', 'PUT', '/me/contacts', { contacts: { items: 'nope' } })).status).toBe(400);
  });

  it('a person with no name, a duplicate id, or junk fields is dropped rather than guessed', async () => {
    installFakeAg9();
    const env = makeEnv();
    const { token } = await connectAssistant(env, 'p3', 'Claude', WITH_CONTACTS);
    const put = await app(env, 'p3', 'PUT', '/me/contacts', {
      contacts: { items: [{ id: 'a', name: 'Real' }, { id: 'b' }, { id: 'a', name: 'Dup' }, { id: 'c', name: 'Tagged', tags: ['one', 2, 'three'], lastTouched: 'yesterday' }] },
    });
    expect(put.body.count).toBe(2);
    const list = await callTool(env, token, 'find_contacts', {});
    expect(list.text).toContain('[c1] Real');
    expect(list.text).toContain('[c2] Tagged');
    expect(list.text).toContain('tags: one, three');
    expect(list.text).not.toContain('last touched');
  });
});

describe('the contacts tools', () => {
  async function shared(uid: string) {
    const env = makeEnv();
    const phone = await phoneFor(env, uid);
    const { token } = await connectAssistant(env, uid, 'Claude', WITH_CONTACTS);
    await app(env, uid, 'PUT', '/me/snapshot', { snapshot: SNAPSHOT });
    await app(env, uid, 'PUT', '/me/contacts', { contacts: CONTACTS });
    const family = (await app(env, uid, 'GET', '/me/connect')).body.connections[0].family as string;
    return { env, token, phone, family };
  }

  it('find_contacts matches name, company, title and tags, and never shows email or phone', async () => {
    installFakeAg9();
    const { env, token } = await shared('t1');
    const byName = await callTool(env, token, 'find_contacts', { query: 'maria' });
    expect(byName.text).toContain('[c1] Maria Lopez, Head of Ops at Acme');
    expect(byName.text).not.toContain('maria@acme.test');
    expect(byName.text).not.toContain('555');
    expect((await callTool(env, token, 'find_contacts', { company: 'beta' })).text).toContain('Jon Park');
    expect((await callTool(env, token, 'find_contacts', { tag: 'client' })).text).toContain('1 match');
    expect((await callTool(env, token, 'find_contacts', { query: 'nobody' })).text).toContain('No contact matches');
    expect((await callTool(env, token, 'find_contacts', { query: 'ops' })).text).toContain('Head of Ops');
  });

  it('get_contact gives the ways to reach one person, by handle, and logs it per person', async () => {
    installFakeAg9();
    const { env, token } = await shared('t2');
    const maria = await callTool(env, token, 'get_contact', { handle: 'c1' });
    expect(maria.text).toContain('email maria@acme.test');
    expect(maria.text).toContain('phone +1 305 555 0101');
    expect(maria.text).toContain('last touched 2026-09-12');
    expect(maria.text).toContain('list: Clients');
    const ghost = await callTool(env, token, 'get_contact', { handle: 'c9' });
    expect(ghost.isError).toBe(true);
    expect(ghost.text).toContain('No contact has the handle "c9"');
    const log = (await app(env, 't2', 'GET', '/me/connect')).body.activity.find((a: any) => a.tool === 'get_contact' && a.ok);
    expect(log.detail).toBe('read Maria Lopez');
  });

  it('propose_contact becomes a contact.create suggestion with the scan-card fields; the app confirms it', async () => {
    installFakeAg9();
    const { env, token } = await shared('t3');
    const asked = await callTool(env, token, 'propose_contact', { name: ' Sam  Lee ', company: 'Gamma', title: 'CTO', emails: ['sam@gamma.test'], phones: [], tags: ['lead'], notes: 'should be ignored' });
    expect(asked.isError).toBe(false);
    expect(asked.text).toContain('confirms it in Skeypr');
    const proposal = (await app(env, 't3', 'GET', '/me/connect')).body.proposals[0];
    expect(proposal).toMatchObject({ kind: 'contact.create', contact: { name: 'Sam Lee', company: 'Gamma', title: 'CTO', emails: ['sam@gamma.test'], tags: ['lead'] } });
    expect(proposal.contact.phones).toBeUndefined();
    expect(proposal.contact.notes).toBeUndefined();
    expect((await callTool(env, token, 'propose_contact', { company: 'No name' })).isError).toBe(true);
    expect((await app(env, 't3', 'POST', `/me/proposals/${proposal.id}`, { outcome: 'applied', objectId: 'local-c1' })).status).toBe(200);
    expect((await callTool(env, token, 'list_proposals')).text).toContain('add Sam Lee — confirmed');
  });

  it('propose_contact_update names the person by handle and refuses an empty edit', async () => {
    installFakeAg9();
    const { env, token } = await shared('t4');
    expect((await callTool(env, token, 'propose_contact_update', { handle: 'c1' })).text).toContain('at least one change');
    expect((await callTool(env, token, 'propose_contact_update', { handle: 'c9', title: 'x' })).isError).toBe(true);
    const asked = await callTool(env, token, 'propose_contact_update', { handle: 'c2', title: 'VP Sales', addTags: ['warm'], removeTags: ['lead'] });
    expect(asked.text).toContain('Edit Jon Park: title → VP Sales; add tags warm; remove tags lead');
    const proposal = (await app(env, 't4', 'GET', '/me/connect')).body.proposals[0];
    expect(proposal).toMatchObject({ kind: 'contact.update', target: { store: 'contacts', id: 'c_jon', title: 'Jon Park' }, changes: { title: 'VP Sales', addTags: ['warm'], removeTags: ['lead'] } });
  });

  it('there is no tool that can suggest deleting a person', async () => {
    installFakeAg9();
    const { env, token } = await shared('t5');
    const list = await callTool(env, token, 'propose_delete_contact', { handle: 'c1' });
    expect(list.isError).toBe(true);
    const names = (await worker.fetch(new Request(`${ISSUER}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }), env).then((r) => r.json())) as { result: { tools: { name: string }[] } };
    expect(names.result.tools.map((t) => t.name).filter((n) => n.includes('contact'))).toEqual(['find_contacts', 'get_contact', 'propose_contact', 'propose_contact_update']);
  });
});

describe('narrowing per resource, and letting go', () => {
  it('contacts can be turned off or limited to reading without touching the calendar; widening is signed', async () => {
    installFakeAg9();
    const env = makeEnv();
    const phone = await phoneFor(env, 'n1');
    const { token } = await connectAssistant(env, 'n1', 'Claude', WITH_CONTACTS);
    await app(env, 'n1', 'PUT', '/me/snapshot', { snapshot: SNAPSHOT });
    await app(env, 'n1', 'PUT', '/me/contacts', { contacts: CONTACTS });
    const family = (await app(env, 'n1', 'GET', '/me/connect')).body.connections[0].family as string;

    const limited = await app(env, 'n1', 'PATCH', `/me/connections/${family}`, { allowed: { contacts: 'read' } });
    expect(limited.body.connection.levels).toEqual({ calendar: { ceiling: 'suggest', level: 'suggest' }, contacts: { ceiling: 'suggest', level: 'read' }, notes: { ceiling: 'off', level: 'off' } });
    expect((await callTool(env, token, 'find_contacts', {})).isError).toBe(false);
    const refused = await callTool(env, token, 'propose_contact', { name: 'New' });
    expect(refused.text).toContain('limited this assistant to reading contacts');
    expect((await callTool(env, token, 'propose_event', { title: 'Lunch', date: '2026-09-24', time: '12:00' })).isError).toBe(false);

    const off = await app(env, 'n1', 'PATCH', `/me/connections/${family}`, { allowed: { contacts: 'off' } });
    expect(off.body.connection.levels.contacts.level).toBe('off');
    expect((await callTool(env, token, 'find_contacts', {})).text).toContain('turned contacts off');
    // The last reader is gone: the copy went with it.
    expect((await app(env, 'n1', 'GET', '/me/connect')).body.shares.contacts).toBeNull();
    expect((await app(env, 'n1', 'PUT', '/me/contacts', { contacts: CONTACTS })).status).toBe(409);

    expect((await app(env, 'n1', 'PATCH', `/me/connections/${family}`, { allowed: { contacts: 'suggest' } })).status).toBe(428);
    const { id } = await approve(env, 'n1', phone, 'widen', { family });
    const back = await app(env, 'n1', 'PATCH', `/me/connections/${family}`, { allowed: { contacts: 'suggest' }, stepUpId: id });
    expect(back.status).toBe(200);
    expect(back.body.connection.allowed).toBeUndefined();
    expect((await app(env, 'n1', 'PUT', '/me/contacts', { contacts: CONTACTS })).status).toBe(200);
  });

  it('cannot be widened past what was granted, per resource', async () => {
    installFakeAg9();
    const env = makeEnv();
    await connectAssistant(env, 'n2', 'Claude', 'calendar:read calendar:propose contacts:read');
    const family = (await app(env, 'n2', 'GET', '/me/connect')).body.connections[0].family as string;
    const beyond = await app(env, 'n2', 'PATCH', `/me/connections/${family}`, { allowed: { contacts: 'suggest' } });
    expect(beyond.status).toBe(409);
    expect(beyond.body).toMatchObject({ error: 'beyond_grant', resource: 'contacts' });
  });

  it('the copy stays while one assistant may still see it, and goes when the last one disconnects', async () => {
    installFakeAg9();
    const env = makeEnv();
    await connectAssistant(env, 'n3', 'Claude', WITH_CONTACTS);
    await connectAssistant(env, 'n3', 'Cursor', 'calendar:read');
    await app(env, 'n3', 'PUT', '/me/contacts', { contacts: CONTACTS });
    const [claude, cursor] = (await app(env, 'n3', 'GET', '/me/connect')).body.connections.sort((a: any, b: any) => a.clientName.localeCompare(b.clientName));
    await app(env, 'n3', 'DELETE', `/me/connections/${cursor.family}`);
    expect((await app(env, 'n3', 'GET', '/me/connect')).body.shares.contacts).toMatchObject({ count: 3 });
    await app(env, 'n3', 'DELETE', `/me/connections/${claude.family}`);
    expect((await app(env, 'n3', 'GET', '/me/connect')).body.shares.contacts).toBeNull();
    expect((await app(env, 'n3', 'GET', '/me/connect')).body.activity.some((a: any) => a.detail?.includes('shared contacts dropped'))).toBe(true);
  });

  it('"stop sharing contacts" turns every assistant off for contacts and drops the copy', async () => {
    installFakeAg9();
    const env = makeEnv();
    const { token } = await connectAssistant(env, 'n4', 'Claude', WITH_CONTACTS);
    await app(env, 'n4', 'PUT', '/me/contacts', { contacts: CONTACTS });
    expect((await app(env, 'n4', 'DELETE', '/me/contacts')).status).toBe(200);
    const state = await app(env, 'n4', 'GET', '/me/connect');
    expect(state.body.shares.contacts).toBeNull();
    expect(state.body.connections[0].levels.contacts.level).toBe('off');
    expect((await callTool(env, token, 'find_contacts', {})).text).toContain('turned contacts off');
  });

  it('the old single-string narrowing still reads as the calendar', () => {
    expect(normalizeAllowed('read')).toEqual({ calendar: 'read' });
    expect(normalizeAllowed('suggest')).toEqual({});
    const legacy = { scope: ['calendar:read', 'calendar:propose'], allowed: 'read' as const };
    expect(effectiveLevel(legacy, 'calendar')).toBe('read');
    expect(effectiveLevel(legacy, 'contacts')).toBe('off');
    expect(narrow(legacy, { calendar: 'suggest' })).toMatchObject({ ok: true, widened: ['calendar'], allowed: {} });
  });
});
