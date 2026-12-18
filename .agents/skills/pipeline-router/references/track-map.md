# Active Track & Workspace Map

Current routing registry for Track 4 domain projects and reusable File-as-Queue bootstrap templates. Keep this file present-tense; move dated milestones to each repository's history file.

## 1. Core Pipeline Tools (Tracks 1–3)

| Track | Component | Local path | Primary CLI |
| --- | --- | --- | --- |
| Track 1 | `deepseek-delegate` | `deepseek-harness/.agents/skills/deepseek-delegate` | `node scripts/dsd.mjs <cmd>` / `node scripts/setup-dsh.mjs` |
| Track 2 | `@writing-workspace/acp-file-queue` | `writing-workspace/packages/acp-file-queue` | `node src/cli.ts <cmd> --root <dir>` (`acp-queue`) |
| Track 3 | `deepseek-orchestration` ACP Hub | `deepseek-orchestration/hub` | `node hub/server.mjs` + `dsd.mjs dispatch --mode acp` |

## 2. ChatGPT Space Catalog & Active Domain Projects (Track 4)

The unified ChatGPT Space mirror registry lives under `~/workflow/gpt_space`:

- `~/workflow/gpt_space/CATALOG.md` — 26 BLAKE3-verified Space mirrors mapped to local `Linked Repo` paths (synced via `chatgpt-space-access` / `space:mirror`).
- `~/workflow/gpt_space/projects/README.md` — Space-to-local project and `ISSUES.md` map.
- `~/workflow/gpt_space/projects/WORK-ORDER.md` — Priority order, open checklists, and prerequisites across mapped Space projects.
- `~/workflow/gpt_space/projects/ORCHESTRATOR-HANDOFF.md` — Active cross-Space handoff notes and mirror sync recipes.

Inspect all cataloged Spaces with 0 tokens before choosing a candidate for orchestration:

```sh
# 0-token readiness matrix across all cataloged ChatGPT Spaces
node <deepseek-delegate>/scripts/dsd.mjs space-readiness --all

# Inspect one Space and generate a read-only 5-Gate Readiness Intake brief
node <deepseek-delegate>/scripts/dsd.mjs space-readiness --space <alias> --dry-run

# Run read-only DeepSeek V4.1 Flash readiness intake and pack directly for AGY (Neon/Astra)
node <deepseek-delegate>/scripts/dsd.mjs space-readiness \
  --space <alias> \
  --run \
  --target neon \
  --output /tmp/<alias>-readiness-handoff.md
```

Key tracked workspaces:

| Project | Current status | Local workspace / source | Routing note |
| --- | --- | --- | --- |
| `divination-knowledge-md-meta` | **Reference mature queue** (`LANE_AUTO_CONTENT.md`, `scripts/worker-handoff.mjs`, `PLAN-W2-CANONICAL-INGESTION.proposed.json`) | `writing-workspace/divination-knowledge-md-meta` | Reference template for Track 2 File-as-Queue + `lane-tick` + `pack-plans`. Do not modify canonical files without explicit plan approval. |
| `filebridge` | **Active implementation in progress** | `gpt_space/projects/filebridge` | Onboard onto Track 2 queue only after current active work reaches a clean checkpoint. |
| `scene-platform` | **Ready for queued HTML/runtime onboarding** | `scene-platform` | Candidate for new HTML implementation lanes once base pipeline is adopted. |
| `pipe-builder` | **Pipeline tooling workspace** | `pipe-builder` | Template transport and pipeline composition workspace. |
| `fishbone` | **Concept polishing in ChatGPT Space (no Git repo yet)** | ChatGPT Space (access via `chatgpt-space-access` / `chatgpt-space-mirror`) | Keep in Space intake/polishing (`DeepSeek -> Neon`) until requirements stabilize and a repository is created. |

## 3. Minimal 1-Tick Lane Bootstrap Template

Use this pattern directly with `dsd.mjs lane-tick --root <dir> --lane <file>` or in recurring schedulers (Gemini Tasks / cron):

```text
<queue-root> 폴더에서 worker_handoff/lanes/LANE_AUTO_CONTENT.md 를 먼저 읽고,
그 지침(PAUSE 확인 -> 1건 원자적 점유 -> 해결 -> verify -> submit)을 정확히 1회만 수행한 뒤 종료하라.
```

Equivalent direct CLI commands:

```sh
# Pull-mode 1 tick via DeepSeek Harness Headless (checks PAUSE first with 0 tokens)
node <deepseek-delegate>/scripts/dsd.mjs lane-tick \
  --root <queue-root> \
  --lane LANE_AUTO_CONTENT.md

# Push-mode ACP worker via @writing-workspace/acp-file-queue with Fail-Closed Policy Gate
node <acp-file-queue>/src/cli.ts probe --root <queue-root> --agent deepseek
node <acp-file-queue>/src/cli.ts run --role maker --root <queue-root> --agent deepseek --max-tasks 1

# Pack Fail-Closed planning_gate proposals for AGY (Astra/Neon + User) approval
node <deepseek-delegate>/scripts/dsd.mjs pack-plans \
  --root <queue-root> \
  --target astra \
  --output /tmp/agy-plan-approval.md
```

## 4. Onboarding Checklist for a New Track 4 Repository

Run these steps only after a domain repository clears all **5 Readiness Gates** (`READY_FOR_BLUEPRINT` via `dsd.mjs space-readiness` + AGY confirmation):

1. `node <acp-file-queue>/src/cli.ts init --root <repo> --project "<name>" --prefix "<PREFIX>"`
2. Author `worker_handoff/blueprint.json` with disjoint `exclusiveWritePaths`, `protectedDirectories`, `stagingDirectories`, and `verifyRules`.
3. `node <acp-file-queue>/src/cli.ts lint --root <repo>`
4. `node <acp-file-queue>/src/cli.ts issue --root <repo>`
5. `node <acp-file-queue>/src/cli.ts emit-shim --root <repo> --out scripts/worker-handoff.mjs`
6. `node <acp-file-queue>/src/cli.ts probe --root <repo> --agent deepseek`
7. `node <deepseek-delegate>/scripts/dsd.mjs lane-tick --root <repo> --dry-run`
