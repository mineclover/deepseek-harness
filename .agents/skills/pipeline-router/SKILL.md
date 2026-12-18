---
name: pipeline-router
description: Thin root router for the four-role collaboration pipeline (DeepSeek V4.1 Flash worker, Gemini 4 Neon planning/docs, Astra architecture/design, User decisions) across five tracks: deepseek-delegate, File-as-Queue SSOT x ACP (acp-file-queue), ACP Monitoring Hub, and active domain workspaces. Use when deciding which pipeline track, worker CLI, lane command, or human-in-the-loop AGY handoff step to invoke.
---

# Pipeline Router

Route work across the four-role operating model and five pipeline tracks without duplicating queue state or worker implementations. This skill owns **routing and handoff boundaries**; execution belongs to the specialized skills below.

## 1. Four-role boundaries

| Role | Owner | Allowed scope | Hard boundary |
| --- | --- | --- | --- |
| Execution & information processing | **DeepSeek V4.1 Flash** (`amr-link/deepseek-v4.1-flash-1214`, `reasoningEffort: max`, fallback `opencode-go/deepseek-v4.1-flash`) | Research, requirement extraction, classification, scoped implementation, tests, File-as-Queue lane ticks | Never finalize user intent, product goals, or system architecture alone. Never use `deepseek-v4-pro`. |
| Planning & documentation | **Gemini 4 Neon** (AGY) | First-pass options, goal refinement, scope plans, reports, documentation | Do not lock low-level technical architecture without Astra review. |
| Architecture & technical design | **Astra** (AGY) | System structure, module responsibilities, interface definitions, dependency rules, technical review, canonical plan review | Do not change user-confirmed product goals unilaterally. |
| Decisions & AGY relay | **User** | Confirm goals, adopt direction, approve canonical plans, submit AGY packets | AGY prompts are always submitted directly by the human; never automate AGY submission. |

## 2. Five-track routing map

| Track | Owns | Primary skill / package | When to route here |
| --- | --- | --- | --- |
| **Track 1** | Headless DeepSeek Flash execution, auto-retry, `--kind intake`, `pack`, `pack-plans`, `lane-tick`, `dispatch`, quota check | [deepseek-delegate](../deepseek-delegate/SKILL.md) | Scoped tasks, parallel intake/implementation batches, 1-tick lane execution, AGY packet packing, or approved dispatch propagation. |
| **Track 2** | File-as-Queue SSOT x ACP v3 (`blueprint.json`, `PAUSE`, OS `wx` locks, `auto-next`, `planning_gate`, 3-role ACP Policy Gate, `emit-shim`) | `gemini-tasks-worker-handoff` / `@writing-workspace/acp-file-queue` | Onboarding a repo onto a queue, linting/issuing blueprints, running 3-role Push ACP worker pools (`--agent deepseek`), or auditing/approving queue state. |
| **Track 3** | Live ACP session supervision & multi-client dispatch (`deepseek`, `opencode`, `codex`) | `deepseek-orchestration` ACP Hub | Running live ACP Hub (`127.0.0.1:4319`) and dispatching approved `dsd-dispatch-spec/v1` payloads via `--mode acp`. |
| **Track 4** | Domain repositories & active initiatives | [track-map.md](references/track-map.md) | Locating project roots (`divination-knowledge-md-meta`, `filebridge`, `scene-platform`, `pipe-builder`, `fishbone` in ChatGPT Space) before running Track 1 or Track 2. |
| **Track 5** | Root routing & role-gate selection | `pipeline-router` (this skill) | Choosing the shortest valid path across roles and tracks without running unnecessary stages. |

## 3. Shortest path by work type

Skip stages that are not needed:

| Work type | Role path | Concrete entry command |
| --- | --- | --- |
| Simple research / fact extraction | DeepSeek | `dsd.mjs new <name> --kind intake` -> `dsd.mjs run <name> -C <checkout>` |
| Writing / documentation only | Neon (AGY) | Work directly in AGY (no DeepSeek step required). |
| Research-backed planning | DeepSeek -> Neon -> User | `dsd.mjs batch <intake-manifest.json>` -> `dsd.mjs pack --batch <id> --target neon -o <packet.md>` -> human submits to AGY. |
| New system or architecture design | DeepSeek -> Neon -> Astra -> User | Pack intake for Neon, then Astra; Astra emits `dsd-dispatch-spec/v1` for approved implementation. |
| Approved design implementation | DeepSeek | `dsd.mjs dispatch <approved-spec.md> --mode batch --execute` (or `--mode acp`). |
| Structural change / refactor | Astra -> DeepSeek -> Astra | Astra authors scoped design + checks; DeepSeek implements; Astra reviews diff & receipts. |
| File-as-Queue 1-tick autonomous run | DeepSeek (Track 1↔2) | `dsd.mjs lane-tick --root <queue-root> [--lane LANE_AUTO_CONTENT.md]` (checks `PAUSE` first with 0 tokens). |
| File-as-Queue 3-role Push ACP pool | DeepSeek / Gemini / OpenCode (Track 2) | `acp-queue probe --root <queue-root> --agent deepseek` then `acp-queue run --role maker\|reviewer\|planner --root <queue-root> --agent deepseek`. |
| Fail-Closed `planning_gate` approval | Planner -> Astra/Neon -> User -> Host | `dsd.mjs pack-plans --root <queue-root> --target astra -o <plan-packet.md>` -> human submits to AGY -> run emitted `approve-plan` command after approval. |

## 4. Operational invariants

- **Zero-token `PAUSE` check first:** Both `dsd.mjs lane-tick` and `acp-queue run` inspect `<root>/worker_handoff/PAUSE` before spawning a worker.
- **No default wall-clock timeout:** DeepSeek workers run with `reasoningEffort: max` and no default timeout; pass `--timeout` only when a caller needs an explicit cap.
- **Automatic retry on failure/premature exit:** `dsd.mjs run`, `followup`, `batch`, and `lane-tick` retry transient failures and resume premature session exits automatically (`--max-retries` default `2`), while failing fast on auth/quota/config errors.
- **Fail-Closed canonical approval:** Workers never auto-approve canonical/protected `proposed_plan` files and never run `git push` without explicit user authorization.
- **Cross-platform host setup:** Run `node <deepseek-delegate>/scripts/setup-dsh.mjs --mount-agy` on macOS, Linux, or Windows to configure `$DSH_HOME` (`amr-link` + `opencode-go`) and mount both `deepseek-delegate` and `pipeline-router` into AGY.

See [references/track-map.md](references/track-map.md) for active project roots, readiness status, and reusable lane bootstrap prompts.
