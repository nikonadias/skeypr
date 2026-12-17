# Testing Skeypr

Three layers, cheapest first. Run the first two on every change; the third
before you ship a build.

| Layer | Command | Time | Catches |
|---|---|---|---|
| Unit | `npm test` | ~2s | Pure logic: geometry, parsing, recurrence, weather buckets |
| Screen render | `npm test` (same run) | ~1s | A screen that throws on mount — blank-screen bugs |
| End-to-end | `npm run e2e` | ~90s | What a person actually sees: layout, contrast, dead ends |

---

## Layer 2 — screen render

`src/__tests__/screens.render.test.tsx` mounts **every screen inside the real
provider tree** from `_layout.tsx`, with native modules mocked at the boundary
only. Everything above them — contexts, geometry, layout — is the real code.

This exists because deleting features breaks screens silently. `tsc` catches a
missing import; it does not catch a hook reading a context field that a refactor
removed, which throws at mount and shows the user a blank screen.

It is verified to fail: injecting `void (undefined as unknown as {x:string}).x`
into `you.tsx` turns that case red. If you change the harness, re-do that check
— a smoke test that cannot fail is worse than none, because it reads as safety.

Routes that only redirect (`events`, `habits`, `sessions`) are asserted to render
`null`; their real UI is tested through the panels they point at.

## Layer 3 — end-to-end on a simulator

```bash
npm run e2e         # build, install, seed, run every flow
npm run e2e:fast    # skip the build, reuse the last one
```

`scripts/e2e.sh` boots a simulator, builds Release, installs, seeds a realistic
day, and drives the app with [Maestro](https://maestro.mobile.dev). It prints
where the screenshots landed (`~/.maestro/tests/<timestamp>/`) — **look at them**;
that is the point of this layer.

### Seeding

`scripts/seed-simulator.mjs <udid>` writes straight into the app's AsyncStorage
backing file: a username past the signup gate, three elements, eight events,
reminders, habits, contacts and a journal entry.

An empty app hides almost everything that can break. The seeded day deliberately
puts three events across 9–11am so the day pyramid's lateral lane packing is
actually exercised, and uses both ends of the palette so label contrast is too.

Seed **after** install — a fresh install replaces the container's contents.

### Flows

- `01-calendar-modes.yaml` — the four calendar modes (W/D/M/L)
- `02-utilities.yaml` — every Utilities card opens; also asserts that copy for
  removed features (`weekly debrief`, `on-device AI`, `Skeypr Desk`,
  `Sales Tools`) is **not** on screen
- `03-add-capture.yaml` — type a sentence in the Add tab, let the deterministic
  parser structure it, save, and confirm it reaches the calendar. This is the
  path the on-device model used to assist, so it is what proves the Add tab
  still works without one
- `04-add-event-by-hour.yaml` — tap an hour on the day pyramid. An hour still
  ahead opens the add sheet prefilled to it; a past hour asks what happened.
  Both branches, because the routing between them is easy to invert

### Writing selectors

RN merges a `Pressable` card and its children into **one** accessibility
element, so a card showing "Ramble" is really the node
`"Ramble, Speak your mind"`. Exact matches fail;
use `.*Ramble.*`. To see what is actually queryable:

```bash
maestro --device <udid> hierarchy
```

Each modal names its own dismiss ("Back" on Ramble, "Done" elsewhere, and the
add-event sheet only its backdrop), so flows try both as `optional: true` rather
than hard-coding one per screen.

Native pickers expose as `"Time Picker"` with **no value**, so a prefilled time
cannot be asserted on the sheet. Check it by its consequence instead — create the
event and match the row it produces (`.*Laundry.*9:00.*PM.*`).

Prefer `extendedWaitUntil` over `assertVisible` right after a transition; a bare
assert races the sheet sliding out and the list fading in.

## First-time setup

```bash
brew install openjdk                              # Maestro is a JVM tool;
                                                   # macOS ships only a java stub
curl -Ls https://get.maestro.mobile.dev | bash    # installs to ~/.maestro
```

`scripts/e2e.sh` finds the Homebrew JDK itself, so no shell config is needed.

## What this layer found

Worth recording, because none of it was reachable from unit tests:

- **Event labels were illegible on dark bars.** The ink was hardcoded dark teal,
  which vanished on Elements navy `#191970` and racing green `#004225`. Now
  chosen by contrast ratio, with a regression test asserting AA-large against
  every palette colour.
- **The live clock sat on top of the first event card.** The day pyramid was a
  hardcoded 500pt; where the header and dock did not leave that much, flex shrank
  the *dock* and ate the padding it reserves for the floating controls. The
  pyramid now sizes to its measured slot.
- **Stale copy advertised removed features.** The Ramble card still read
  "Journal + weekly debrief · on-device AI" after both were cut. Flow 02 now
  asserts that phrasing never comes back.
- **The add-event sheet was unreachable by VoiceOver.** Its container `Pressable`
  merged every control into one element, read aloud as
  "New, Event, Reminder, Title, Event Title, …" with no way to reach the title
  field or the create button. `accessible={false}` on the tap-swallowing wrapper
  restores them — which is also what made the sheet testable.

## Flow failures that are the CLOCK, not the app

Two of the four Maestro flows have been unrunnable on particular days, both for
the same underlying reason: a flow that names a relative time inherits whatever
the calendar does with it.

- **`03-add-capture` failed every Saturday** (found 2026-09-12). It typed
  "Coffee with Marcus on friday at 4pm" and then asserted the event was visible
  in the list view. The list shows exactly ONE week, Sunday→Saturday, and a
  weekday name can only resolve FORWARD — so run on a Saturday, "friday" is next
  Friday, lands in next week, and the assertion fails against a completely
  correct app. Fixed by typing "today at 4pm": an event keeps the hour it was
  given even once that hour has passed, so it is always inside the current week.
- **`04-add-event-by-hour` fails between midnight and 3 AM.** It taps the 2–3 AM
  row expecting the past-hour "What happened this hour?" branch, but
  `hourHasPassed` counts the hour in progress as live, by design. Still open; the
  flow needs an hour that is past regardless of clock time (navigate to a
  previous day).

**The XCUITest driver also dies at random**, which looks much worse than it is:
the first flow fails partway and the remaining three fail in ~200ms each, giving
a "4/4 Flows Failed" that is one harness fault, not four app faults. The tell is
in `~/.maestro/tests/<run>/maestro.log` — `Crash detection: crashFile=none,
totalForBundle=0` next to `java.net.ConnectException: Failed to connect to
127.0.0.1:<port>`. The app never crashed. Shut the simulator down, boot it fresh,
and re-run before believing a sweep.
