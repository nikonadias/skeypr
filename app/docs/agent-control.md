# Control your agents — the Connect tab as a control panel

## 2026-10-06 — Call notes for assistants, iPad, and the AG9 layer made honest

Plan: `~/.claude/plans/mutable-herding-elephant.md`. All on `feat/connector`.

**Call notes (new).** A note per call in its own synced store
(`skeypr_call_notes`, one Firestore document per note), typed into a draft
that commits on a pause, on blur, on backgrounding and on close. Filed under a
contact; shown on the contact page; a Notes tab on iPad with the list beside
the note. An assistant reads them only with the new scope **`notes:read`** —
its own line on the consent page, unticked by default, and named on the
phone's approval card. Tools `find_notes` and `get_note`, both read-only;
`get_contact` adds the call log and the person's notes for a notes reader
only. The relay keeps the notes under their own storage key (not in the state
blob), refuses an upload while no assistant may read them, and drops the copy
when the last reader goes. Turning notes back on for an assistant is a
widening, so it is signed (and scanned, when the palm is on).

**What was wrong in the AG9 layer, and is fixed:**

- *Audience.* It was the host a request arrived on, and the Worker answers
  on two (the app uses workers.dev, the connector mcp.skeypr.com). Now
  `AG9_AUDIENCE = "mcp.skeypr.com"` in `wrangler.toml`; unset means the
  request host, which is what `wrangler dev` wants.
- *The binding's status poll.* It reached "verified" only if AG9 answered 200
  to a made-up signature, and swallowed every error. It now asks
  `GET /agent/verify/device/:id` (the key's possession was already proven
  when the binding started), reports an unreachable AG9 as
  `ag9: "unreachable"`, and will not bind to "verified" with no human named.
- *Passports went stale.* A verified badge was AG9's word at one moment.
  Both crons now re-check any proven key last checked over a day ago
  (`runPassportSweep`), and a "verified" nobody could re-confirm for eight
  days stops counting for verified-only (`policy.passportVerified`). The app
  can read `passportFresh` on a connection.
- *Untested paths.* The palm on a deletion, on vouching for a new phone, and
  with the palm switched off for deletions now have tests. AG9 down holds a
  deletion.
- *Blind spots.* Every failed AG9 call logs one `[ag9]` line with ids
  redacted; a refused token's reason names the claims it carried (never
  their values); `AG9_BASE_URL` / `AG9_JWKS_URL` point the client at a
  staging AG9; observability is on.

**Still unproven, and the one command that proves it:** the registration
reaching verified after a real scan, `/human/attestation/init` on a
registered key, the status poll's real field names, and the real token
against AG9's real JWKS. Enrol a palm in the VeryAI iPhone app, then:

    FB_API_KEY=… AUDIT_EMAIL=… AUDIT_PASSWORD=… RELAY=… npm run control:live -- --palm

Three scans (bind, approve one widening, remove the binding); it ends with
the account as it was. If the token is refused, the reason says which claim,
and `npx wrangler tail` shows which claims and fields AG9 actually sent —
that is the moment to pin the names `ag9.ts` currently reads from the docs.

_Relay vitest 293/293, app jest 947/947, `npm run control:live` 62/62 against
`wrangler dev` + the real AG9, Maestro 9/9 on an iPhone 17 Pro and on an iPad
Pro 11-inch simulator._

## 2026-10-06 — Decision: no hosted VMs. Skeypr is the leash, then Skeypr Agent, then social

Eli asked whether Plus should host a VM per member where agents run and
VeryAI authenticates agents and humans, as the road to a social layer.
Answer, and the reasons, so nobody re-opens it by accident:

- **No VM per user.** Plus is $4.99/month. Cloudflare's scale-to-zero
  sandboxes are the cheapest honest compute (Workers Paid, $5/month, active-CPU
  billing — a bursty 30,000-session agent month was measured at ~$1,356), a
  classic VM is $5–20 per user before a single model call. A standing computer
  holding people's logins, browser and files is exactly what the relay was
  designed never to hold (it stores a fortnight, suggestions, approvals,
  nothing else), and "an agent on a cloud computer" is Grok Bot's and Muse's
  product, with their headcount.
- **The authentication Eli wants already exists without a VM.** Agents:
  `prove_identity` → AG9 (a palm-verified human owns the key) and, for hosted
  assistants, the vendor the OAuth redirect proves. Humans: Face ID on their
  own iPhone for every approval, the VeryAI palm on top when chosen.
- **If "agents live in Skeypr" is wanted for Plus: build Skeypr Agent** as an
  on-demand agent per member on the relay's Durable Objects — wakes for a
  routine (morning brief) or a question, uses the Gemini key, reaches calendar
  and contacts through the same gate as every other assistant (its own
  passport, pausable, narrowable), sleeps. Cost = model tokens already metered
  under Plus. ~1–2 weeks. A job that truly needs a browser or terminal runs
  for seconds in a scale-to-zero sandbox, never a standing machine.
- **Social comes after, on the same identities.** AG9's `humanId` is a
  verified-human identity that spans users; "a verified person's agent asks to
  find time with you" is the relay brokering between two Durable Objects with
  both humans approving on their phones — the parked layer, now with its trust
  anchor. No VMs there either.
- **Order:** ship the leash (deploy + Apple sitting) → Skeypr Agent → social.


## 2026-10-01 — the full build, Stages 0–4 of the approved plan

_Plan: `~/.claude/plans/piped-percolating-crown.md`. Relay `9a2af90` … `f76ed28`,
app `11d088b` … `05a2899`, plugin `77e2c4b`. Relay vitest 259/259, app jest
888/888, `npm run control:live` 55/55 against `wrangler dev` + the real AG9._

What is built and tested, on top of what the night before built:

- **Approvals without a separate app.** The phone's Ed25519 key signs a
  one-time step-up after Face ID (`skeypr-approve:v1:<device>:<stepUp>:<hash>`);
  the palm, when on, is required in addition, never instead. Phones: first
  trusted on first use, later ones wait 24 h unless vouched for; deny with a
  device proof; signed removal; fresh-sign-in reset. Gates {connect, delete}
  default on; widening always gated; loosening anything is itself signed.
- **The connect gate.** The consent page waits; the phone shows "Claude wants
  to connect" (vendor from the redirect host) with Approve (Face ID) / Deny;
  the code is minted from the stored request, once; `skeyprapp://approve/<id>`
  for the same-phone case. **The delete gate**: relay-first, then local.
- **Contacts**: `contacts:read` / `contacts:propose`, unchecked by default on
  the consent page; six fields + last-touched + list, newest 300, stripped on
  the relay; four tools, no delete; per-resource narrowing; the copy goes when
  no assistant may see it.
- **Push**: token with a device proof; connect request, batched suggestions,
  refused-while-paused (daily), new phone, reset, weekly. Needs `eas init` +
  the APNs key (release sitting) before a real push can land.
- **Plus is the gate**; **policies**: expiry 90 d + renew, daily budget,
  quiet hours, verified-only, pause all, disconnect all; **weekly summary**
  (Sunday 19:00 UTC) and **export**.
- **App**: the Connect tab carries all of it; the Add tab applies contact
  suggestions and relay-first deletes.

Still Eli's: `wrangler deploy`; the Apple sitting (now with push); disk space
for the simulator build and `npm run e2e`; the palm enrolment for the palm
legs; `--relax-review-gate` on the review account after deploy.

---


_Built 2026-09-30 on `feat/connector` (app `55713fb`, relay `ae9e7c4` +
`9b86d21`, plugin `77e2c4b`). Direction from Eli the same night: "I just want
to control my many agents." The cross-person layer (agents talking to other
people's agents) is deliberately NOT built._

## What a person can now do with each assistant

Every connected assistant — Claude, Grok Bot, Muse, or a script of
their own — has a **passport** and **controls** in the Connect tab:

- **Who it really is.** The vendor comes from where its OAuth code was
  delivered (the redirect host), never from the name it typed. `claude.ai` →
  "via Claude"; `www.cursor.com` → "via Grok Bot (Cursor)"; `muse.ai`/`meta.ai`, `google.com`, `x.ai`/`grok.com` are known; `openai.com`
  and `chatgpt.com` are refused outright (2026-11-03); loopback →
  "on your computer"; anything else → "via host — unverified", in amber.
- **What it proved (Know Your Agent).** An assistant that holds its own
  Ed25519 key can call `identity_challenge` then `prove_identity`; the relay
  verifies the signature itself, then asks AG9 (VeryAI) whether a
  palm-verified human owns the key. The card shows one of: verified (green) /
  registered, owner not yet palm-verified / holds a key, not registered / no
  identity proof yet. Hosted assistants that cannot sign simply show the last.
- **Pause / Resume.** The token lives; every call is refused in words the
  model can repeat; resume needs no reconnect. Refusals are logged.
- **Reading only / Can suggest.** Narrow keeps `get_week` and `find_items`;
  every `propose_*` is refused in words. Widening back may ask for the palm.
  Nothing can be widened past the scope granted at connection (409).
- **Log.** The assistant's own activity, newest first.
- **Disconnect**, as before.

## Your palm (AG9 / VeryAI)

- The phone makes one Ed25519 key (`src/ai/ownerIdentity.ts`, noble, Keychain,
  private half never leaves the device) and signs AG9's registration
  challenge once. The relay keeps the public half, opens the AG9 session and
  returns the **VeryAI registration URL**; the app opens it and polls until
  the scan lands (2 s, up to 5 min). Status: pending → verified / expired /
  failed.
- Once verified, three switches: ask my palm before an assistant is
  **widened**, before a new assistant **connects** and before a **deletion**
  goes through. All three are wired end to end through the one step-up (since
  2026-10-01) and each has a palm-specific test (since 2026-10-06).
- A step-up = one AG9 human-authorization JWT bound to **our audience**
  (`mcp.skeypr.com`) and the **exact action hash** (sha256 base64url over
  canonical `{v, uid, kind, family, id}`), verified against AG9's JWKS
  (EdDSA), issuer/subject pinned, `device_id` = the person's own identity,
  `human_id` = the one bound at registration, ≤10 min old, spent on use.
- **AG9 down = the action waits.** No bypass exists in code: a 503 on
  step-up, a 428 on the widen, nothing recorded.
- Privacy: the palm never reaches Skeypr; VeryAI keeps it. Skeypr stores a
  device id, a public key, AG9's opaque `humanId` uuid, and the signed yes.
  The privacy policy needs a VeryAI/AG9 sentence before this ships.

## Relay routes (all take the Firebase ID token)

- `GET /me/connect` — now includes `vendor`, `paused`, `allowed`, `identity`
  per connection, plus `identity` (the person's) and `stepUps`.
- `PATCH /me/connections/:family` `{paused}` | `{allowed: 'read'|'suggest'}`
  → 200, 409 `beyond_grant`, **428 `approval_required`** `{kind, family}`.
- `GET /me/connections/:family/activity`.
- `POST /me/identity` (signed `ag9-register-<ms>` challenge) → `registrationUrl`;
  `GET` polls AG9; `DELETE`; `POST /me/identity/policy` `{palmFor}`.
- `POST /me/stepup` `{kind, family}` → `{id, verificationUrl}`;
  `GET /me/stepup/:id` → `approved | pending | expired | failed`.

MCP tools added: `identity_challenge`, `prove_identity` (both need only
`calendar:read`; neither touches the calendar). Tool count is now 10.

## Verified

- Relay: vitest **195/195** (16 new in `test/control.test.ts`), tsc clean.
- `npm run control:live` against `wrangler dev` + the **real** AG9 + the real
  Firebase project: **19/19** — vendor from host, pause/resume, narrow/widen,
  forged signature refused before AG9, real signature checked by
  api.ag9.ai (honest "unregistered" answer), passport recorded, per-agent
  log, a real VeryAI registration URL for the phone's key, step-up refused
  before a palm is bound, cleanup.
- AG9 itself, live: `/agent/register/init` 201, status pending, signature
  verify distinguishes tampering, `/human/attestation/init` 403 for an
  unregistered agent, JWKS serves one Ed25519 key. API is public and
  unauthenticated by design; no partnership needed.
- App: jest **860/860**, tsc + eslint clean. **Not yet run on a device.**

## Not verified — needs a palm

The scan itself, `/human/attestation/init` on a registered identity, the
attestation JWT shape, and the status poll path
(`GET /v1/human/attestation/:id/status` exists — a random id answers
"human attestation session not found"). One enrolment (VeryAI app, free,
~2 min) unlocks all of it: then `npm run control:live` can grow the last leg.

## To ship

1. `npx wrangler deploy` in `skeypr-relay` (gated as a production deploy —
   Eli runs it; everything is committed and tested).
2. Build to device; the Connect tab is the only screen that changed.
3. Privacy policy: a VeryAI/AG9 paragraph (`docs/privacy-page-framer.txt`).
4. Muse / Cursor / Claude listings once 1.2 is live. (Palm on connect and on
   delete shipped on 2026-10-01; the privacy paragraph in step 3 is written.)
