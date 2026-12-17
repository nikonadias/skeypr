# Skeypr

Skeypr is a calendar and goal planner for iPhone. You say what is on your mind and it lands as events, reminders, tasks and contacts. An assistant plans the week around your goals and moves things when your day changes.

This repository holds all of it, open source under the Apache License 2.0:

| Folder | What it is |
|---|---|
| `app/` | The iPhone app: Expo and React Native, TypeScript |
| `relay/` | The server the app talks to: a Cloudflare Worker for accounts, sync, the managed AI, billing and connected assistants |

## Use your own AI keys

Every AI feature in the app can run on your own keys. Open Settings, Privacy, "Use your own AI keys":

| Key | What it runs |
|---|---|
| Anthropic | Capture, event notes, translation, contact scan, the assistant |
| Google Gemini | Skeypr Voice, the live conversation |
| ElevenLabs key and agent id | The second voice engine. Create the agent with `relay/scripts/eleven-agent.mjs` |

With a key saved, the app calls that service straight from the phone. The key stays in the iPhone keychain, on that device only, and is never sent to Skeypr. Without keys, the app uses the hosted Skeypr AI.

## Run the app

```bash
cd app
cp .env.example .env    # fill in your own Firebase project
npm install
npx expo run:ios
```

The app works without the relay: the on device parser handles capture, and your own keys cover the AI. Point `EXPO_PUBLIC_RELAY_URL` at your own relay to get accounts, sync and the hosted AI.

## Run your own relay

```bash
cd relay
npm install
npx vitest run
./deploy.sh --dry-run
```

`wrangler.toml` holds placeholders (`YOUR_KV_NAMESPACE_ID`, `your-firebase-project`). Model and service keys are Worker secrets, set with `npx wrangler secret put`, never in a file.

## Tests

```bash
cd app && npx jest
cd relay && npx vitest run
```

## License and name

The code is Apache 2.0, see `LICENSE`. The Skeypr name and icon are trademarks and are not covered by the license, see `NOTICE`.
