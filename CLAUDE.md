# Skeypr: instructions for AI assistants

Skeypr is a calendar and goal planner for iPhone. This repository is public and open source under Apache 2.0, so write every file, commit and comment for the world to read.

## Where things are

| Folder | What it is |
|---|---|
| `app/` | The iPhone app: Expo and React Native, TypeScript. Screens in `app/src/app`, tests in `app/src/__tests__` and `app/src/__redteam__` |
| `relay/` | The server: a Cloudflare Worker for accounts, sync, the managed AI, billing and connected assistants. The connector is in `relay/src/connect` and `relay/src/mcp` |
| `site/` | The built website files |

Read first: `docs/PRODUCT.md` for what to build, `docs/DESIGN.md` for how it looks and behaves, `docs/SECURITY.md` for what we protect. `CONTRIBUTING.md` and `ROADMAP.md` apply to assistants too.

## Two rules that do not bend

- **The AI asks first.** No change may let an assistant write to a calendar, a contact or a goal without the owner confirming it.
- **No claim ahead of the code.** Docs and copy describe what is built. Plans go in `ROADMAP.md`.

## Working here

- One change per branch, small, by pull request. Never push to `main` and never force a push.
- Prove a change with the `verify` skill (`.claude/skills/verify/SKILL.md`) and report what was run and what was not.
- Add a test when behavior changes. `app/docs/testing.md` explains the three layers.
- Three more skills help with the work itself: `tdd` for a test first change, `diagnosing-bugs` for a hard bug, and `grill-with-docs` when a person wants a plan questioned before it is built. They are copies from another project. `.claude/skills/THIRD-PARTY-SKILLS.md` says where they come from and how they fit here.
- Never commit a key, a token, a real person's data or an internal note. Server keys are Worker secrets. App settings go in `app/.env`, which stays out of git.
- Do not run `relay/deploy.sh` without `--dry-run`, `app/scripts/release.sh` or anything else that ships. A person does that.
- `app/PRIVACY.md` is historical. `app/docs/PRIVACY-POLICY.md` says what is true now.
- In text: short, plain sentences, no dashes as punctuation, no emojis.
