# DeepSeek delegation operations

Run commands with `node <skill-dir>/scripts/dsd.mjs`. `-P PROJECT` selects the Git project used to find the task record and serves as the default checkout when `-C` is omitted on `run`. `-C CHECKOUT` optionally overrides the worker cwd (for example, an isolated worktree). Paths may contain spaces and work on macOS, Linux, and Windows.

| Command | Behavior |
| --- | --- |
| `new NAME [--kind implement\|review\|diagnose\|intake\|commit] [--provider amr-link\|opencode-go] [--model MODEL]` | Write a brief (`brief-intake.md` for `intake`) and create task-local DSH configuration |
| `run NAME [-C CHECKOUT] [--require-clean] [--timeout SECONDS] [--max-retries N] [--retry-delay SECONDS]` | Launch a Headless attempt directly on the project's main checkout by default (`--allow-dirty` for `implement`, `--inspect-changes` for read-only kinds; pass `--require-clean` or `-C WORKTREE` to enforce clean-checkout isolation) with automatic retry (default `--max-retries 2`, `--retry-delay 3`) |
| `status [NAME]` | Read the current state of one task or list the project's tasks |
| `result NAME` | Print the receipt summary and bounded worker answer |
| `followup NAME --brief FILE [--timeout SECONDS] [--max-retries N] [--retry-delay SECONDS]` | Continue a recorded implementation or read-only session with automatic retry |
| `cancel NAME` | Signal the runner for the current attempt |
| `usage` | Check live OpenCode Go quota (`rolling`/`weekly`/`monthly`) and credential readiness |
| `pack (--batch ID \| --tasks A,B) [--target neon\|astra\|user] [-o FILE]` | Compile completed intake/review answers into an AGY handoff packet (`md` + `json`) |
| `pack-plans --root DIR [--handoff-dir DIR] [--plan ID] [--target astra\|neon\|user] [-o FILE]` | Compile Fail-Closed `worker_handoff/plans/*.proposed.json` files into an AGY approval packet with `approve-plan` commands |
| `lane-tick --root DIR [--lane FILE] [--handoff-dir DIR] [--provider ...] [--max-retries N] [--dry-run]` | Check `PAUSE` first (0 tokens) and execute 1 File-as-Queue lane tick inside `<root>` |
| `readiness (--root DIR [--source A,B] \| --space ALIAS \| --all-spaces) [--run] [--target neon\|astra\|user] [-o FILE] [--dry-run] [--json]` | Run 0-token readiness pre-check for any repo/input channel (local docs, external sources, or ChatGPT Space adapter), generate a 5-Gate intake brief, or run read-only intake and pack for AGY (`space-readiness` remains a valid alias) |
| `dispatch SPEC_FILE [--mode batch\|acp] [--execute] [--dry-run]` | Stage or propagate a human/AGY-approved `dsd-dispatch-spec/v1` to `batch` or ACP Hub |
| `batch MANIFEST [--dry-run]` | Validate and dispatch up to 128 DeepSeek tasks at eight concurrent slots |
| `batch-status ID` | Print the latest persisted batch state |

For the step-by-step usage guide, see [usage-guide.md](usage-guide.md). For the full Human-in-the-Loop Relay Packet and Dispatch Spec contract, see [relay-pipeline.md](relay-pipeline.md). For observed operational friction and backlog items, see [operations-feedback.md](operations-feedback.md).

## TypeScript sources and interfaces

The canonical TypeScript interfaces live in [src/contracts.mts](../src/contracts.mts), and all CLI modules live in `src/*.mts` under strict TypeScript (`tsconfig.json`). Building emits zero-dependency ESM runtimes (`scripts/*.mjs`) plus TypeScript declarations (`scripts/*.d.mts`) so consumers can import typed interfaces from `./contracts`, `./relay`, `./batch`, or `./platform` while runtime execution remains `node <skill-dir>/scripts/dsd.mjs`:

```sh
# From repository root
./node_modules/.bin/tsc -p .agents/skills/deepseek-delegate/tsconfig.json --noEmit
./node_modules/.bin/tsc -p .agents/skills/deepseek-delegate/tsconfig.json
node --test .agents/skills/deepseek-delegate/test/*.test.mjs
```

## Storage and isolation

The task directory lives under:

1. `DEEPSEEK_DELEGATE_HOME`
2. `$XDG_STATE_HOME/deepseek-delegate`
3. `%LOCALAPPDATA%\deepseek-delegate` on Windows, or `~/.local/state/deepseek-delegate` on macOS/Linux

Keep it outside the worker checkout. Each attempt retains its brief, stdout events, stderr, receipt, answer, changed-path status, and diff. Use the bounded result for ordinary supervision and inspect the relevant event or diagnostics only when needed.

The worker uses task-local DSH and agent homes (`DSH_HOME`, `DSH_AGENTS_HOME`) and a bundled Headless profile. Only the selected provider's credential is read from `$DSH_HOME/.credentials.yaml` (`refs:`), the launch environment, or `$DSH_HOME/.env` (in DSH native precedence order) and supplied to DSH. The profile disables telemetry and optional session and plugin metadata.

## Host setup and providers

DeepSeek Harness attaches directly to `https://amr-link.open-design.ai/v1` via `@deepseek-ai/dsh-llm-pi-ai/provider` using `openai-completions` and DeepSeek thinking compatibility (`supportsStore: false`, `supportsDeveloperRole: false`, `maxTokensField: max_tokens`, `requiresReasoningContentOnAssistantMessages: true`, `thinkingFormat: deepseek`), alongside `opencode-go`. No external proxy or switcher app is required.

| Provider | Default model | Base URL | Credential reference |
| --- | --- | --- | --- |
| `amr-link` (default) | `deepseek-v4.1-flash-1214` (`deepseek-v4.1-flash`, `deepseek-v4.1-flash-eco` also pre-declared; Flash-only) | `https://amr-link.open-design.ai/v1` (`DSD_AMR_LINK_BASE_URL` override) | `AMR_LINK_API_KEY` (fallback: `OPENDESIGN_API_KEY`) |
| `opencode-go` | `deepseek-v4.1-flash` | pi-ai built-in catalog | `OPENCODE_API_KEY` |

Configure `$DSH_HOME` (`~/.dsh` or `%USERPROFILE%\.dsh`) for `web`, `desktop`, `headless`, and `acp` profiles in one step:

```sh
node <skill-dir>/scripts/setup-dsh.mjs --mount-agy
```

Useful flags:

- `--dry-run`: preview files and links without modifying disk
- `--provider opencode-go`: make `opencode-go` the default route instead of `amr-link`
- `--model <id>`: set the default model ID (custom IDs are added to `amr-link` automatically)
- `--base-url <url>`: override the AMR Link gateway root
- `--mount-agy`: create skill links for `deepseek-delegate` (and sibling `pipeline-router` when present) in `~/.agents/skills/` and `~/.gemini/config/skills/` (uses directory junctions on Windows so Administrator elevation is not required)

### Windows setup

1. Install Node.js 22+ and Git for Windows, then install DeepSeek Harness:
   ```powershell
   npm install -g @deepseek-ai/dsh@0.3.0-rc.3
   dsh --version
   ```
2. Install or clone the skill (either `npx skills add https://github.com/mineclover/deepseek-harness --skill deepseek-delegate --agent antigravity --global` or clone `mineclover/deepseek-harness` and run `setup-dsh.mjs --mount-agy`):
   ```powershell
   node <skill-dir>\scripts\setup-dsh.mjs --mount-agy
   ```
3. Add your API key to `%USERPROFILE%\.dsh\.env` (or save it in DSH Web/Desktop Settings, which writes `%USERPROFILE%\.dsh\.credentials.yaml`):
   ```env
   AMR_LINK_API_KEY=your-key-here
   ```
4. Verify the composed profile:
   ```powershell
   dsh --profile headless --dump-config
   ```

On Windows, `run-headless.mjs` automatically resolves npm/pnpm `dsh.cmd` shims to their underlying Node script when possible to avoid `cmd.exe` quoting limits, and `DSH_BIN` can override the `dsh` path if needed.

## Failures and retries

`run`, `followup`, and `batch` stages automatically retry on execution failure or premature session termination before `final.reason.kind === "completed"` (default: `maxRetries: 2`, exponential backoff starting at `retryDelay: 3` seconds; override with `--max-retries 0..5` / `--retry-delay 0..300`, or per-task `maxRetries` / `retryDelay` in a batch manifest):

- **Session already started (`sessionId` recorded)**: automatically resumes the same session (`--resume <receipt.json>`) with a generated continuation brief so partial progress and edits are preserved.
- **Crash before session creation** (or read-only recovery with `--inspect-changes`): retries fresh without `--resume`.
- **Fail-fast (no auto-retry)**: permanent credential/model/quota errors (`AUTH`, `MISSING_CREDENTIAL`, `INVALID_CREDENTIAL`, `QUOTA`, `UNKNOWN_MODEL`, `UNSUPPORTED_OPTION`), user cancellations (`SIGINT`/`SIGTERM`), explicit `--timeout`, read-only checkout mutations (`checkout_changed`), and `commit` tasks.

Every attempt keeps its own `attempt-NNNNNN/` directory. When all retries are exhausted or a non-retryable failure occurs, review the receipt, stderr, and Git status before manual recovery. If a process was killed outright and left `run.lock`, check `active.json` and confirm the runner and worker are gone before removing the stale lock. A commit attempt gets its own brief and session; inspect the resulting HEAD before retrying a failed commit attempt.

## Parallel batches

Use one trusted JSON manifest. Resolve paths relative to the manifest or pass absolute paths. Give each concurrent task a distinct checkout root (each checkout holds an exclusive lock while running) and a completed brief. Batch `implement` tasks default to `--allow-dirty` and read-only tasks (`review`, `diagnose`, `intake`) default to `--inspect-changes`, so a single-task or multi-repo batch can target main checkouts directly. The batch accepts `review` (the default), `diagnose`, `intake`, and `implement`, plus optional per-task `provider` and `model` fields. Specify the test or acceptance command as an argv array. The gate receives the private file paths `DSD_RECEIPT` and `DSD_ANSWER` and runs in the task checkout with provider API keys stripped.

```json
{
  "id": "space-review",
  "tasks": [
    {
      "id": "streaming",
      "project": "/path/to/streaming",
      "checkout": "/path/to/streaming-checkout",
      "brief": "streaming.md",
      "kind": "review",
      "provider": "amr-link",
      "model": "deepseek-v4.1-flash-1214",
      "timeout": 150,
      "gate": ["node", "/path/to/check-streaming.mjs"]
    },
    {
      "id": "followup",
      "project": "/path/to/consumer",
      "checkout": "/path/to/consumer-checkout",
      "brief": "followup.md",
      "dependsOn": ["streaming"]
    }
  ]
}
```

```sh
node <skill-dir>/scripts/dsd.mjs batch batch.json --dry-run
node <skill-dir>/scripts/dsd.mjs batch batch.json
node <skill-dir>/scripts/dsd.mjs batch-status space-review
```

The foreground scheduler stores queue state in `batches/<id>/report.json` under the skill state directory. One batch owns the queue in that state directory. The limit of eight applies to batch work, including any configured gate. Direct runs, follow-ups and batch tasks run without a wall-clock limit by default. Use `status` or `batch-status` to observe a run and `cancel` to stop it manually. An explicitly supplied `--timeout SECONDS` or batch `timeout` sets a limit. In a batch, an explicit limit applies independently to each Headless attempt and its gate. A failed or cancelled prerequisite skips its dependents and independent work continues. A dependency controls release timing. Provide any inputs a successor needs in its checkout or in its brief. Use a new batch ID for a new run. After an abrupt process loss, verify the persisted attempts before retrying.

When the local ACP Hub enables delegate reports, launched tasks send batch ID, session, turn, tool metadata, and gate status through its private Unix socket (or Windows named pipe `\\.\pipe\acp-hub-report`, overridable with `ACPHUB_REPORT_SOCKET`). Prompts, model answers, tool arguments, and outputs stay in the local attempt files. Tasks skipped before launch appear in the batch report. Socket errors leave batch execution and receipts available.

### Recovering from a failed gate

For a task with `"kind": "implement"` and a `gate`, add a `recovery` object with three brief paths. Paths resolve relative to the manifest.

```json
{
  "maxRetries": 1,
  "diagnose": "diagnose.md",
  "repair": "repair.md",
  "reevaluate": "reevaluate.md"
}
```

The initial implementation runs its gate after explicit Headless completion. A nonzero gate exit code starts a recovery round. Diagnosis runs in a fresh read-only session and inspects the current checkout. Repair resumes the original implementation session in that checkout and receives the diagnosis as context. Reevaluation runs in another fresh read-only session and supplies its receipt and answer to the same gate. The gate gets `DSD_STAGE` (`initial` or `reevaluate`) and `DSD_RETRY` (0 for the initial run). Use the gate for the acceptance decision.

`maxRetries` defaults to 1 and accepts 1–3. An additional round starts only after another nonzero gate exit. Worker failure, cancellation, or failure to run the gate stops the branch. Each read-only recovery session verifies the Git-visible working tree and index against its starting state. The task holds one scheduler slot through the final gate, and dependents can start once it passes. `batch-status` retains each stage in `stages`. ACP Hub groups the stages by batch ID and shows labels such as `space-review-streaming-reevaluate-1`.
