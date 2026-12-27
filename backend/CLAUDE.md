# CLAUDE.md — Agent Instructions

## Rules (token-efficiency)
- No idle polling/wait-loops or timer-retry spam.
- Run commands once synchronously, report real output.
- Don't reread AGENTS.md/PROGRESS.md/ARCHITECTURE.md unless a fact is genuinely missing.
- Check existing project state before redoing work.
- Don't reprint full files or full logs — only diffs and relevant errors.
- Same cache-type build error twice → clear cache once, rebuild, don't blind-retry.
- One phase per session. Don't mix phases in one long session.
- Build MVP first per phase, don't front-load every edge case.

## Before starting any phase
1. Read `PROGRESS.md` to see what's done.
2. Read `ARCHITECTURE.md` for the relevant component only.
3. Confirm scope with `TODO.md` for that phase.

## After finishing a phase
- Update `PROGRESS.md` and `CHANGELOG.md`.
- Leave a short wrap-up note (what's done, what's next) before context runs out.

## Honesty rules (added 2026-10-10)
- Say "verified" only if raw command output is pasted. Code-read is not a run.
- Mark anything not run as NOT OBSERVED. Never fill gaps with guesses.
- Never write placeholder or fake data into reports as if the pipeline produced it.
- Diffs must come from real git diff output. Never hand-format a diff.
- Do not add API fields, params or features not in API.md / DATABASE.md / PRODUCT_SPEC.md.
- Never say "acknowledged" for an edit. Edit the file and show line count + Select-String proof.
- "broken: none" is not proof. List what was NOT checked.
