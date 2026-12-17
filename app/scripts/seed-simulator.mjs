#!/usr/bin/env node
/**
 * Seed a booted simulator's Skeypr storage with a realistic day, so screenshot
 * runs exercise populated screens instead of empty states.
 *
 * An empty app hides most of what can break: the day pyramid's lane packing,
 * the week sundial's bands, contact rows, habit streaks. This writes straight
 * into the app's AsyncStorage backing files, then the caller relaunches.
 *
 * Usage: node scripts/seed-simulator.mjs <simulator-udid>
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const udid = process.argv[2];
if (!udid) {
  console.error('usage: node scripts/seed-simulator.mjs <simulator-udid>');
  process.exit(1);
}

const container = execFileSync('xcrun', ['simctl', 'get_app_container', udid, 'com.skeypr.app', 'data'])
  .toString()
  .trim();
const storeDir = join(container, 'Library', 'Application Support', 'com.skeypr.app', 'RCTAsyncLocalStorage_V1');
mkdirSync(storeDir, { recursive: true });

const today = new Date();
const dayKey = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const TODAY = dayKey(today);

const ELEMENTS = [
  { id: 'el_school', name: 'School', color: '#191970', desc: 'Classes and study', schedules: [] },
  { id: 'el_work', name: 'Work', color: '#FF8700', desc: 'Shifts', schedules: [] },
  { id: 'el_body', name: 'Body', color: '#004225', desc: 'Gym and food', schedules: [] },
];

// A deliberately colliding day: three things overlap 9–11 so the day pyramid's
// lateral lane packing is actually exercised on screen.
const EVENTS = [
  ['ev1', 'Gym', 6, 1, '#004225', 'el_body'],
  ['ev2', 'Stats lecture', 9, 2, '#191970', 'el_school'],
  ['ev3', 'Standup', 9, 0.5, '#00FFFF', null],
  ['ev4', 'Study group', 9.5, 1.5, '#FCD12A', 'el_school'],
  ['ev5', 'Lunch w/ Ana', 11.5, 1, '#FF8700', null],
  ['ev6', 'Shift', 14, 3, '#FF8700', 'el_work'],
  ['ev7', 'Call: advisor', 15, 1, '#FFFFFF', null],
  ['ev8', 'Dinner', 19, 1.5, '#D4AF37', null],
].map(([id, title, startTime, duration, color, elementId]) => ({
  id, title, date: TODAY, startTime, duration, color,
  ...(elementId ? { elementId } : {}),
  source: 'manual',
}));

const REMINDERS = [
  { id: 'rm1', title: 'Turn in problem set', date: TODAY, startTime: '17:00', categoryId: 'cat1', recurrence: { type: 'once' }, notifications: [] },
  { id: 'rm2', title: 'Text Mom back', date: TODAY, startTime: '20:00', categoryId: 'cat1', recurrence: { type: 'once' }, notifications: [] },
];

const HABITS = [
  { id: 'h_move', name: 'Move', color: '#3CD73E', target: 1, log: { [TODAY]: 1 }, createdAt: new Date(0).toISOString() },
  { id: 'h_read', name: 'Read', color: '#A2CFFE', target: 2, log: { [TODAY]: 1 }, createdAt: new Date(0).toISOString() },
];

const CONTACTS = [
  { id: 'c1', name: 'Ana Ruiz', company: 'Vista Labs', phones: ['3055550142'], emails: ['ana@vista.example'], listId: 'l1', touches: [{ id: 't1', kind: 'meet', outcome: 'reached', at: new Date().toISOString(), note: 'Met at the career fair' }] },
  { id: 'c2', name: 'Marcus Bell', company: 'Northline', phones: ['7865550188'], emails: [], listId: 'l1', touches: [] },
];

// Call notes: one filed under a seeded person, one not filed under anyone.
const CALL_NOTES = [
  {
    id: 'n1', contactId: 'c1', title: 'Vista Labs intro call',
    body: 'Team of 12, on spreadsheets today.\nWants a pilot before the quarter ends.\nSend pricing by Friday.',
    startedAt: new Date(Date.now() - 3_600_000).toISOString(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  },
  {
    id: 'n2', title: '', body: 'Cold call, front desk. Ask for Dana in operations next time.',
    startedAt: new Date(Date.now() - 86_400_000).toISOString(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  },
];

const ENTRIES = {
  skeypr_profile: { username: 'eli', biometricLock: false, shareData: false },
  skeypr_elements: ELEMENTS,
  skeypr_events: EVENTS,
  skeypr_reminders: REMINDERS,
  skeypr_reminder_categories: [{ id: 'cat1', name: 'General', color: '#00FF00' }],
  skeypr_habits: HABITS,
  skeypr_outreach_lists: [{ id: 'l1', name: 'Networking', createdAt: new Date().toISOString() }],
  skeypr_outreach_contacts: CONTACTS,
  skeypr_call_notes: CALL_NOTES,
  skeypr_journal: [
    { id: 'j1', kind: 'note', content: 'Long day. The stats lecture finally clicked.', at: new Date().toISOString() },
  ],
  skeypr_goals: [],
  skeypr_sessions: [],
  skeypr_lang: 'en',
};

// Stored as raw values, not JSON.
const RAW_ENTRIES = {
  // see ONBOARDING_KEY in ai/privacy.ts
  skeypr_ai_onboarding_done: '1',
  // Onboarding gates (src/lib/onboardingFlags.ts). Without these the app lands
  // on /intro — the launch film replays on EVERY cold launch by default — and
  // every flow fails on its first tapOn before touching what it came to test.
  // The film has its own coverage; these flows are about the app behind it.
  skeypr_intro_seen: '1',
  skeypr_tour_done: '1',
  skeypr_intro_every_launch: '0',
};

// AsyncStorage keeps small values inline in manifest.json.
const manifestPath = join(storeDir, 'manifest.json');
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {};
for (const [k, v] of Object.entries(ENTRIES)) manifest[k] = JSON.stringify(v);
for (const [k, v] of Object.entries(RAW_ENTRIES)) manifest[k] = v;
writeFileSync(manifestPath, JSON.stringify(manifest));

console.log(`seeded ${Object.keys(ENTRIES).length + Object.keys(RAW_ENTRIES).length} keys for ${TODAY} -> ${manifestPath}`);
