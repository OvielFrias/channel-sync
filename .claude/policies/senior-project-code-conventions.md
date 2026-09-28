---
id: senior-project-code-conventions
title: Concise, purposeful code + branch/PR git workflow
when: always
on: [SessionStart]
enforcement: hard
version: 1
created: 2026-09-28
updated: 2026-09-28
source: manual
public: false
---

## Rule

**Code quality**

- Every piece of code written in this repo must be concise and serve a clear purpose. No speculative abstractions, no unused scaffolding, no copy-pasted boilerplate left "just in case." If a function, file, or dependency isn't earning its place, don't add it — or remove it.

**Git workflow**

1. Run `git pull` (on the relevant branch, typically `main`) before starting any new code work, so changes build on the latest state rather than a stale local copy.
2. Never commit directly to `main`. Each feature, fix, or piece of work gets its own branch, named for what it does (e.g. `feature/dashboard-cards`, `fix/auth-token-refresh`).
3. Open a pull request for every branch before it merges into `main`. No direct pushes to `main` — changes land through review, even on a small team.
4. Keep `.gitignore` current. Local-only files — `node_modules/`, build output (`dist/`, `build/`), `.env` and other secrets, databases (`*.db`, `*.db-journal`), editor/OS cruft (`.DS_Store`, `.vscode/`, `.idea/`) — must never be pushed. When a new tool or dependency introduces its own local artifacts, add them to `.gitignore` in the same change that introduces the tool.

## Rationale

This is a small student team shipping a real senior-project deliverable. Branch-per-feature plus PRs keeps everyone's work reviewable and `main` always in a working state; a `git pull` habit before starting work avoids silent merge conflicts later; and disciplined `.gitignore` hygiene keeps the repo's history free of machine-local junk (dependency trees, build artifacts, secrets) that bloats the repo and can leak credentials.
