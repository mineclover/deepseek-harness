---
name: dsh-delegate-profile
description: Design, document, and mechanically verify minimal-delta DeepSeek Harness headless tool-chain, skill, and isolation-guard Cordis overlays for per-invocation `dsd.mjs run --overlay` handoff without editing global `~/.dsh/`.
---

# DSH Delegate Profile

Use this skill when a task asks for a task-specific headless capability change (extra tool, skill root, or guard-preserving config) that must travel as a small `cordis.patch.yml` overlay.

## Role boundaries

- **Design and verification only**: shape a minimal-delta `cordis.patch.yml` overlay and prove it composes with the shipped `headless` profile. Do not execute the worker task from this skill.
- **Execution belongs to `deepseek-delegate`**: hand the verified overlay to `node <deepseek-delegate-skill-dir>/scripts/dsd.mjs -P <project> run <name> --overlay <patch.yml>`, then supervise and review with that skill.
- Do not modify `~/.dsh/`, repository packages, or app bundles for a task-local need. Prefer an existing bundled toggle or the `--overlay` pass-through.
- Never weaken the core isolation guards without explicit user authorization recorded with `--allow-guard-override <id>`. Never introduce `deepseek-v4-pro`; DeepSeek stays Flash-only.

## Capability to overlay workflow

1. **Extract the concrete capability** from the task brief and acceptance checks: for example strict read-before-edit enforcement, PTC `run_code` mode, extra skill directories, or an optional document/LSP/worktree tool.
2. **Map capability -> tool/skill/guard** using [references/tool-chain-catalog.md](references/tool-chain-catalog.md):
   - Prefer rows already bundled in `base`/`headless` (`fs-observation-policy`, `tool-registry-ptc`, `skill-filesystem`, native tools, and so on). Toggle `disabled` or supply the minimal config patch.
   - Treat unbundled packages (`@deepseek-ai/dsh-tool-lsp`, `@deepseek-ai/dsh-tool-document` + `@deepseek-ai/dsh-skill-office`, `@deepseek-ai/dsh-experimental-tool-worktree`, and similar) as installation/composition prerequisites, not working presets. Document them only as snippets.
   - Identify guard constraints explicitly and keep the mandatory guards disabled.
3. **Start from the smallest baseline**:
   - `presets/minimal-intake.cordis.patch.yml`: explicit baseline comment plus `[]` for read-only intake with no delta.
   - `presets/strict-edit.cordis.patch.yml`: enables bundled `fs-observation-policy`.
   - `presets/ptc-code.cordis.patch.yml`: enables bundled `tool-registry-ptc` with `disabled: false`. Note the trade-off: native tool schemas become `run_code` wrappers and supervisor visibility shifts to bridged PTC sub-calls.
   - Add only required rows. A patch replaces the target row's whole `config`, so restate every config field you need.
4. **Write the overlay** as a top-level YAML patch list. For `skill-filesystem` `customSkillDirs`, use literal paths that already exist on disk. Do not ship presets containing unbundled plugin rows.
5. **Verify mechanically** before handoff, then report the result and any caveat.

## Mandatory core guard preservation

The verifier requires these composed rows to stay disabled unless explicitly overridden:

| Guard row id | Required state |
| --- | --- |
| `credentials`, `authorization`, `deepseek-account`, `otel`, `session-telemetry-otel`, `session-log-deepseek` | `disabled: true` |
| `plugin-package-inventory-deepseek` | `disabled: true` or `config.enabled: false` |

Use `--allow-guard-override <id>` only when the user explicitly authorizes weakening that specific guard, and list each override in the handoff report. `deepseek-v4-pro` is rejected in both overlay text and composed output.

## Verification

Run the zero-dependency verifier. It creates an isolated temporary `DSH_HOME` using `buildHomePatchYaml`/`buildHeadlessPatchYaml`, then runs `dsh --profile headless --patch <abs-overlay> --dump-config` (honoring `DSH_BIN` when set):

```sh
node <skill-dir>/scripts/verify-overlay.mjs <overlay.yml> [--allow-guard-override <id>] [--json]
```

For a manual composition check against the installed `dsh`, use the same flag order with an isolated or task-local `DSH_HOME` (never global `~/.dsh/`):

```sh
dsh --profile headless --patch <abs-overlay.yml> --dump-config
```

The verifier checks the seven core guards, rejects `deepseek-v4-pro`, checks literal `customSkillDirs` paths exist on disk, prints a structured pass/fail result, and exits non-zero on any violation. Every shipped preset must pass.

## Handoff to execution

After verification, hand the overlay to the task run without modifying `~/.dsh/` using `dsd.mjs run <name> --overlay <patch.yml>`:

```sh
node <deepseek-delegate-skill-dir>/scripts/dsd.mjs -P <project> run <name> --overlay <patch.yml>
```

`dsd.mjs` validates the overlay as an existing regular file before launch, passes `dsh headless --patch <abs-overlay> ...`, and records the resolved `overlay` path in the attempt receipt. Omitting `--overlay` leaves default behavior unchanged. Review the attempt with `deepseek-delegate` (`result <name>`) and cite the overlay path and verification result.
