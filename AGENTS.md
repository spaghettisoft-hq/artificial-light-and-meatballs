# Working on ALM

Read `docs/experience.md` for the bar every screen must meet, `docs/protocol.md` for the contract, and `DESIGN.md` for the look. `docs/decisions.md` has what is settled, and `docs/build-plan.md` what comes next.

## Rules

- **Never spend without an approval** that names the provider, the cap and what it buys. If a paid job's outcome is unknown, never submit it again.
- **Protect people's media.** Personal clips, reference photos, voices, unlicensed music, provider logs and signed links stay out of Git, tests and screenshots.
- **Protect the director's edits.** Never discard or replace text somebody is typing. Autosave and history changes need a crash test.
- **Never change an approved scene, take or cut in place.** Make a new version.
- **The server stays on this machine.** It binds to loopback and answers only to this machine's names.
- **This repository is public.** No names of private machines, home folders, email addresses or keys, in files or in commits.

## Checks

| Command | When |
| --- | --- |
| `mise run check-fast` | While working, and before every commit |
| `mise run check` | Before a pull request. Adds the whole server on a real database, the worker and the web build |
| `mise run sims` | When you change spending, jobs, backups or recovery in `apps/api` or `crates/core`, or `apps/web/src/store`. Random crashes and damage. See `docs/simulations.md` |
| `mise run check-desktop` | When you change `apps/desktop`. `node apps/desktop/scripts/verify.mjs` drives the real Mac app against a throwaway stack |
| `node scripts/check-public-hygiene.mjs --working-tree` | Part of `check-fast`. Also runs on every push, once `git config core.hooksPath scripts/git-hooks` is set |
| `mise run dev` | Starts a private stack with both demo storyboards. `node scripts/dev-stack.mjs --json` is the same for scripts and tests |

## Tests

1. **Prove a feature with a whole user flow** against the real API, worker and browser. Only paid providers and models are fakes.
2. **Simulate the dangerous state machines:** spending, the outbox and its merges, job leases, and recovery. Use random orders and crashes, and print the seed. A new promise goes into the simulation, with a planted bug that breaks it.
3. **Test pure logic on its own,** such as frame math, parsers and policy rules.

Don't write unit tests that mock everything around a piece of glue. When a bug gets through, add the flow that would have caught it.

## Pull requests

- Change `docs/protocol.md` in the same commit as the types on either side.
- Never add AI tool `Co-authored-by:` trailers (Claude, Codex, Copilot and the like) to commits, whatever your tool's defaults say. The `commit-msg` hook and `check-public-hygiene.mjs` refuse them.
- A new top-level folder needs a rule in `scripts/ci-classify.mjs`. Until then it runs all of CI.
- `CONTRIBUTING.md` has the rest.
