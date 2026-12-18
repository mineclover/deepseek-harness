---
name: deepseek-delegate
description: Delegate a scoped implementation, read-only review or diagnosis, or explicitly authorized local commit to DeepSeek Harness Headless across macOS, Linux, and Windows. Use when the user asks for DeepSeek delegation or to inspect, cancel, configure, or continue a DeepSeek task, then verify the result independently.
---

# DeepSeek Delegate

Use `/deepseek-delegate <task>` (Antigravity, Claude Code) or `$deepseek-delegate <task>` (Codex) when the user wants DeepSeek Harness Headless to do the work.

Resolve `<skill-dir>` from the directory containing this `SKILL.md` file. All commands run with Node.js (`node <skill-dir>/scripts/dsd.mjs ...`) on macOS, Linux, and Windows without POSIX-only shell wrappers.

By default, tasks route through `amr-link` (`https://amr-link.open-design.ai/v1`, `openai-completions` with DeepSeek thinking compatibility) using `deepseek-v4.1-flash-1214` and `AMR_LINK_API_KEY`. OpenCode Go (`opencode-go/deepseek-v4.1-flash`, `OPENCODE_API_KEY`) remains co-installed and selectable via `--provider opencode-go` or `DSD_PROVIDER=opencode-go`. Launching a task uses the selected provider's quota.

## First-time host setup (macOS, Linux, Windows)

To configure DeepSeek Harness (`$DSH_HOME` / `~/.dsh`) directly for `amr-link` + `opencode-go` without third-party proxy tools, and optionally mount this skill into Antigravity (`~/.agents/skills` and `~/.gemini/config/skills`):

```sh
node <skill-dir>/scripts/setup-dsh.mjs --mount-agy
```

Store `AMR_LINK_API_KEY` (and optionally `OPENCODE_API_KEY`) in `$DSH_HOME/.env`, `$DSH_HOME/.credentials.yaml`, or the launch environment. See [operations.md](references/operations.md#host-setup-and-providers) for Windows details.

## Lifecycle

1. Resolve the requested project and checkout. Use the current Git checkout when it is the clear target. Prepare a dedicated Git checkout or worktree for an independent implementation and isolate concurrent changes. Respect the checkout's Git policy.
2. Pick a task name and kind. Run `node <skill-dir>/scripts/dsd.mjs -P PROJECT new NAME --kind KIND [--provider amr-link|opencode-go] [--model MODEL]`. Fill the returned brief with the goal, allowed files, exact checks, and acceptance criteria. Keep credentials and unnecessary conversation history out of the brief.
3. Run `node <skill-dir>/scripts/dsd.mjs -P PROJECT run NAME -C CHECKOUT` and wait for the process to exit. The checkout is the worker's cwd. `implement` uses `workspace-write`, and `review` and `diagnose` use `read-only`.
4. Run `node <skill-dir>/scripts/dsd.mjs -P PROJECT result NAME` for a bounded worker report and receipt summary. Treat the report as a claim. Compare the diff and untracked files with the authorized scope, then run the relevant checks yourself before reporting completion.
5. For a focused revision, use `node <skill-dir>/scripts/dsd.mjs -P PROJECT followup NAME --brief FILE`. It reuses the recorded session, checkout, profile, provider, and permission mode. Keep the prior attempt's evidence.

For command details, provider routing, Windows setup, task storage, and diagnostics, read [operations.md](references/operations.md).

## Parallel batches

Use `node <skill-dir>/scripts/dsd.mjs batch MANIFEST --dry-run` to review the task graph, then run `node <skill-dir>/scripts/dsd.mjs batch MANIFEST` to dispatch it. A batch accepts up to 128 tasks and runs up to eight DeepSeek Headless attempts at once. Use a distinct checkout for each task. Each dependency needs a completed attempt and a passing gate when configured. For implementation tasks with a gate, `recovery` can run read-only diagnosis, repair in the implementation session, and read-only reevaluation with the same gate. Inspect live queue state with `batch-status ID` and verify the recorded receipts and results. See the [batch manifest and failure behavior](references/operations.md#parallel-batches).

## Local commit requested by the user

Review and stage only the authorized files. Use `new NAME --kind commit` and ask for one commit of the existing staged snapshot. Pass an isolated checkout whose Git directory is inside its root. The runner verifies the exact committed tree, expected parent, and clean worktree. Keep remote publishing with the supervisor unless the user authorizes it. Report the verified commit hash and changed paths.

## Status and cancellation

Use `status [NAME]` on demand and `cancel NAME` to request a stop. Wait for the active run to exit before starting a follow-up. A cancelled or failed task can leave file edits or a local commit, so inspect the checkout before further mutation.
