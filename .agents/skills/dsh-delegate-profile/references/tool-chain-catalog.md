# Headless tool-chain, skill, and guard catalog

Verified against `packages/bundle/base/cordis.patch.yml`, `packages/bundle/headless/cordis.patch.yml`, and `docs/tool-catalog.md`. Row ids are patch ids; package names are npm package names.

The shipped `headless` profile composes `@deepseek-ai/dsh-base`, `@deepseek-ai/dsh-headless`, a task-home patch (`buildHomePatchYaml` with AMR Link + OpenCode Go provider rows and telemetry/log/inventory guards), and `profiles/headless/cordis.patch.yml` (`opencode-go/deepseek-v4.1-flash`, `reasoningEffort: max`). Task-specific overlays layer on top through `--overlay` / top-level `dsh --patch`.

## Shipped minimal-delta presets

| Preset | Delta | Verified with `dsh --profile headless --patch <preset> --dump-config` |
| --- | --- | --- |
| `presets/minimal-intake.cordis.patch.yml` | Explicit baseline comment plus `[]` (no profile delta) | `dsh` accepts the empty patch list |
| `presets/strict-edit.cordis.patch.yml` | `fs-observation-policy` `disabled: false` | Passes; guard state unchanged |
| `presets/ptc-code.cordis.patch.yml` | `tool-registry-ptc` `disabled: false` | Passes; guard state unchanged |

## Built-in toggles already bundled in shipped `headless` / `base`

These rows and packages are already mounted or insertable from the shipped composition. Change only the delta needed; keep guard rows intact.

| Capability | Row id | Package | Shipped default and minimal delta |
| --- | --- | --- | --- |
| Read-before-write/edit observation | `fs-observation-policy` | `@deepseek-ai/dsh-fs-observation-policy` | Base row exists with `disabled: true`; add `disabled: false` to enforce the `fs/*` observation policy for `tool-fs` mutations (`strict-edit` preset). |
| PTC code mode | `tool-registry-ptc` | `@deepseek-ai/dsh-tool-registry-ptc` | Base row exists with `disabled: true`; enable with `disabled: false` (`ptc-code` preset). Base also mounts `tool-registry-native` (`@deepseek-ai/dsh-tool-registry-native`) and `ptc-runtime` (`@deepseek-ai/dsh-ptc-runtime-node`). Exposes only `run_code` to the model and wraps other tools as program bindings; supervisor visibility moves from native tool calls to bridged PTC sub-calls. |
| Skill roots | `skill-filesystem` | `@deepseek-ai/dsh-skill-filesystem` | Base row enabled; defaults include `customSkillDirs: []`, `includeDefaultRoots: true`, and `watch: true`. Patch `config: customSkillDirs: [<existing-dir>...]`; every literal path must exist on disk. A patch replaces the whole row `config`, so restate other fields you need. |
| Skill loading | `tool-skill` | `@deepseek-ai/dsh-tool-skill` | Base row enabled (`skill` tool); pairs with `skill` registry row (`@deepseek-ai/dsh-skill`) and the `skill-filesystem` provider. |
| File tools | `tool-fs` | `@deepseek-ai/dsh-tool-fs` | Base row enabled; tools `apply_patch`, `edit`, `read`, `read_image`, `write`. Combine with `fs-observation-policy` for strict edit observation. |
| Discovery tools | `tool-fs-search` | `@deepseek-ai/dsh-tool-fs-search` | Base row enabled; tools `glob`, `grep`; base sets `sampleOverCapGlobResults: false`. |
| Shell and background jobs | `tool-bash`, `tool-pwsh`, `tool-jobs` | `@deepseek-ai/dsh-tool-bash`, `@deepseek-ai/dsh-tool-pwsh`, `@deepseek-ai/dsh-tool-jobs` | Base rows enabled with platform gating (`tool-bash` disabled on win32, `tool-pwsh` disabled elsewhere); `tool-jobs` provides `job_kill` / `job_list` / `job_output`. |
| Delegation and orchestration | `tool-subagent`, `tool-subagent-fork`, `tool-subagent-control`, `tool-agent-team`, `tool-workflow` (plus `workflow-ptc`) | `@deepseek-ai/dsh-tool-subagent` (both `tool-subagent` rows), `@deepseek-ai/dsh-tool-subagent-control`, `@deepseek-ai/dsh-tool-agent-team`, `@deepseek-ai/dsh-tool-workflow`, `@deepseek-ai/dsh-workflow-ptc` | Base rows enabled; `tool-subagent-control` sets `interrupt: false`; `tool-subagent-fork` uses `provider: fork`; `workflow-ptc` supplies the workflow engine for `tool-workflow` (`workflow` tool). |
| Web tools | `tool-web` | `@deepseek-ai/dsh-tool-web` | Base row enabled (`web_fetch`, `web_search`); network policy and providers stay deployment-owned. |
| Planning and tracking | `plan-mode`, `tool-todo`, `tool-goal` | `@deepseek-ai/dsh-plan-mode`, `@deepseek-ai/dsh-tool-todo`, `@deepseek-ai/dsh-tool-goal` | Base rows enabled; `tool-todo` sets `allowParallelInProgress: true`. |
| MCP resources | `mcp-resources` | `@deepseek-ai/dsh-mcp-resources` | Base row enabled (`list_mcp_resource_templates`, `list_mcp_resources`, `read_mcp_resource`). |
| Default model and providers | `agent-default-model`, `llm-pi-ai`, inserted `llm-pi-ai-amr-link` / `llm-pi-ai-opencode-go` | `@deepseek-ai/dsh-agent-default-model`, `@deepseek-ai/dsh-llm-pi-ai`, `@deepseek-ai/dsh-llm-pi-ai/provider` | Headless patch sets `provider: opencode-go`, `model: deepseek-v4.1-flash`, `reasoningEffort: max`; task-home patch inserts AMR Link (fallback model `deepseek-v4.1-flash-1214`) and OpenCode Go providers. Never use `deepseek-v4-pro`. |
| Native route guards | `llm-deepseek`, `llm-deepseek-account` | `@deepseek-ai/dsh-llm-deepseek-api-key`, `@deepseek-ai/dsh-llm-deepseek-account` | Both set `disabled: true` by the shipped headless bundle; leave disabled when routing through pi-ai providers. |

### Mandatory isolation guards (already mounted and disabled)

| Row id | Package | Disabled by | Required composed state |
| --- | --- | --- | --- |
| `credentials` | `@deepseek-ai/dsh-credentials-local` | Headless bundle | `disabled: true` |
| `authorization` | `@deepseek-ai/dsh-authorization` | Headless bundle | `disabled: true` |
| `deepseek-account` | `@deepseek-ai/dsh-deepseek-account` | Headless bundle | `disabled: true` |
| `otel` | `@deepseek-ai/dsh-otel` | Task-home patch | `disabled: true` |
| `session-telemetry-otel` | `@deepseek-ai/dsh-session-telemetry-otel` | Task-home patch | `disabled: true` |
| `session-log-deepseek` | `@deepseek-ai/dsh-session-log-deepseek` | Task-home patch | `disabled: true` (config `enabled: false`) |
| `plugin-package-inventory-deepseek` | `@deepseek-ai/dsh-plugin-package-inventory-deepseek` | Task-home patch | `disabled: true` or `config.enabled: false` |

## Optional packages NOT bundled in shipped `headless`

These packages exist in the repository or as separately published packages, but neither `packages/bundle/base/cordis.patch.yml` nor `packages/bundle/headless/cordis.patch.yml` mounts them. Adding a row to an overlay does not install the package. They require explicit installation/composition before use; keep them out of shipped presets. The snippets below are documentation examples, not verified presets.

### LSP code navigation

- `@deepseek-ai/dsh-tool-lsp` (`packages/lsp/tool-lsp`): model tool `lsp` with `goToDefinition`, `findReferences`, `goToImplementation`, and `hover`. Requires the `ctx.lsp` seam `@deepseek-ai/dsh-lsp` (`packages/lsp/lsp`) and a provider such as `@deepseek-ai/dsh-lsp-stdio` (`packages/lsp/lsp-stdio`), which spawns configured local language servers.

```yaml
# Requires installation/composition of dsh-lsp, dsh-lsp-stdio, and dsh-tool-lsp.
# Example row ids; choose language-server commands for the target host.
- insert:
    - id: lsp
      name: '@deepseek-ai/dsh-lsp'
    - id: lsp-stdio
      name: '@deepseek-ai/dsh-lsp-stdio'
      config:
        servers:
          typescript:
            command: typescript-language-server
            args: ['--stdio']
            extensionToLanguage:
              '.ts': typescript
    - id: tool-lsp
      name: '@deepseek-ai/dsh-tool-lsp'
```

### Office documents and skills

- `@deepseek-ai/dsh-tool-document` (`packages/document/tool-document`): model tools `document_render`, `document_convert`, and `document_recalculate`; they activate after an `office` skill loads.
- `@deepseek-ai/dsh-skill-office` (`packages/skill/skill-office`): bundled `office` skill provider; configure `pythonEnvironment: user` when not composing `@deepseek-ai/dsh-tool-workspace-dependencies`.
- `@deepseek-ai/dsh-office-kit` (`packages/document/office-kit`): `ctx.officeKit` conversion/render service; conversions need the `@deepseek-ai/libreoffice-kit` runtime available. The Web and SDK app bundles mount these rows, while `base`/`headless` do not.

```yaml
# Requires installation/composition of dsh-office-kit, dsh-skill-office, and dsh-tool-document.
- insert:
    - id: office-kit
      name: '@deepseek-ai/dsh-office-kit'
    - id: skill-office
      name: '@deepseek-ai/dsh-skill-office'
      config:
        pythonEnvironment: user
    - id: tool-document
      name: '@deepseek-ai/dsh-tool-document'
```

### Git worktrees

- `@deepseek-ai/dsh-experimental-tool-worktree` (`packages/experimental/tool-worktree`): model tools `enter_worktree` and `exit_worktree`; requires the runtime `@deepseek-ai/dsh-experimental-worktree` (`packages/experimental/worktree`). Its own `cordis.patch.yml` and the Forge bundle mount both rows (`worktree`, `tool-worktree`), but `base`/`headless` do not.

```yaml
# Requires installation/composition of dsh-experimental-worktree and dsh-experimental-tool-worktree.
- insert:
    - id: worktree
      name: '@deepseek-ai/dsh-experimental-worktree'
    - id: tool-worktree
      name: '@deepseek-ai/dsh-experimental-tool-worktree'
```

### Other unbundled tool packages visible in the catalog

The generated `docs/tool-catalog.md` also lists tool packages not mounted by `base`/`headless`, including `@deepseek-ai/dsh-tool-str-replace-editor` (opt-in `str_replace_editor`; base README shows an `insert` snippet with id `tool-str-replace-editor`), `@deepseek-ai/dsh-tool-terminal` (`terminal_*`), `@deepseek-ai/dsh-tool-present` (`present`), `@deepseek-ai/dsh-tool-schedule` (`schedule_*`), `@deepseek-ai/dsh-tool-exec-host` (`change_host`, `list_host`), and `@deepseek-ai/dsh-experimental-tool-subagent-oar`. Treat each as an explicit installation/composition step and document the prerequisite alongside any snippet.
