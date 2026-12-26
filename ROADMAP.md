# Skeypr roadmap

What is built, what is next and what is still only a design. If a line is not under "Built", it does not exist yet.

## Built

- The week as a heptagon and the day as a shape, on iPhone.
- Capture by typing or speaking: events, reminders, tasks, contacts.
- Goals broken into small dated steps and placed in open time, inside the app.
- Connected assistants: an outside AI can read your week and suggest changes. Nothing changes until you confirm it.
- Your own AI keys, kept in the iPhone keychain.
- The server (relay) for accounts, sync and connected assistants.

## Next, help wanted

| Work | Why | Size |
|---|---|---|
| Goals for connected assistants: list, suggest a goal, suggest steps, suggest a time, review progress | An outside AI can carry someone from a goal to steps on their real week, with the same approval step | Medium |
| Demo mode: run the app with sample data and no Firebase project | New contributors can run it in minutes | Medium |
| Tests on every pull request | Reviews get faster and safer | Small |
| VoiceOver labels for the heptagon week | The shape has to work for everyone | Small |
| Vault: limit PIN attempts | Listed as missing in `app/docs/vault.md` | Small |

## Proof of Time, in slices

Proof of Time is a design in the whitepaper. None of it is built. These slices are the order we plan to build it, each one true by itself.

1. Signed time blocks: the phone signs a calendar block with its device key.
2. Disclosure export: the owner chooses which blocks to share and how much of each.
3. Open verifier: a small public tool that checks an exported block.
4. Public timestamp: one daily hash, so anyone can check a record existed on a date.
5. Two device presence pilot with one partner and a red team.
6. On chain commitments, after measured cost and legal review.

Slices 1 to 4 prove a record existed and was not edited. They do not prove where someone was. Presence starts at slice 5.

## Later

- The calendar as one 3D form: the week from above, the day when tilted, past weeks from the side.
- Android.

## How to pick something up

Comment on the issue so nobody doubles the work, then open a draft pull request early.
