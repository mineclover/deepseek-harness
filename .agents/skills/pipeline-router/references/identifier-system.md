# Identifier System Index

This reference summarizes the identifier spaces referenced by `pipeline-router` so agents do not invent duplicate IDs or confuse colliding prefixes across repositories and input sources.

## Active Rule

Do not mint new prefixes or wrapper IDs (for example `DOC-SP-*`) when a repository or input source already defines regional or official IDs. Check `gpt_space/projects/IDENTIFIER-SYSTEM.md` (the ecosystem-wide unified matrix) and the root `IDENTIFIER-SYSTEM.md` file of the target path before proposing renames or new identifiers.

## Owned Codes in `deepseek-delegate` and `pipeline-router`

| Code / Schema | Purpose | Scope |
| --- | --- | --- |
| `G1`..`G5` | Source-agnostic 5-Gate Readiness checks executed by `dsd.mjs readiness` | Readiness gate rules |
| `dsd-handoff-packet/v1` | Handoff packet JSON emitted by `pack` and `pack-plans` | Delegate relay wire format |
| `dsd-dispatch-spec/v1` | Dispatch plan format consumed by `dsd.mjs dispatch` | Delegate relay wire format |

## Cross-Workspace Root Registries

Each managed workspace root maintains its own `IDENTIFIER-SYSTEM.md`:

- NES prefix registry SSOT (consolidated 32 prefixes) and cross-engine 5-space refactor protocol: `spec-management-platform/IDENTIFIER-SYSTEM.md` (`schemas/nes-prefix-registry.v1.json`)
- NES issuance CLI and upstream whitelist mirror: `google-tools/IDENTIFIER-SYSTEM.md` (`google-tools/okf-entities/PREFIX_REGISTRY.md`)
- `SpecGraph` (`[[Checkpoint]]`, `REQ-*`, `BIND-*`, `canonicalNodeId`): `ttsc-doc/IDENTIFIER-SYSTEM.md`
- Router manifest surfaces (`graph_router_*`, `graph:router:*`, `graph-node:`): `ttsc-graph-router/IDENTIFIER-SYSTEM.md`
- `spine://skills-platform/*` registry: `Skills-Platform/IDENTIFIER-SYSTEM.md`
- 9-namespace Upper Kebab Case builder IDs: `skills-builder-platform/IDENTIFIER-SYSTEM.md`
- File-as-Queue `REQ-*`, `BIND-*`, `CTX-*`, `PLAN-*`: `writing-workspace/packages/acp-file-queue/IDENTIFIER-SYSTEM.md`
- Observatory `ADR-001`, `D0`..`D3`, `b3:` chain digests: `acp-observatory/IDENTIFIER-SYSTEM.md`
- Daily journal `ACT-NN`, `mem-*`, `goalId`: `action-journal/IDENTIFIER-SYSTEM.md`
- Vault `CMP-*`, `DEC-NN`, `DROP-*`, `DRIVE-*`, `local-ref/v1`: `obsidian-space/IDENTIFIER-SYSTEM.md`
- ChatGPT Space mirror `page_space_*`, `page_*`, `b3:`/`rh3:`: `chatgpt-hub/IDENTIFIER-SYSTEM.md`
- S2 Work projection `workId`, `commandId`: `work-management-platform/IDENTIFIER-SYSTEM.md`
- Space project umbrella and `agent-orchestration` regional IDs (`DEF-*`, `ADR-*`, `PLAN-*`, `STS-*`, `EVD-*`): `gpt_space/projects/IDENTIFIER-SYSTEM.md` and `gpt_space/projects/agent-orchestration/IDENTIFIER-SYSTEM.md`
- ACP Hub runtime IDs (`id`, `runId`, `sessionId`): `deepseek-orchestration/IDENTIFIER-SYSTEM.md`

## High-Risk Prefix Collisions

- `PLAN-*`: `agent-orchestration` Space document IDs (`PLAN-004`, `PLAN-020..024`) vs `acp-file-queue` `planning_gate` task packets (`PLAN-ID`, `PLAN-W2-*`).
- `ADR-*`: independent counters across `agent-orchestration` Space, `acp-observatory`, `Skills-Platform`, `spec-management-platform` NES, `procedure-design-system` (`procedure_design_system/`), and `video-production-platform`.
- `ACT-*`: `action-journal` daily `action-unit` (`ACT-01`) vs `google-tools` Emotion Atlas (`ACT-1..14`) vs `agent-orchestration` `EVD-090` (`ACT-01..17`).
- `DOC-*` and `SPEC-*`: `google-tools` NES (`DOC-N`, `doc-NNNNNN`, `SPEC-N`) vs `_drive/projects/*/id-registry.json` (`DOC-LOGIC-000`, `DOC-UNIT-*`, `SPEC-HUB-*`).
- `KNOWN_NES_PREFIXES` consolidated: `spec-management-platform/schemas/nes-prefix-registry.v1.json` and `packages/document-path/src/nes.ts` hold the unified 33-prefix set (`OFL` included); `google-tools` (`okf-entities/PREFIX_REGISTRY.md` mirror, `okf.types.ts` JSDoc, and `test/nes-prefix-registry-parity.test.ts` 4/4 pass) enforces parity on `officialPrefixes` (21) + `mediaPrefixes` (6). `locatorExtensionPrefixes` (10) stay scoped to `spec-management-platform`.
- Ratified ecosystem baseline (`245/245 verified`, `0 pending-decision`, `0 needs-audit`, `0 pending-gate2`): Option A `<authority>:<id>` (`kebab-case`, enforced by `ReferenceScheme` `'authority'` and `AUTHORITY_REF_REGEX`), `OFL-1..11` Gate 3 registered (`NES_SECONDARY_ID_REGEX` preserved), and `local-ref/v1` `doc_id`/`section_id` unified on `[A-Za-z0-9_-]+` (case-insensitive `toLowerCase()`). See `gpt_space/projects/IDENTIFIER-SYSTEM.md`.
- `D*` and `P*` and `S*`: `easy-digital-system` (`D01..D34`) vs `acp-observatory` (`D0`..`D3`); `acp-file-queue` priority (`P0`/`P1`/`P2`) vs Browser PoC (`P-01..11`); central term topology `S-*` vs Browser verification `S0..S11`.
- Content hashes (`b3:`, `sha256:`, `rh3:`) are integrity digests, never document or entity identifiers.
