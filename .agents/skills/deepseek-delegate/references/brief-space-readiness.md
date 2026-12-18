# Space -> Orchestration Readiness Intake Brief Template

Use `node <skill-dir>/scripts/dsd.mjs space-readiness --space <alias> --dry-run` (or `--output <brief.md>` / `--run`) to generate a populated version of this read-only brief automatically from `~/workflow/gpt_space/CATALOG.md`.

## Role & Guardrails (Read-Only)

- **Role:** DeepSeek V4.1 Flash (Information processing & readiness intake).
- **Read-only:** Never edit files inside the ChatGPT Space mirror (`INDEX.md`, `id-map.json`, `pages/`, `view/`) or the linked repository.
- **No unilateral commitments:** Do not finalize user intent, product scope, or system architecture. Surface undecided questions explicitly for **Gemini 4 Neon**, **Astra**, and the **User**.

## Authoritative Inputs

- **Space alias / ID:** `<!-- Fill in alias and page_space_... -->`
- **Local Space mirror `INDEX.md`:** `<!-- Fill in path -->`
- **Linked local repository:** `<!-- Fill in path -->`
- **Mapped `ISSUES.md` / `WORK-ORDER.md`:** `<!-- Fill in paths -->`

## 5 Orchestration Readiness Gates

Evaluate every gate as `PASS`, `PARTIAL`, or `FAIL` with concrete file paths:

1. **G1 — Source & Target Pinned:** Authoritative Space pages, current local repo baseline, and revision/status agree with zero unresolved spec drift.
2. **G2 — Open Decisions Separated:** Undecided product/scope (`Neon`/`User`) or architectural (`Astra`) decisions are listed explicitly or isolated behind Fail-Closed `planning_gate` nodes.
3. **G3 — Atomic Disjoint Packets:** Ready work splits into independent `CTX-*` packets with explicit `dependsOn` and zero overlapping `exclusiveWritePaths`.
4. **G4 — Mechanical Verification (`verifyRules`):** Every packet has concrete non-interactive verification commands (`test`, `typecheck`, `lint`, `build`, schema checks).
5. **G5 — Protected / Staging / External-Env Boundaries:** `protectedDirectories` vs `stagingDirectories` are separated, and tasks requiring external accounts, Windows VMs, or privileged hosts are isolated from autonomous local lanes.

## Required Output Sections

1. **Readiness Scorecard Table (`G1`–`G5`)** with evidence paths and gaps.
2. **Verdict (exactly one):**
   - `READY_FOR_BLUEPRINT`
   - `NEEDS_AGY_DECISION`
   - `STAY_IN_SPACE_POLISHING`
3. **Open Decisions for AGY (`Neon` / `Astra` / `User`)** with options, trade-offs, and citations.
4. **Candidate `blueprint.json` Packet Draft Table** (`contextId`, `nodeKind`, `dependsOn`, `exclusiveWritePaths`, `verificationCommands`, `budget.tier`, `blockedByExternalEnv`).
5. **Recommended Next Command** (`pack --target neon|astra` or `acp-queue init`).
