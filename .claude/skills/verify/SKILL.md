---
name: verify
description: "Prove a Skeypr change works before calling it done. Runs the app's unit and screen tests, the relay's tests and type check, and on a Mac the simulator run that drives the app and leaves screenshots. Use after any change in app/ or relay/, before a commit or a pull request, and when someone asks if it works."
---

# Verify a Skeypr change

Pick the checks that match what changed. Report each one as passed, failed or not run, with the reason. "Not run" is an honest answer. "Should work" is not.

## The app changed (`app/`)

1. `cd app && npm test`. Unit tests and the render of every screen.
2. `npm run lint`
3. A screen, a flow or a layout changed: the simulator run, Mac only. It needs Xcode, a JDK and Maestro.
   - `npm run e2e` builds, installs, seeds a day and drives every flow.
   - `npm run e2e:fast` does the same with the last build.
   - Open the screenshots it leaves and look at them. A green run with a wrong screen is a failure.

Read `app/docs/testing.md` before adding or changing a flow, and before you believe a run where every flow failed at once: it lists the failures that come from the clock or the test driver.

## The server changed (`relay/`)

1. `cd relay && npm test`
2. `npm run typecheck`
3. Anything in `src/connect`, `src/mcp`, `src/oauth` or approvals: name the test that proves an assistant still cannot act without the owner. If there is none, write it.

`npm run connector:live` and `npm run control:live` talk to real services with a real account. Run them only when a person asks.

## Rules

- On Windows, Linux or in a cloud session the simulator run cannot happen. Say so. A change to a screen is not verified by unit tests alone.
- Prove a new test can fail: break the code, see it go red, put it back.
- This skill never deploys, never uploads a build and never touches the App Store.
