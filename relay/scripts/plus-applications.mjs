// Skeypr Plus applications, from the owner's Mac. Reads the owner secret from ~/.skeypr/pair-secret.
//   node scripts/plus-applications.mjs                 list (waiting first)
//   node scripts/plus-applications.mjs grant <uid>     grant Plus for a year; answers the application
//   node scripts/plus-applications.mjs decline <uid>   turn an application down (they stay free)
//   node scripts/plus-applications.mjs beta                 the beta tester applications from skeypr.com/beta, waiting first
//   node scripts/plus-applications.mjs beta-approve <email> mark one approved (then add them in TestFlight: ascbeta.rb)
//   node scripts/plus-applications.mjs beta-decline <email>
// RELAY_URL overrides the production relay (e.g. http://localhost:8787 for wrangler dev).
import { readFileSync } from 'node:fs';

const RELAY = process.env.RELAY_URL ?? 'https://skeypr-relay.skeypr.workers.dev';
const secret = readFileSync(`${process.env.HOME}/.skeypr/pair-secret`, 'utf8').trim();
const headers = { authorization: `Bearer ${secret}`, 'content-type': 'application/json' };
const [cmd = 'list', uid] = process.argv.slice(2);

async function call(method, path, body) {
  const res = await fetch(`${RELAY}${path}`, { method, headers, body: body && JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${JSON.stringify(json)}`);
  return json;
}

if (cmd === 'list') {
  const { applications } = await call('GET', '/admin/applications');
  if (!applications.length) console.log('No applications yet.');
  for (const a of applications) {
    const when = new Date(a.at).toLocaleString();
    console.log(`${a.status.padEnd(8)} ${when}  ${a.email ?? '(no email)'}  ${a.uid}`);
    if (a.note) console.log(`         "${a.note}"`);
  }
} else if (cmd === 'grant' || cmd === 'decline') {
  if (!uid) throw new Error(`usage: ${cmd} <uid>`);
  const out = await call('POST', '/admin/tier', cmd === 'grant' ? { uid, tier: 'plus' } : { uid, tier: 'free', decline: true });
  console.log(`${uid}: tier ${out.tier}${out.until ? ` until ${new Date(out.until).toLocaleDateString()}` : ''}, application ${out.application?.status ?? 'none'}`);
} else if (cmd === 'beta') {
  const { applications } = await call('GET', '/admin/beta-applications');
  if (!applications.length) console.log('No beta applications yet.');
  for (const a of applications) {
    console.log(`${a.status.padEnd(8)} ${new Date(a.at).toLocaleString()}  ${a.name}  ${a.email}  ${a.phone}`);
    if (a.does) console.log(`         does: ${a.does}`);
    if (a.plan) console.log(`         plans with: ${a.plan}`);
    if (a.week) console.log(`         week: ${a.week.replace(/\n/g, ' ')}`);
    if (a.want) console.log(`         wants: ${a.want.replace(/\n/g, ' ')}`);
  }
} else if (cmd === 'beta-approve' || cmd === 'beta-decline') {
  if (!uid) throw new Error(`usage: ${cmd} <email>`);
  const out = await call('POST', '/admin/beta-decide', { email: uid, status: cmd === 'beta-approve' ? 'approved' : 'declined' });
  console.log(`${uid}: ${out.application?.status ?? 'no such application'}`);
} else {
  throw new Error(`unknown command: ${cmd}`);
}
