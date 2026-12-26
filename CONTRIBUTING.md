# Contributing to Skeypr

Thanks for looking. Skeypr is a calendar and goal planner for iPhone where every AI has to ask before it changes your week. The app and its server are open source under Apache 2.0.

## Ways to help

- Pick an issue labeled `good first issue` or `help wanted`.
- Fix something small: a typo, a label, a test that is missing.
- Report a bug with the steps to see it.
- Read the whitepaper and tell us where it breaks. Open a discussion, one threat per thread.

Not sure where to start? Read `ROADMAP.md`, then say hello in Discussions.

## Run it

You need a Mac with Xcode for the app. The server tests run on any machine with Node.

```bash
# The app
cd app
cp .env.example .env    # your own Firebase project for now
npm install
npx expo run:ios

# The server (relay)
cd relay
npm install
npx vitest run
```

The app works without the relay. The on device parser handles capture and your own AI keys cover the rest.

## Before you open a pull request

1. Keep it small. One change per pull request.
2. Run the tests: `cd app && npx jest` and `cd relay && npx vitest run`.
3. Add a test when you change behavior. `app/docs/testing.md` explains the three layers.
4. Say what a person would see before and after your change.
5. Never commit a key or a secret. Model and service keys are Worker secrets, never files.

## Two rules that do not bend

- **The AI asks first.** No change may let an assistant write to a calendar, a contact or a goal without the owner confirming it. Pull requests that weaken the approval step will be closed.
- **No claim ahead of the code.** Docs and copy describe what is built. Plans go in `ROADMAP.md`.

## What to expect from us

We answer every issue and pull request within 48 hours, even if only to say when we will look. Everyone who lands a change is thanked by name in the README and the release notes.

## Name and license

Your contribution is licensed under Apache 2.0, like the rest of the code. The Skeypr name and icon are trademarks and are not covered. See `NOTICE`.
