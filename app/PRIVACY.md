# Skeypr — privacy architecture (zero-knowledge by design)

> **⚠️ Historical. Read `docs/PRIVACY-POLICY.md` for what is actually true.**
>
> This file predates the relay, and then the v1 cut removed the relay's reasons
> for existing anyway. As of 2026-08-23 the app has **no cloud AI, no Skeypr
> backend, no Gmail and no Desk**; the only thing that leaves the phone is coarse
> coordinates to Open-Meteo when the user turns weather on. The zero-knowledge
> framing below is closer to true now than when it was written — but the details
> (managed AI proxy, Sales Tools, scrubbed text over the wire) describe machinery
> that no longer ships. Kept for the threat-model reasoning, not as a statement
> of fact.

**Goal:** even if Skeypr's infrastructure (or a cloud provider) is fully breached, there is
no PII and no way to tell *who* a user is.

## How the data is tiered

| Tier | Where it lives | What touches it |
|------|----------------|-----------------|
| Raw journal, goals, habits, events | **On device only** (AsyncStorage / SecureStore) | Never leaves the phone. No server, no account, no email. |
| Outreach lists & contacts | **On device only** (AsyncStorage keys `skeypr_outreach_lists` / `skeypr_outreach_contacts`) | User-imported only (pasted/selected CSV). The device Contacts API is **never** read. Never uploaded. |
| AI consent + tier/meter state | **On device only** (SecureStore / AsyncStorage via `src/ai/privacy.ts`, `src/services/entitlements.ts`, `src/services/actionMeter.ts`) | Cloud paths hard-fail closed unless consent is granted in onboarding (Settings → AI Privacy). |
| Daily reflection | **On-device model** (Gemma 3 1B via llama.rn) | Fully local; the journal never responds and never uploads. |
| Weekly deep "break-down" | **Cloud model** (optional) | Receives ONLY an anonymized thematic brief — see firewall below. |
| Calendar weather (opt-in) | **Open-Meteo API** (keyless; only while the Settings weather toggle is on) | Receives coarse (~1 km) coordinates only — no id, no account, no other data. Forecasts cached on device; turning the toggle off deletes the cache. |

There is **no backend and no account system** — identity is a local username, so there is no
central store of who anyone is to breach in the first place.

## The privacy firewall (`src/ai/privacy.ts`)

Before *anything* reaches the cloud "top model", two layers run on-device:

1. **Abstraction** — `abstractWeek()`: the on-device model rewrites the raw week into an
   anonymous thematic brief (themes, feelings, time-vs-goals), third person ("the person"),
   with names / places / contacts / dates / numbers removed.
2. **Deterministic scrub** — `redactPII()` / `scrubForCloud()`: a hard backstop applied to
   **every** outgoing message in `cloud.ts`, stripping emails, phones, URLs, @handles, long
   number runs, and known names (e.g. the user's own). Even if abstraction misses something,
   structured PII never leaves.

The cloud request carries **no user id, no device id, no account** — it's an anonymous brief.

## Honest residuals (what this does NOT yet solve)

- The cloud **provider still sees the request IP** and the (scrubbed, anonymized) brief text.
  True network anonymity needs a **relay / proxy** in front of the provider — planned.
- Free-typed first names in interactive debrief turns are only caught if known; the abstraction
  pass covers the brief but not every live message. Mitigation: keep the deep analysis on the
  brief, keep live chat minimal, expand the name list.
- On-device storage is currently not encrypted-at-rest beyond the OS sandbox; secrets (API key)
  use the secure enclave. Full at-rest encryption is a follow-up.

## Direction (future)

- **Self-hosted / user-trained model in a sandbox** — replace the third-party cloud provider
  with a model the user (or Skeypr) runs in an isolated environment that, by construction,
  receives only anonymized briefs and retains nothing identifying.
- **Relay** so the provider never sees a real IP.
- This aligns with the GOALS.md vision: user ownership of data + identity, zero-knowledge.
