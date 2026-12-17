#!/usr/bin/env node
/**
 * Give the App Review / directory-review account a full, believable fortnight.
 *
 * Why this exists: the connector only ever holds a week that a PHONE uploaded,
 * and the review account has no phone running it. A reviewer who connects and
 * calls get_week on an unseeded account is told Skeypr has not synced yet —
 * true, unhelpful, and not what anyone wants a reviewer to see. Claude's
 * directory submission asks for a "fully populated" test account; this is what
 * makes that sentence true.
 *
 * It writes exactly what the app writes, through the same authenticated route,
 * so nothing here is a special case the real code does not exercise.
 *
 *   FB_API_KEY=... AUDIT_EMAIL=... AUDIT_PASSWORD=... node scripts/seed-demo-week.mjs
 *
 * Note: the relay drops the shared week when the last assistant disconnects.
 * Re-run this after a review session, or any time get_week comes back cold.
 */
const RELAY = process.env.RELAY ?? 'https://mcp.skeypr.com';
const TIMEZONE = process.env.TZ_NAME ?? 'America/New_York';
const DAYS = 14;

if (!process.env.FB_API_KEY || !process.env.AUDIT_EMAIL || !process.env.AUDIT_PASSWORD) {
  console.error('Set FB_API_KEY, AUDIT_EMAIL and AUDIT_PASSWORD.');
  process.exit(2);
}

const iso = (offsetDays) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};
const weekday = (offsetDays) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.getDay(); // 0 = Sunday
};

/**
 * A week that looks like a person's, not a fixture: a repeating class, work
 * that only happens on weekdays, one thing at the weekend, a couple of
 * one-offs, and some empty space. Empty days are the point — a reviewer should
 * see that a quiet day reads as quiet rather than as a broken tool.
 */
const WEEKDAY_SHAPE = {
  1: [['Stats lecture', '09:00', 1.5], ['Study block', '14:00', 2]],
  2: [['Team standup', '09:30', 0.5], ['Gym', '18:00', 1]],
  3: [['Stats lecture', '09:00', 1.5], ['Office hours', '13:00', 1]],
  4: [['Team standup', '09:30', 0.5], ['Deep work', '10:00', 3]],
  5: [['Stats lecture', '09:00', 1.5]],
  6: [['Long run', '08:00', 1.5]],
  0: [],
};
const ONE_OFFS = {
  2: [['Dentist', '15:00', 1]],
  5: [['Dinner with Ana', '19:30', 2]],
  9: [['Flight to Miami', '07:15', 3]],
  11: [['Project 2 demo', '16:00', 1]],
};
const REMINDERS = {
  0: [['Call mom', '18:00']],
  1: [['Submit PA2', '23:00']],
  3: [['Renew parking pass', '12:00']],
  6: [['Water the plants', '10:00']],
  8: [['Pay rent', '09:00']],
  12: [['Book the return flight', '11:00']],
};

const stamp = Date.now();
let seq = 0;
const newId = () => `${stamp}_${(seq += 1)}`;

const days = [];
for (let offset = 0; offset < DAYS; offset += 1) {
  const events = [
    ...(WEEKDAY_SHAPE[weekday(offset)] ?? []),
    ...(ONE_OFFS[offset] ?? []),
  ]
    .map(([title, time, durationHours]) => ({ id: newId(), title, time, durationHours }))
    .sort((a, b) => a.time.localeCompare(b.time));
  const reminders = (REMINDERS[offset] ?? []).map(([title, time]) => ({
    id: newId(),
    title,
    time,
    completed: offset === 0 && title === 'Call mom' ? false : false,
  }));
  days.push({ date: iso(offset), events, reminders });
}

const signIn = async () => {
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${process.env.FB_API_KEY}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: process.env.AUDIT_EMAIL, password: process.env.AUDIT_PASSWORD, returnSecureToken: true }),
  });
  const body = await res.json();
  if (!body.idToken) throw new Error(`sign-in failed: ${JSON.stringify(body)}`);
  return body.idToken;
};

const snapshot = { capturedAt: Date.now(), today: iso(0), timezone: TIMEZONE, days };

const size = Buffer.byteLength(JSON.stringify(snapshot));
if (size > 16_384) {
  console.error(`snapshot is ${size} bytes, over the 16 KB cap — trim the shape above.`);
  process.exit(1);
}

const idToken = await signIn();
const res = await fetch(`${RELAY}/me/snapshot`, {
  method: 'PUT',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${idToken}` },
  body: JSON.stringify(snapshot),
});
const body = await res.json().catch(() => null);
if (res.status !== 200) {
  console.error(`upload failed: ${res.status} ${JSON.stringify(body)}`);
  process.exit(1);
}

const items = days.reduce((n, d) => n + d.events.length + d.reminders.length, 0);
const busy = days.filter((d) => d.events.length || d.reminders.length).length;
console.log(`Seeded ${items} items across ${busy} of ${DAYS} days (${size} bytes) on ${RELAY}.`);
console.log('A reviewer connecting an assistant to this account now sees a real fortnight.');
console.log('Re-run it if the last assistant disconnects — the relay drops the week when nothing can read it.');
