---
name: deepseek-delegate
description: Delegate scoped implementation, read-only decision intake/refinement, review, diagnosis, or explicitly authorized local commits to DeepSeek V4.1 Flash via DeepSeek Harness Headless across macOS, Linux, and Windows. Use when the user asks for DeepSeek delegation or to inspect, cancel, configure, check quota, or continue a DeepSeek task, then verify the result independently.
---

# DeepSeek Delegate

Use `/deepseek-delegate <task>` (Antigravity, Claude Code) or `$deepseek-delegate <task>` (Codex) when the user wants DeepSeek Harness Headless to do the work.

Resolve `<skill-dir>` from the directory containing this `SKILL.md` file. All commands run with Node.js (`node <skill-dir>/scripts/dsd.mjs ...`) on macOS, Linux, and Windows without POSIX-only shell wrappers.

By default, tasks route through `amr-link` (`https://amr-link.open-design.ai/v1`, `openai-completions` with DeepSeek thinking compatibility) using **DeepSeek V4.1 Flash** (`deepseek-v4.1-flash-1214`) and `AMR_LINK_API_KEY`. OpenCode Go (`opencode-go/deepseek-v4.1-flash`, `OPENCODE_API_KEY`) remains co-installed and selectable via `--provider opencode-go` or `DSD_PROVIDER=opencode-go`. New tasks set the default reasoning effort to `max`. Do not use `deepseek-v4-pro` here; keep DeepSeek strictly in its Flash worker role.

## Role boundary & decision-intake pipeline

DeepSeek V4.1 Flash operates strictly as the **worker** in the four-role collaboration model:

| Role | Owner | Boundary |
| --- | --- | --- |
| Information processing & execution | **DeepSeek V4.1 Flash** | Gather facts, classify requirements, extract evidence, implement approved designs, run tests. Never finalize user intent, goals, or architecture on its own. |
| Planning & documentation | **Gemini 4 Neon** | Shape options, refine goals, author plans and reports from DeepSeek's structured intake. |
| Architecture & technical design | **Astra** | Own system structure, boundaries, contracts, dependencies, and technical review. |
| Decisions | **User** | Approve goals, direction, and key design choices. |

Use `--kind intake` (read-only) for the **decision collection & refinement pipeline**: DeepSeek inspects the target checkout/docs and produces a structured handoff (verified facts with paths, extracted requirements, unknowns/assumptions, and open decisions with options/trade-offs) for Neon, Astra, and the User without making unilateral commitments. Multiple `intake` tasks can also run in parallel via `batch`.

## Human-in-the-loop AGY relay (`pack`, `pack-plans`, `lane-tick`, & `dispatch`)

Because AGY is always operated directly by a human, use `pack`, `pack-plans`, `lane-tick`, and `dispatch` as the clean bridge between automated ACP/DeepSeek runs, File-as-Queue workspaces, and AGY (see [relay-pipeline.md](references/relay-pipeline.md) and the root router [pipeline-router](../pipeline-router/SKILL.md)):

1. **Pack collected context for AGY**: `node <skill-dir>/scripts/dsd.mjs pack --batch ID --target neon|astra|user --output handoff.md` (or `-P PROJECT pack --tasks a,b`). Writes both `handoff.md` (for the human to submit to AGY) and `handoff.json`.
2. **Pack Fail-Closed File-as-Queue proposals for AGY**: `node <skill-dir>/scripts/dsd.mjs pack-plans --root <queue-root> --target astra --output plan-handoff.md`. Extracts `worker_handoff/plans/*.proposed.json` with exact `approve-plan` commands ready once AGY + User approve.
3. **Run 1 File-as-Queue lane tick**: `node <skill-dir>/scripts/dsd.mjs lane-tick --root <queue-root> [--lane LANE_AUTO_CONTENT.md] [--dry-run]`. Checks `worker_handoff/PAUSE` first with 0 tokens, then runs 1 atomic lane cycle via DeepSeek V4.1 Flash with automatic retry.
4. **Check orchestration readiness before onboarding (any input channel)**: `node <skill-dir>/scripts/dsd.mjs readiness --root <repo> [--source <docs>] [--dry-run | --run --target neon -o handoff.md]` (or `--space <alias>` / `--all-spaces` when the input comes from ChatGPT Space) to evaluate the 5 Readiness Gates (see [brief-readiness.md](references/brief-readiness.md)).
5. **Human + AGY confirm plan/design** and save a `dsd-dispatch-spec/v1` JSON or Markdown file.
6. **Propagate approved work**:
   - Batch mode (DeepSeek Headless): `node <skill-dir>/scripts/dsd.mjs dispatch spec.md --mode batch [--dry-run | --execute]`
   - ACP Hub mode (`deepseek` / `opencode` / `codex`): `node <skill-dir>/scripts/dsd.mjs dispatch spec.md --mode acp --hub-url http://127.0.0.1:4358 [--dry-run]`

## First-time host setup (macOS, Linux, Windows)

To configure DeepSeek Harness (`$DSH_HOME` / `~/.dsh`) directly for `amr-link` + `opencode-go` without third-party proxy tools, and optionally mount `deepseek-delegate` (plus sibling `pipeline-router`) into Antigravity (`~/.agents/skills` and `~/.gemini/config/skills`):

```sh
node <skill-dir>/scripts/setup-dsh.mjs --mount-agy
```

Store `AMR_LINK_API_KEY` (and optionally `OPENCODE_API_KEY`) in `$DSH_HOME/.env`, `$DSH_HOME/.credentials.yaml`, or the launch environment. See [operations.md](references/operations.md#host-setup-and-providers) for Windows details.

## Lifecycle

1. Resolve the requested project and checkout. By default, run directly on the current/main Git checkout (no separate git worktree required unless the user asks for isolation). Keep concurrent `batch` tasks on distinct checkouts because each checkout holds an exclusive lock (`dsh-orchestrate.lock`), and respect the checkout's Git policy.
2. Pick a task name and kind (`implement`, `review`, `diagnose`, `intake`, or `commit`). Run `node <skill-dir>/scripts/dsd.mjs -P PROJECT new NAME --kind KIND [--provider amr-link|opencode-go] [--model MODEL]`. Fill the returned brief with the goal, allowed files, exact checks, and acceptance criteria. Keep credentials and unnecessary conversation history out of the brief.
3. Run `node <skill-dir>/scripts/dsd.mjs -P PROJECT run NAME [-C CHECKOUT] [--require-clean]` and wait for the process to exit. When `-C` is omitted, `dsd.mjs` defaults to the project's main checkout root. Fresh `implement` runs default to allowing dirty/untracked files (`--allow-dirty`), and fresh `review`, `diagnose`, and `intake` runs default to read-only dirty-tolerant verification (`--read-only --inspect-changes`, failing if any tracked or untracked file changes). Pass `--require-clean` (or `-C /path/to/worktree`) when strict clean-checkout isolation is requested. `implement` uses `workspace-write`, while `review`, `diagnose`, and `intake` use `read-only`. Set `--timeout SECONDS` only when the task calls for an explicit time limit. On execution failure or premature session termination before completion, `dsd.mjs` automatically retries up to `--max-retries 2` times (resuming the interrupted session when a `sessionId` was recorded, or retrying fresh on startup crash or `--inspect-changes` runs; permanent auth/quota errors, cancellations, explicit timeouts, read-only mutations, and `commit` tasks stop immediately).
4. Run `node <skill-dir>/scripts/dsd.mjs -P PROJECT result NAME` for a bounded worker report and receipt summary. Treat the report as a claim. Compare the diff and untracked files with the authorized scope, then run the relevant checks yourself before reporting completion.
5. For a focused revision, use `node <skill-dir>/scripts/dsd.mjs -P PROJECT followup NAME --brief FILE`. It reuses the recorded session, checkout, profile, provider, and permission mode. Keep the prior attempt's evidence.

For the full Korean walkthrough (4-role model, Windows/macOS setup, `intake` → `pack` → AGY → `dispatch` recipes, and troubleshooting), read [usage-guide.md](references/usage-guide.md). For command details, provider routing, TypeScript build, task storage, and diagnostics, read [operations.md](references/operations.md).

## Parallel batches

Use `node <skill-dir>/scripts/dsd.mjs batch MANIFEST --dry-run` to review the task graph, then run `node <skill-dir>/scripts/dsd.mjs batch MANIFEST` to dispatch it. A batch accepts up to 128 tasks and runs up to eight DeepSeek Headless attempts at once. Each task in a batch uses a distinct checkout root (per-checkout lock prevents simultaneous runs on the same checkout); `implement` tasks default to `--allow-dirty` and read-only tasks default to `--inspect-changes`. Each dependency needs a completed attempt and a passing gate when configured. For implementation tasks with a gate, `recovery` can run read-only diagnosis, repair in the implementation session, and read-only reevaluation with the same gate. Inspect live queue state with `batch-status ID` and verify the recorded receipts and results. See the [batch manifest and failure behavior](references/operations.md#parallel-batches).

## Local commit requested by the user

Review and stage only the authorized files. Use `new NAME --kind commit` and ask for one commit of the existing staged snapshot. Pass an isolated checkout whose Git directory is inside its root. The runner verifies the exact committed tree, expected parent, and clean worktree. Keep remote publishing with the supervisor unless the user authorizes it. Report the verified commit hash and changed paths.

## Status, quota, and cancellation

Runs have no wall-clock limit by default. Use `status [NAME]` or `batch-status ID` to observe progress and `usage` to check provider quota and readiness. Report inactivity and use `cancel NAME` only when the user requests or approves a stop. Wait for the active run to exit before starting a follow-up. A cancelled or failed task can leave file edits or a local commit, so inspect the checkout before further mutation.
