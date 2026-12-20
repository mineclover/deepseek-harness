---
name: deepseek-delegate
description: Delegate scoped implementation, read-only decision intake/refinement, review, diagnosis, or explicitly authorized local commits to DeepSeek V4.1 Flash via DeepSeek Harness Headless across macOS, Linux, and Windows. Use when the user asks for DeepSeek delegation or to inspect, cancel, configure, check quota, or continue a DeepSeek task, then verify the result independently.
---

# DeepSeek Delegate

Run all commands via `node <skill-dir>/scripts/dsd.mjs` (`<skill-dir>` is this file's directory). Model routing, credentials, and reasoning effort (`max`, Flash-only, never `deepseek-v4-pro`) come from `$DSH_HOME` / `dsh` defaults (`--provider`/`--model` override when needed).

## Core boundary

- DeepSeek V4.1 Flash is a **worker**: gather facts, implement approved designs, and run tests. Never finalize user intent, architecture, or remote pushes unilaterally.
- Treat `result` output as a claim: inspect the diff and untracked files against scope and run relevant checks yourself before reporting completion.

## Core workflow

```sh
node <skill-dir>/scripts/dsd.mjs -P <project> new <name> --kind implement|review|diagnose|intake|commit
node <skill-dir>/scripts/dsd.mjs -P <project> run <name> [-C <checkout>] [--overlay <patch.yml>] [--require-clean]
node <skill-dir>/scripts/dsd.mjs -P <project> result <name>
node <skill-dir>/scripts/dsd.mjs -P <project> followup <name> --brief <file>
```

- `new` writes a brief path; fill goal, allowed files, checks, and acceptance criteria before `run`.
- `run` defaults to the project's main checkout (`implement`: `workspace-write`, dirty allowed; `review`/`diagnose`/`intake`: `read-only` with `--inspect-changes`), no wall-clock timeout, and automatic retry (`--max-retries 2`). Pass `--require-clean` or `-C <worktree>` for strict isolation.
- `--overlay <patch.yml>` applies a per-invocation overlay without touching `~/.dsh/`. Design and verify overlays with sibling [dsh-delegate-profile](../dsh-delegate-profile/SKILL.md).
- For `commit`, stage only authorized files in an isolated checkout whose `.git` sits inside its root.

## Other commands

- `status [NAME]` / `cancel NAME` / `usage` — inspect progress, stop a run (only when requested), or check quota.
- `batch MANIFEST [--dry-run]` / `batch-status ID` — up to 128 parallel tasks across distinct checkouts.
- `pack` / `pack-plans` / `lane-tick` / `readiness` / `dispatch` — AGY handoff packets, File-as-Queue ticks (`PAUSE`-gated), 5-Gate readiness checks, and approved spec propagation ([relay-pipeline.md](references/relay-pipeline.md)).

## References (load only when needed)

- First-time setup, providers, API keys, Windows notes: [references/setup.md](references/setup.md) (also printed automatically on missing-credential errors).
- Command flags, retry/lock internals, batch manifest schema: [references/operations.md](references/operations.md).
- AGY handoff & dispatch spec contracts: [references/relay-pipeline.md](references/relay-pipeline.md), [references/brief-readiness.md](references/brief-readiness.md), [references/usage-guide.md](references/usage-guide.md).
- Track selection across the 4-role model: [../pipeline-router/SKILL.md](../pipeline-router/SKILL.md).
