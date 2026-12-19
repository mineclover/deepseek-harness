# Human-in-the-Loop Relay Pipeline (ACP / DeepSeek ↔ AGY)

This specification defines the file and protocol contract connecting automated ACP/Headless workers (**DeepSeek V4.1 Flash**, OpenCode, Codex) with human-operated **AGY** (**Gemini 4 Neon** for planning/documentation, **Astra** for architecture/technical design) and the **User** (final decision maker). Canonical TypeScript definitions for every schema and wire payload live in [src/contracts.mts](../src/contracts.mts).

By policy, prompts into AGY are always submitted and reviewed by a human. Automation stops cleanly at the **Handoff Packet** and resumes cleanly from an approved **Dispatch Spec**.

## 1. Pipeline Stages & State Transitions

```mermaid
flowchart LR
  S0["0. Readiness (5 Gates: local / external-docs / chatgpt-space)"] --> S1["1. Intake (ACP / dsd batch)"]
  S1 --> S2["2. Pack (Handoff Packet)"]
  S2 -->|"Human submits to AGY"| S3["3. AGY Review (Neon / Astra)"]
  S3 -->|"User approves decisions"| S4["4. Decision & Dispatch Spec"]
  S4 -->|"dsd dispatch (batch or acp)"| S5["5. Propagate (DeepSeek / ACP clients)"]
  S5 -->|"Receipts + Gates + ACP Hub"| S6["6. Verify & Report"]
```

| Stage | Owner | Input | Output Artifact | Allowed Mutations |
| --- | --- | --- | --- | --- |
| 0. Readiness | `dsd.mjs readiness` (0-token scan + optional read-only Flash intake) | Target repo + any input channel (`local`, `external-docs`, or `chatgpt-space` adapter) | Readiness scorecard (`G1`–`G5`) / intake brief / AGY handoff packet | None (`read-only`) |
| 1. Intake | DeepSeek V4.1 Flash (`--kind intake`) | Raw request + target checkouts | Per-task `receipt.json` + `answer.md` | None (`read-only`) |
| 2. Pack | `dsd.mjs pack` | One or more task names or a `--batch ID` | `handoff-<id>.md` + `handoff-<id>.json` | State/output file only |
| 3. AGY Review | Human + AGY (Neon / Astra) | `handoff-<id>.md` pasted/opened by human | Plan / Architecture / Decision response | Human-guided |
| 4. Decision & Dispatch Spec | Human (from AGY output) | Confirmed goals, scope, contracts, gates | `dispatch-<id>.json` (or `.md` with fenced `json` block) | Spec file only |
| 5. Propagate | `dsd.mjs dispatch` | `dispatch-<id>.json` or `.md` | `batch.json` + task briefs (batch mode) or ACP Hub runs/turns (ACP mode) | Only inside explicitly scoped target checkouts |
| 6. Verify & Report | Supervisor / ACP Hub / Neon | Task receipts, diffs, independent gates | Verified summary / final report | None |

## 2. Handoff Packet Contract (`dsd.mjs pack`)

`dsd.mjs pack` compiles completed or partial task results into a self-contained packet for human submission to AGY.

### CLI

```sh
# Run source-agnostic 5-Gate Readiness intake (ChatGPT Space is one intake adapter via --space)
node <skill-dir>/scripts/dsd.mjs readiness --root <repo> [--source <doc1,doc2>] --run --target neon -o handoff-readiness.md
node <skill-dir>/scripts/dsd.mjs readiness --space <alias> --run --target neon -o handoff-readiness.md

# Pack an entire batch
node <skill-dir>/scripts/dsd.mjs pack --batch <batch-id> --target neon --output handoff-neon.md

# Pack selected tasks from a project
node <skill-dir>/scripts/dsd.mjs -P <project> pack --tasks intake-api,intake-ui --target astra --output handoff-astra.md

# Pack Fail-Closed File-as-Queue planning_gate proposals (worker_handoff/plans/*.proposed.json)
node <skill-dir>/scripts/dsd.mjs pack-plans --root <queue-root> --target astra --output handoff-plans.md

# Run 1 File-as-Queue lane tick (PAUSE check with 0 tokens -> atomic claim -> verify -> submit -> exit)
node <skill-dir>/scripts/dsd.mjs lane-tick --root <queue-root> --lane LANE_AUTO_CONTENT.md [--dry-run]
```

Targets:
- `neon` — Planning, option framing, goal refinement, documentation structure
- `astra` — System architecture, boundaries, interface contracts, dependency/design review
- `user` — Direct decision summary without intermediate framing

### Companion JSON Schema (`<output>.json`, version `1`)

```json
{
  "schema": "dsd-handoff-packet/v1",
  "createdAt": "2026-12-18T11:30:00.000Z",
  "target": "neon",
  "source": {
    "type": "batch",
    "batchId": "intake-auth"
  },
  "summary": {
    "total": 2,
    "completed": 2,
    "incomplete": 0
  },
  "entries": [
    {
      "id": "intake-api",
      "kind": "intake",
      "provider": "amr-link",
      "model": "amr-link/deepseek-v4.1-flash-1214",
      "state": "completed",
      "checkout": "/abs/path/to/checkout",
      "baseCommit": "abc1234",
      "sessionId": "session-...",
      "answerPath": "/abs/path/to/answer.md",
      "receiptPath": "/abs/path/to/receipt.json",
      "answer": "..."
    }
  ]
}
```

### Markdown Packet Structure

1. **Role & Decision Instructions** tailored to `--target` (`neon`, `astra`, or `user`), explicitly reminding AGY to emit an optional fenced `json` Dispatch Spec block (`"schema": "dsd-dispatch-spec/v1"`) once decisions are approved.
2. **Collection Summary Table** (task ID, kind, state, model, base commit, completeness warning if any source task failed/skipped).
3. **Per-Task Findings** containing each worker's bounded `answer.md` plus exact checkout/commit/receipt pointers (never secrets or raw environment dumps).

## 3. Decision & Dispatch Spec Contract (`dsd.mjs dispatch`)

After the human and AGY finalize the plan or architecture, save the approved dispatch spec either as a standalone `.json` file or inside a Markdown document containing a fenced `json` code block with `"schema": "dsd-dispatch-spec/v1"`.

```json
{
  "schema": "dsd-dispatch-spec/v1",
  "id": "auth-rollout-01",
  "decisionSummary": "Adopt token rotation with isolated adapter boundary.",
  "sourcePacket": "handoff-astra.md",
  "tasks": [
    {
      "id": "impl-adapter",
      "target": "deepseek",
      "project": "/abs/path/to/repo",
      "checkout": "/abs/path/to/worktree-adapter",
      "kind": "implement",
      "provider": "amr-link",
      "model": "deepseek-v4.1-flash-1214",
      "goal": "Implement token rotation in packages/auth.",
      "allowedChanges": ["packages/auth/src/**"],
      "checks": ["pnpm --filter @org/auth test"],
      "gate": ["pnpm", "--filter", "@org/auth", "test"],
      "dependsOn": []
    },
    {
      "id": "acp-codex-review",
      "target": "acp",
      "agent": "codex",
      "projectId": "my-project",
      "checkoutId": "review-wt",
      "goal": "Review the implemented adapter contract for boundary violations."
    }
  ]
}
```

### Propagation Modes

1. **Batch mode (`--mode batch`, default)**:
   - Targets tasks with `"target": "deepseek"` (or omitted `target`).
   - Materializes one brief file per task and a validated `batch.json` manifest under `--out-dir` (or `$STATE_ROOT/dispatches/<id>`).
   - Dry-run / stage by default; pass `--execute` to run `dsd.mjs batch` immediately.
2. **ACP Hub mode (`--mode acp`)**:
   - Targets tasks with `"target": "acp"` (or any task carrying `projectId` + `checkoutId`).
   - Connects to a running ACP Hub (`--hub-url`, default `http://127.0.0.1:4358`, auth via `ACPHUB_TOKEN` or `--token-file`).
   - Uses deterministic `clientRequestId` values (`dispatch-<spec-id>-<task-id>-run` / `-turn`) so retries are idempotent:
     1. `POST /v1/runs` with `{ projectId, checkoutId, agent, clientRequestId }`
     2. Polls `GET /v1/runs/{runId}` until `connection === "online"` (or fails loudly on `"failed"`/`"offline"`)
     3. `POST /v1/runs/{runId}/turns` with `{ clientRequestId, text }`
   - Pass `--dry-run` to preview the exact HTTP plan without contacting the Hub.

## 4. Safety & Role Boundaries

- **Human-in-the-loop AGY boundary**: `dsd.mjs` never automates or drives AGY sessions. It only generates portable packets for the human and dispatches human-approved specs.
- **Zero secret leakage**: Neither `pack` nor `dispatch` embeds API keys, `.env` files, or Hub tokens into packets, briefs, or manifests.
- **Flash-only DeepSeek default**: All generated DeepSeek tasks default to `amr-link/deepseek-v4.1-flash-1214` (or `opencode-go/deepseek-v4.1-flash` when explicitly selected).
