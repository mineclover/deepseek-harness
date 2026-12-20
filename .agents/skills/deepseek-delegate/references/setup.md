# DeepSeek Delegate host setup

Configure DeepSeek Harness (`$DSH_HOME`, default `~/.dsh` or `%USERPROFILE%\.dsh`) once per machine for `opencode-go` (default) and `amr-link` (co-installed alternative). No external proxy or switcher app is required.

## Quick setup (macOS, Linux, Windows)

1. Install Node.js 22+, Git, and DeepSeek Harness:
   ```sh
   npm install -g @deepseek-ai/dsh@0.3.0-rc.3
   dsh --version
   ```
2. Write the four DSH profile patches (`headless`, `acp`, `web`, `desktop`) and link `deepseek-delegate` (plus siblings `pipeline-router` and `dsh-delegate-profile` when present) into `~/.agents/skills/` and `~/.gemini/config/skills/` (directory junctions on Windows):
   ```sh
   node <skill-dir>/scripts/setup-dsh.mjs --mount-agy
   ```
   Optional flags: `--dry-run`, `--provider amr-link`, `--model <id>`, `--base-url <url>`, `--dsh-home <path>`, `--skip-verify`.
3. Add API keys to `$DSH_HOME/.env` (or save them via DSH Settings in `$DSH_HOME/.credentials.yaml`):
   ```env
   OPENCODE_API_KEY=your-opencode-key
   # Optional alternative route:
   AMR_LINK_API_KEY=your-amr-link-key
   ```
   Precedence matches DSH native order: `$DSH_HOME/.credentials.yaml` (`refs:`) -> launching environment -> `$DSH_HOME/.env`.
4. Verify composition and quota:
   ```sh
   dsh --profile headless --dump-config
   node <skill-dir>/scripts/dsd.mjs usage
   ```

## Providers (Flash-only)

| Provider | Default model | Transport / Base URL | Credential env |
| --- | --- | --- | --- |
| `opencode-go` (default) | `deepseek-v4.1-flash` | pi-ai built-in catalog | `OPENCODE_API_KEY` |
| `amr-link` | `deepseek-v4.1-flash-1214` (`deepseek-v4.1-flash`, `deepseek-v4.1-flash-eco` also declared) | `https://amr-link.open-design.ai/v1` (`openai-completions`, `thinkingFormat: deepseek`, `DSD_AMR_LINK_BASE_URL` override) | `AMR_LINK_API_KEY` (fallback: `OPENDESIGN_API_KEY`) |

On Windows, `run-headless.mjs` unwraps npm/pnpm `dsh.cmd` shims to their underlying Node entry when possible; set `DSH_BIN` to override the executable path. Existing config files receive a `.bak` backup before overwrite.
