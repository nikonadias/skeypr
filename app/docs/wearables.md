# Wearables: WHOOP, Garmin, Apple Health

Written 2026-11-02 UTC from the sources linked below. "Unverified" means nobody
has run it against the real service yet.

## WHOOP: built, off until configured

The row appears only when the build has `EXPO_PUBLIC_WHOOP_CLIENT_ID`.

- Code: `src/services/whoop.ts`, relay `src/integrations.ts` (`handleWhoop`).
- API v2: `GET /developer/v2/activity/sleep` (`read:sleep`), `GET
  /developer/v2/activity/workout` (`read:workout`), `DELETE
  /developer/v2/user/access` on disconnect. Limit 25 a page, `nextToken` in,
  `next_token` out. Checked against the official OpenAPI file,
  https://api.prod.whoop.com/developer/doc/openapi.json
- OAuth: https://developer.whoop.com/docs/developing/oauth/ Scopes `offline
  read:sleep read:workout`. `state` is exactly 8 characters. The token call is form
  encoded with the client id and secret in the body. Refresh tokens rotate, and a
  second refresh at the same moment fails, so the app shares one refresh and reuses
  the access token until it nears its end.
- Redirect to register: `https://mcp.skeypr.com/integrations/whoop/callback`
- Rate limit: 100 a minute, 10,000 a day
  (https://developer.whoop.com/docs/developing/rate-limiting). Each sync makes two
  to a few calls, and syncs are at least 5 minutes apart.
- Tiers: Sandbox 10 members, Build 100, Growth 1,000, Scale 5,000, then Production.
  From Build up, a move needs half the current limit connected. Requests happen in
  the Developer Dashboard only; contacting WHOOP elsewhere about one can get the app
  disabled (https://developer.whoop.com/docs/developing/app-approval).

### What the WHOOP API Terms changed

Source: https://developer.whoop.com/api-terms-of-use/

| Clause | Says | What we did |
|---|---|---|
| 4.2.2 | No permanent copies, no cached copy past the cache header | Rolling 30 days. Aged events leave the phone (`rolling`), unlike other mirrors |
| 4.2.1 | No exposure to third parties without explicit opt in | A consent alert before sign in names what Skeypr AI can read. Assistants never get it |
| 2.3 | No disclosure to third parties except as the Terms allow | Same. Open question below |
| 4.2.3 | No use to create, develop, test, train, fine-tune or improve any LLM or AI model, application or system | No training. Open question below |
| 2.4 | Encrypted in transit and at rest; report incidents to WHOOP within 48 hours | HTTPS. At rest it is iOS file protection only. Open question below |
| 2.5 | No WHOOP Data in ads | Never use a real member's data in marketing |
| 3.1.10, 3.1.11 | No medical device, no medical or professional advice | Times only, no advice. The AI must not coach on health from it |

Open questions, for a person to decide or a lawyer to read:

1. **Skeypr AI reading WHOOP titles and times.** Allowed by the brief under the
   existing gate, plus the new consent alert. The Terms' words "application, or
   system" in 4.2.3 are wide, and 2.3 has no subprocessor language. If that reading
   is wrong, skip `isHealthEvent` events in `get_schedule` in `src/ai/useAgent.ts`
   and change one paragraph of the policy.
2. **Cache header.** Whether WHOOP sends one on these routes is unknown until a real
   call. A `no-store` would conflict with mirroring at all.
3. **Encrypted at rest.** Events sit in AsyncStorage like every calendar, protected
   by iOS, not by Skeypr. They also ride in iPhone backups.

## Garmin: nothing built

Official pages read:
https://developer.garmin.com/gc-developer-program/overview/ and
https://developer.garmin.com/gc-developer-program/enterprise/health-api/

The API spec is gated. The page offers "REQUEST NOW" and "After approval, you will
have access to an evaluation environment". So no endpoint, field or OAuth detail is
written here, and no code was guessed.

Delivery, from Garmin's own page:

| Tier | For | Delivery |
|---|---|---|
| Personal | Your own data only | Pull only |
| Starter (Business) | Apps, limited users, no history | Push only |
| Enterprise (Business) | Unlimited users, history, support | Push or Ping/Pull |

Fees: Garmin's pages state none. The 1,000 user limit, the $1,000 entry fee and
per user billing from April 1, 2027 come only from press
(https://idevice.com/garmin-reopens-its-connect-api-with-free-personal-keys-and-a-fee-for-big-apps).

### Why Starter cannot be a pass through

Push means Garmin's servers call ours with the health data when a watch syncs. The
phone is usually asleep, so the relay would have to hold the data until the phone
picks it up. That is storage on the relay, however brief.

- **Starter, push:** closest honest design is a Durable Object that encrypts each
  push to the phone's public key on arrival, keeps ciphertext only, deletes it on
  pickup or after a short expiry. The relay still sees plaintext in memory for a
  moment, and the policy line "never stored on Skeypr's server" stops being true.
- **Enterprise, ping/pull:** this could be a real pass through. Garmin pings with no
  health data, the relay wakes the phone, the phone pulls. The details are behind
  the gate, and it is the paid tier.
- **Personal:** own data only, so it cannot serve customers.

## Apple Health: built, beta only

Eli's ruling, 2026-11-02: follow Apple's rules exactly, the data stays on the phone,
AI agents never see it. This replaced the first plan, which mirrored into the event
store.

- Code: `src/services/appleHealth.ts`, `src/state/AppleHealthContext.tsx`, the switch
  in `src/screens/CalendarFeedsPanel.tsx`. Key `health` in `EARLY_FEATURES`.
- Library: `@kingstinct/react-native-healthkit` 16.2.0 with
  `react-native-nitro-modules` 0.37.1, both pinned exact. Chosen because it was
  released 2026-10-12, ships an Expo config plugin, and its peer range covers our
  React and React Native. `react-native-health` last published 2024-10-15.
  `expo-health` on npm is a 0.0.0 placeholder.
- `ios/` is hand kept (`expo prebuild` is never run), so the plist key and the
  entitlement are edited by hand and kept in step with `app.json`.
- Apple Health is the store. Each read is live, the last 30 days, in the foreground,
  and the result is React state. Close the app and it is gone.
- **The lock decision (2026-11-02).** The calendar shows sleep and workout blocks when
  the Connect switch is on, with no PIN: those are times the person chose to put on
  their calendar. Everything further sits behind the Vault PIN: the day list, durations,
  resting heart rate, heart rate variability, steps and active energy. Those are read
  only while the Vault is open, live, and dropped on lock.
- Detail types are asked for on their own switch inside the Vault, never at the first
  switch. Shown beside that day's calendar, never interpreted: no score, trend, advice
  or cause. Guideline 1.4.1 and the Apple Health rule below hold it there.
- Shown on the day, week and month views. Not in the docked lists, and a tap opens
  nothing, because the detail screen edits stored events and sends titles to the
  translator.
- Titles come from a closed list of our own translated words, chosen by workout type
  number. A source app's free text is never read.
- A night arrives as many stage samples per source. They merge per source (gap up to
  90 minutes), under 3 hours is a nap, and the longest record wins across sources.
- Direct WHOOP and Apple Health on the same night: the WHOOP event shows and the
  Apple Health copy is dropped at display (half or more covered). It returns on its
  own if WHOOP is disconnected.
- Store and device lanes delete the HealthKit entitlement for the archive and put it
  back (`scripts/release.sh`), so the App Store binary claims nothing the build
  does not show.

### What each vendor writes

| Vendor | Sleep | Workouts | Source |
|---|---|---|---|
| WHOOP | Yes, logs sleep sessions | Yes, auto detected activities | Official, read 2026-11-02: https://support.whoop.com/s/article/Apple-Health-Integration |
| Oura | Yes, with times and stages | Yes, including auto detected | Official: https://support.ouraring.com/hc/en-us/articles/360025438734 |
| Apple Watch | Not looked up | Not looked up | Stored in Apple Health natively. No vendor page read |
| Garmin | NOT CONFIRMED | NOT CONFIRMED | No official Garmin page found. support.garmin.com answered 403 to a fetch. Only forum posts and third party guides say sleep and workouts sync, and that it needs turning on in Garmin Connect |

WHOOP says workouts can double in Apple Health when another source writes them too.
`oneOfEach` handles that case. How any of these sources split a real night into
samples is unmeasured until a device reads one.

### Apple's rules against this design

Read 2026-11-02 from Apple's documentation JSON (the HTML pages render empty to a
fetch): Protecting user privacy, Authorizing access to health data, Setting up
HealthKit, the HIG HealthKit page, App Review Guidelines 2.5.1, 5.1.2(i), 5.1.3, and
Developer Program License Agreement 3.3.3(H). All of Apple's pages read.

| Rule | Source | How Skeypr meets it |
|---|---|---|
| Health or fitness purposes only, clear in marketing text and UI | License 3.3.3(H), Protecting user privacy | Own sleep and workouts on your own calendar. Named in the switch, the purpose string and the description line in `docs/app-store-metadata.md` |
| Integrate with the Health app, state it in the description | 2.5.1 | Same line. It ships when the feature leaves `EARLY_FEATURES` |
| No advertising, marketing or data mining use | 5.1.3(i), 3.3.3(H) | Skeypr has no ads or analytics, and the data never leaves memory |
| No third party without express consent, and then only one providing a health or fitness service | 3.3.3(H), Protecting user privacy | No third party, ever. Anthropic is not a health service, so a consent alert would not cure it. That is why AI is excluded outright, not by default |
| Explicit permission before third party AI | 5.1.2(i) | Nothing to ask: `src/services/__tests__/appleHealth.test.ts` fails if an AI file can reach the data |
| Disclose the specific health data | 5.1.3(i) | Policy section and purpose string name sleep and workout times |
| Accuracy claims need disclosed methods, remind people to see a doctor | 1.4.1 | Skeypr claims nothing and measures nothing: it repeats what Apple Health holds. The Vault note says it is not medical advice and to check with a doctor |
| Not in iCloud | 5.1.3(ii) | Not in AsyncStorage, which rides iCloud backups. No copy exists. The on switch and an accepted sleep window sit in the Keychain, this device only |
| Never write false data | 5.1.3(ii) | Writes nothing. `toRead` only, no write purpose string |
| Must have a purpose string or the app crashes | Protecting user privacy | `NSHealthShareUsageDescription` in `Info.plist` and `app.json`, naming exactly what is read |
| Privacy policy required, stating how data is used | Protecting user privacy, HIG | `docs/PRIVACY-POLICY.md` section on Apple Health |
| Reading denied looks like no data | Authorizing access | Empty is a normal state with a plain note. Nothing depends on it |
| A person may grant only a recent window | Authorizing access | We query 30 days and take what comes. Old nights are never treated as missing |
| Ask when it is needed, not at launch | Authorizing access, HIG | Only when the person turns the switch on. Sleep and workouts only |
| No custom screen that copies the permission sheet | HIG | No alert before the iOS sheet, a short note beside the switch |
| Manage sharing through system settings only | HIG | One on or off switch for showing it. What may be read is left to iOS, and the note says where |
| Say Apple Health, never HealthKit, in UI and marketing | HIG Editorial | English says Apple Health. Spanish says app Salud, the name on a Spanish iPhone. Confirm that on a device |
| Check availability before any other call | Setting up HealthKit | `healthAvailable()` first. False hides the switch |
| Do not make HealthKit a required device capability if the app works without it | Setting up HealthKit | `healthkit` is not in `UIRequiredDeviceCapabilities` |
| The store is encrypted while locked, so background reads can fail | Protecting user privacy | Foreground reads only, no background delivery entitlement, a failed read keeps the screen as it was |

### Never reaches

Firestore, the relay, `agentTurn` or any AI context, connected assistants, data
export, notifications, widgets, analytics, the translator. Skeypr sends no screenshots
to any service (no capture code in `src/`). The doors check `isAppleHealthEvent` as a
second lock, and the test holds the list of files allowed to import this code.

Two limits worth knowing. Keychain items can survive deleting the app on iOS, so the
on switch and an accepted window may return on a reinstall. iOS also keeps its own
app switcher snapshot of the screen, which we do not control.

### What direct WHOOP breaks in this standard

WHOOP stays parked. It is not HealthKit, so 3.3.3(H) does not apply, but 5.1.3 and
5.1.2 do. If it is ever unparked it needs:

1. **AsyncStorage.** Its events sit in `skeypr_events`, which rides iCloud backups.
   5.1.3(ii) bars personal health information in iCloud.
2. **Skeypr AI reads it.** `get_schedule` sends WHOOP titles and times to Anthropic
   behind a consent alert. That passes 5.1.2(i) as written, but it conflicts with
   the ruling that AI never sees health data.
3. **The translator.** WHOOP titles pass through `tx` and `UserString`, which go to
   Anthropic while Skeypr AI is on.
4. **Android widget.** It reads `skeypr_events` directly, so WHOOP titles can show.
5. **App Privacy label.** Items 2 and 3 are what make it collected data. Apple Health
   needs no label change.

## Garmin through Apple Health

Read Garmin data through Apple Health, not the Garmin API: no relay, no push, no
license, no tier, no fee. Whether it delivers is unconfirmed (table above). Test on a
real watch.

## Access needed for the Garmin API, only if HealthKit is rejected

Starter request form:
https://www.garmin.com/en-US/forms/StarterGarminConnectDeveloperAccess/
Then read the gated spec and revisit this file before writing any code.
