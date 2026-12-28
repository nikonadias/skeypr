# Security principles and threat model

First draft, 2026-12-28, for the maintainers to correct.

What Skeypr protects and how to think about a change. To report a problem, follow `SECURITY.md` at the root of this repository and do not open a public issue.

This file is public. It holds principles and what the public docs already say. Never add an address, an account, a key, a customer or an unfixed problem here.

## What we protect

1. The owner's say over their own calendar, contacts and goals.
2. What the owner wrote or said: events, notes, journal, recordings, the Vault.
3. Keys and tokens: the owner's own AI keys, session tokens, device signing keys.
4. The record of what was approved, by whom and when.

## Who or what we defend against

| Threat | What stands in the way |
|---|---|
| An assistant that acts on its own, by mistake or because a text told it to | It can suggest. The owner approves on the phone, with Face ID |
| An assistant that asks for more than it was given | Scopes are granted at connection and only the owner can widen them |
| Text inside an event, a note or an import that tries to give orders | It is data. It never grants access and never approves anything |
| Someone else's account reading yours | The server takes the account from the verified token, never from the request body |
| A stolen server secret or a leaked log | Secrets are Worker secrets, never files. A log line names a claim or a field, not its value |
| A lost phone | Keychain items tied to the device, Face ID, and the Vault behind its own PIN |

## Rules for a change

1. An assistant's write goes through the approval step. There is no fast path.
2. A new scope is off by default, has its own line on the consent page and is named on the approval card.
3. The server checks who is asking in the handler, for every route.
4. The owner's own AI keys stay in the phone's keychain and are never sent to Skeypr.
5. No key, token or real person's data in a file, a test, a log or a screenshot.
6. A security fix comes with the test that fails without it.
7. If what the app stores or sends changes, the privacy policy changes in the same pull request.

## What is fine, so do not block it

- Reading any file here, running the tests, and changing copy, layout or docs.
- An assistant reading what its scope allows.
- An assistant suggesting a change that waits for the owner.
- Test keys and made up people in tests, when they are plainly fake.

## Known limits

- The Vault's PIN has no attempt limit yet (`app/docs/vault.md` and `ROADMAP.md`).
- A forgotten Vault PIN cannot be recovered. That is by design.
- A jailbroken or already unlocked phone is out of scope.
