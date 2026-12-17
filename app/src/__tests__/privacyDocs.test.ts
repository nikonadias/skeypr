// @ts-nocheck: a node test; the app's tsconfig carries no node types.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The policy, the listing and the privacy labels are promises. Each line below
 * is one that was false in a sheet ready to paste on 2026-11-01.
 */
const root = path.join(__dirname, '../..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

const policy = read('docs/PRIVACY-POLICY.md');
const page = read('docs/privacy-page-framer.txt');
const sheet = read('docs/app-store-metadata.md');
const manifest = read('ios/Skeypr/PrivacyInfo.xcprivacy');
const plist = read('ios/Skeypr/Info.plist');
const app = JSON.parse(read('app.json')).expo;

/** The fenced blocks of the sheet: what is really pasted into App Store Connect. */
const pasted = [...sheet.matchAll(/```\n([\s\S]*?)```/g)].map((m) => m[1]).join('\n');

const plistString = (key: string) => plist.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))?.[1];

describe('privacy policy', () => {
  it('names who really gets the data', () => {
    for (const name of ['Anthropic', 'Gemini', 'Sign in with Google', 'Google Calendar', 'Limited Use', '190 MB', 'translat']) {
      expect(policy).toContain(name);
    }
  });

  it('drops the claims that stopped being true', () => {
    expect(policy).not.toMatch(/Skeypr Plus/);
    expect(policy).not.toMatch(/Connect tab/);
    expect(policy).not.toMatch(/that one phrase/);
    expect(policy).not.toMatch(/Nothing else is collected/);
    expect(policy).not.toMatch(/It is off until you turn it on/);
    expect(policy).not.toMatch(/Signing in turns/);
    expect(policy).not.toMatch(/nothing you type leaves the phone/i);
    expect(policy).not.toMatch(/75 MB/);
    expect(policy).toMatch(/it is off until you say\s+yes/);
    expect(policy).toContain('Call notes');
  });

  it('holds the same text on the page to publish', () => {
    execFileSync('node', ['scripts/gen-privacy-page.mjs', '--check'], { cwd: root });
    expect(page).toContain('Anthropic');
    expect(page).not.toMatch(/\*\*|^#|^\|/m);
  });
});

describe('store listing', () => {
  it('sells nothing the build does not have', () => {
    expect(pasted).not.toMatch(/\$4\.99|\$39\.99|free trial|paywall|Skeypr Plus|auto-renewing|unlimited/i);
  });

  it('does not promise a card before the agent acts', () => {
    expect(pasted).not.toContain('shown as a card you can adjust before it is saved');
    expect(pasted).toContain('Undo');
  });

  it('review notes walk the screens that exist', () => {
    expect(pasted).not.toMatch(/Add tab|Connect tab|75 MB/);
    expect(pasted).toContain('Sign in with Google');
    expect(pasted).toContain('190 MB');
    expect(sheet).not.toMatch(/\*\*Sign-in required: YES/);
  });
});

describe('no dashes', () => {
  it.each([
    ['policy', policy],
    ['page', page],
    ['sheet', sheet],
  ])('holds for the %s', (_name, text) => {
    expect(text.replace(/^\s*- /gm, '')).not.toMatch(/[—–·]| - /);
  });
});

describe('privacy labels', () => {
  it('declares contacts and no purchases', () => {
    expect(manifest).toContain('NSPrivacyCollectedDataTypeContacts');
    expect(manifest).not.toContain('NSPrivacyCollectedDataTypePurchaseHistory');
    expect(sheet).toContain('Contacts → Contacts');
    expect(sheet).not.toContain('Purchases → Purchase History');
  });
});

describe('permission strings', () => {
  it('say where mirrored calendar events go', () => {
    for (const key of ['NSCalendarsUsageDescription', 'NSCalendarsFullAccessUsageDescription']) {
      const text = plistString(key);
      expect(text).toMatch(/sync/);
      expect(text).toMatch(/Skeypr AI/);
      expect(text).toMatch(/assistants/);
      expect(app.ios.infoPlist[key]).toBe(text);
    }
  });

  it('the microphone line is the same in the plist and in app.json', () => {
    const audio = app.plugins.find((p) => Array.isArray(p) && p[0] === 'expo-audio');
    expect(audio[1].microphonePermission).toBe(plistString('NSMicrophoneUsageDescription'));
  });
});
