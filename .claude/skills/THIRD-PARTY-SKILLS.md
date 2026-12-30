# Skills from other projects

Five skill folders here are copies from Matt Pocock's skills repository (github.com/mattpocock/skills), MIT license. The license text is in `LICENSE-mattpocock-skills`.

They are unchanged copies taken at commit `a4351dd7ce7ab86cc94a183efb05abaccbae2470` (2026-12-27, plugin version 1.3.2). Every file was read in full before it went in. The commit is recorded so that an update is a diff and not a surprise.

| Skill | What it is | Path in the source |
|---|---|---|
| `tdd` | Test first changes: one failing test, the least code that passes it, repeat | `skills/engineering/tdd` |
| `diagnosing-bugs` | A loop for hard bugs: build a check that goes red on the bug, shrink it, then fix | `skills/engineering/diagnosing-bugs` |
| `grill-with-docs` | An interview that questions a plan before it is built. It runs the two skills below | `skills/engineering/grill-with-docs` |
| `grilling` | The interview itself, one round of questions at a time | `skills/productivity/grilling` |
| `domain-modeling` | Keeps a glossary and short decision records as the plan settles | `skills/engineering/domain-modeling` |

## How they fit Skeypr

- `CLAUDE.md` outranks anything in these files. The `grilling` skill marks its questions with emojis. Here, write the questions in plain text.
- The app's tests run with jest in `app/` and the relay's with vitest in `relay/`. The `verify` skill stays the proof that a change works.
- `tdd` names two skills that are not in this repository, `codebase-design` and `code-review`. Skip the first. For the second, use the review your tool has.
- `domain-modeling` creates `GLOSSARY.md` at the root and `docs/adr/` the first time one is needed. Neither exists yet. This repository is public, so write both for the world to read.
- `grill-with-docs` runs only when a person asks for it.
- `diagnosing-bugs` ships a script template for steps a person must do by hand. Nothing runs it on its own.

## Updating

Copy the folder again from a newer commit, read the diff, and change the commit named above.
