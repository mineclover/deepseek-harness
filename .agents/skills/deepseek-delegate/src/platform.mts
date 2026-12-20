import {
  execFileSync,
  spawn,
  spawnSync,
  type ChildProcess,
  type SpawnOptions,
  type SpawnSyncOptionsWithStringEncoding,
  type SpawnSyncReturns,
} from 'node:child_process'
import { accessSync, constants, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseEnv } from 'node:util'
import {
  DEFAULT_AMR_LINK_BASE_URL,
  DEFAULT_PROVIDER_ID,
  type CredentialResolution,
  type ProviderId,
  type ProviderKeyEnv,
  type ProviderSpec,
  type ResolvedCommand,
  type ResolvedProviderRoute,
} from './contracts.mjs'

export { DEFAULT_AMR_LINK_BASE_URL, DEFAULT_PROVIDER_ID }

export const isWindows: boolean = process.platform === 'win32'

export const PROVIDERS: Readonly<Record<ProviderId, ProviderSpec>> = {
  'amr-link': {
    id: 'amr-link',
    displayName: 'AMR Link (OpenDesign)',
    apiKeyEnv: 'AMR_LINK_API_KEY',
    fallbackKeyEnvs: ['OPENDESIGN_API_KEY'],
    defaultModel: 'deepseek-v4.1-flash-1214',
    baseURL: DEFAULT_AMR_LINK_BASE_URL,
  },
  'opencode-go': {
    id: 'opencode-go',
    displayName: 'OpenCode Go',
    apiKeyEnv: 'OPENCODE_API_KEY',
    fallbackKeyEnvs: [],
    defaultModel: 'deepseek-v4.1-flash',
  },
}

export const ALL_PROVIDER_KEY_ENVS: readonly ProviderKeyEnv[] = [
  'AMR_LINK_API_KEY',
  'OPENDESIGN_API_KEY',
  'OPENCODE_API_KEY',
]

export function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}

export function isProviderId(value: string): value is ProviderId {
  return Object.hasOwn(PROVIDERS, value)
}

export function resolveProviderSpec(providerName?: string, modelName?: string): ResolvedProviderRoute {
  const providerId = (providerName || process.env.DSD_PROVIDER || DEFAULT_PROVIDER_ID).trim()
  if (!isProviderId(providerId)) {
    throw new Error(`Unsupported provider "${providerId}". Choose from: ${Object.keys(PROVIDERS).join(', ')}`)
  }
  const spec = PROVIDERS[providerId]
  const model = (modelName || process.env.DSD_MODEL || spec.defaultModel).trim()
  if (!model || !/^[A-Za-z0-9._:/-]+$/.test(model)) {
    throw new Error(`Invalid model id "${model}"`)
  }
  return { ...spec, model }
}

export function defaultStateRoot(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const explicit = env.DEEPSEEK_DELEGATE_HOME?.trim()
  if (explicit) return resolve(explicit)
  if (env.XDG_STATE_HOME?.trim()) return resolve(env.XDG_STATE_HOME.trim(), 'deepseek-delegate')
  if (platform === 'win32' && env.LOCALAPPDATA?.trim()) {
    return resolve(env.LOCALAPPDATA.trim(), 'deepseek-delegate')
  }
  return resolve(home, '.local', 'state', 'deepseek-delegate')
}

export function resolveDshHome(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  return resolve(env.DSH_HOME?.trim() || join(home, '.dsh'))
}

export function isPathWithin(
  parent: string,
  candidate: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const normalizedParent = platform === 'win32' ? parent.toLowerCase() : parent
  const normalizedCandidate = platform === 'win32' ? candidate.toLowerCase() : candidate
  const child = relative(normalizedParent, normalizedCandidate)
  return !isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`)
}

export function pathsEqual(
  left: string,
  right: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

export function normalizeGitObjectDir(objectDir: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? objectDir.replaceAll('\\', '/') : objectDir
}

const POSIX_SAFE_ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'TERM', 'DSH_BIN']
const WINDOWS_SAFE_ENV = [
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'COMSPEC', 'WINDIR', 'OS', 'NUMBER_OF_PROCESSORS',
  'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA',
  'TEMP', 'TMP', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMDATA', 'SYSTEMDRIVE',
  'LANG', 'TERM', 'DSH_BIN',
]

export function safeBaseEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const allowed = new Set(platform === 'win32' ? WINDOWS_SAFE_ENV : POSIX_SAFE_ENV)
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue
    const lookup = platform === 'win32' ? key.toUpperCase() : key
    if (allowed.has(lookup)) out[key] = value
  }
  return out
}

const ESCAPE_MAP: Readonly<Record<string, string>> = {
  '"': '"',
  '\\': '\\',
  n: '\n',
  t: '\t',
  r: '\r',
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    const inner = trimmed.slice(1, -1)
    return trimmed.startsWith('"')
      ? inner.replace(/\\(["\\ntr])/g, (_, ch: string) => ESCAPE_MAP[ch] ?? ch)
      : inner.replace(/''/g, "'")
  }
  return trimmed
}

/**
 * Parse the top-level `refs:` mapping from DSH's `.credentials.yaml` without external dependencies.
 */
export function parseCredentialsYamlRefs(text: string): Record<string, string> {
  const refs: Record<string, string> = Object.create(null)
  if (!text) return refs
  let inRefs = false
  let refIndent: number | null = null
  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trimStart().startsWith('#')) continue
    const indent = rawLine.length - rawLine.trimStart().length
    if (indent === 0) {
      inRefs = /^refs\s*:\s*$/.test(rawLine.trim())
      refIndent = null
      continue
    }
    if (!inRefs) continue
    if (refIndent === null) refIndent = indent
    if (indent !== refIndent) continue
    const match = rawLine.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.+)$/)
    if (!match) continue
    const value = unquoteYamlScalar(match[2])
    if (value) refs[match[1]] = value
  }
  return refs
}

/**
 * Resolve a credential reference using DSH's precedence:
 * `$DSH_HOME/.credentials.yaml` (`refs`) > launch environment > `$DSH_HOME/.env`.
 */
export async function resolveCredentialValue(
  sourceHome: string,
  keyNames: string | readonly string[],
  launchEnv: NodeJS.ProcessEnv = process.env,
): Promise<CredentialResolution | null> {
  const names = typeof keyNames === 'string' ? [keyNames] : keyNames
  const credentialsText = await readFile(join(sourceHome, '.credentials.yaml'), 'utf8').catch((error: unknown) => {
    if (isErrnoException(error) && error.code === 'ENOENT') return ''
    throw error
  })
  const refs = parseCredentialsYamlRefs(credentialsText)
  for (const name of names) {
    if (refs[name]?.trim()) return { key: refs[name].trim(), source: 'credentials.yaml', ref: name }
  }
  for (const name of names) {
    const value = launchEnv[name]?.trim()
    if (value) return { key: value, source: 'env', ref: name }
  }
  const dotenvText = await readFile(join(sourceHome, '.env'), 'utf8').catch((error: unknown) => {
    if (isErrnoException(error) && error.code === 'ENOENT') return ''
    throw error
  })
  const parsedDotenv = dotenvText ? parseEnv(dotenvText) : {}
  for (const name of names) {
    const value = parsedDotenv[name]?.trim()
    if (value) return { key: value, source: '.env', ref: name }
  }
  return null
}

function fileExists(candidate: string): boolean {
  try {
    accessSync(candidate, constants.F_OK)
    return true
  } catch (error) {
    // Missing or inaccessible PATH entry; continue scanning remaining directories.
    void error
    return false
  }
}

/**
 * Extract the Node entrypoint from an npm/pnpm Windows `.cmd` shim when present,
 * so Node can invoke it directly without `cmd.exe` quoting hazards.
 */
export function parseNpmCmdShimTarget(shimPath: string, shimContent: string): string | null {
  const dir = dirname(shimPath)
  const patterns = [
    /"%dp0%\\([^"]+\.(?:cjs|mjs|js))"/i,
    /"%~dp0\\?([^"]+\.(?:cjs|mjs|js))"/i,
    /%~dp0\\?([^\s"']+\.(?:cjs|mjs|js))/i,
  ]
  for (const pattern of patterns) {
    const match = shimContent.match(pattern)
    if (!match) continue
    const target = resolve(dir, match[1].replaceAll('\\', sep))
    if (fileExists(target)) return target
  }
  return null
}

function findInPath(
  commandName: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const pathKey = Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH'
  const rawPath = env[pathKey] ?? ''
  const dirs = rawPath.split(delimiter).filter(Boolean)
  const exts = platform === 'win32'
    ? (env.PATHEXT || env.PathExt || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : ['']
  const hasExt = platform === 'win32' && /\.[a-z0-9]+$/i.test(commandName)
  for (const dir of dirs) {
    if (hasExt) {
      const candidate = join(dir, commandName)
      if (fileExists(candidate)) return candidate
      continue
    }
    for (const ext of exts) {
      const candidate = join(dir, commandName + (platform === 'win32' ? ext.toLowerCase() : ext))
      if (fileExists(candidate)) return candidate
      if (platform === 'win32') {
        const upperCandidate = join(dir, commandName + ext.toUpperCase())
        if (fileExists(upperCandidate)) return upperCandidate
      }
    }
  }
  return null
}

function unwrapOrCmd(shimPath: string, args: readonly string[]): ResolvedCommand {
  try {
    const content = readFileSync(shimPath, 'utf8')
    const target = parseNpmCmdShimTarget(shimPath, content)
    if (target) return { command: process.execPath, args: [target, ...args] }
  } catch (error) {
    // Fall back to cmd.exe when shim cannot be read directly.
    void error
  }
  const comspec = process.env.ComSpec || process.env.COMSPEC || 'cmd.exe'
  return { command: comspec, args: ['/d', '/c', shimPath, ...args] }
}

/**
 * Resolve how to execute `dsh` on the current platform without shell injection.
 * On Windows, unwraps npm/pnpm `.cmd` shims to `[process.execPath, target.js, ...args]` when possible.
 */
export function resolveDshCommand(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): ResolvedCommand {
  const override = env.DSH_BIN?.trim()
  if (override) {
    if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(override)) {
      return unwrapOrCmd(override, args)
    }
    return { command: override, args: [...args] }
  }
  if (platform !== 'win32') return { command: 'dsh', args: [...args] }
  const resolved = findInPath('dsh', env, platform)
  if (!resolved) return { command: 'dsh', args: [...args] }
  if (/\.(?:cmd|bat)$/i.test(resolved)) return unwrapOrCmd(resolved, args)
  return { command: resolved, args: [...args] }
}

export function spawnDsh(args: readonly string[], options?: SpawnOptions): ChildProcess {
  const resolved = resolveDshCommand(args, options?.env ?? process.env)
  return spawn(resolved.command, resolved.args, options ?? {})
}

export function spawnDshSync(
  args: readonly string[],
  options: SpawnSyncOptionsWithStringEncoding,
): SpawnSyncReturns<string> {
  const resolved = resolveDshCommand(args, options.env ?? process.env)
  return spawnSync(resolved.command, resolved.args, options)
}

/**
 * Check whether an active runner PID is still alive and matches the expected script and run directory.
 */
export function isProcessMatching(
  pid: number,
  expectedFragments: readonly string[],
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    if (platform === 'win32') {
      try {
        process.kill(pid, 0)
      } catch (error) {
        if (isErrnoException(error) && error.code === 'ESRCH') return false
      }
      const query = `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`
      const invocation = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 4000,
      }).toLowerCase()
      return expectedFragments.every(fragment => invocation.includes(fragment.toLowerCase()))
    }
    const invocation = execFileSync('ps', ['-ww', '-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return expectedFragments.every(fragment => invocation.includes(fragment))
  } catch (error) {
    // Process exited or command inspection failed; treat as inactive.
    void error
    return false
  }
}

export function buildHomePatchYaml({
  baseURL = DEFAULT_AMR_LINK_BASE_URL,
  extraAmrModels = [],
}: {
  baseURL?: string
  extraAmrModels?: readonly string[]
} = {}): string {
  const knownAmrModels = new Set([
    'deepseek-v4.1-flash-1214',
    'deepseek-v4.1-flash',
    'deepseek-v4.1-flash-eco',
  ])
  const customModelsYaml = extraAmrModels
    .filter(id => id && !knownAmrModels.has(id))
    .map(id => [
      `          - id: ${id}`,
      `            name: ${id}`,
      '            input:',
      '              - text',
      '            contextWindow: 1048000',
      '            maxTokens: 128000',
      '            reasoningEfforts:',
      '              off:',
      '              low: low',
      '              high: high',
      '              max: max',
    ].join('\n'))
    .join('\n')

  return [
    '- insert:',
    '    - id: llm-pi-ai-amr-link',
    "      name: '@deepseek-ai/dsh-llm-pi-ai/provider'",
    '      config:',
    '        provider: amr-link',
    '        displayName: AMR Link (OpenDesign)',
    '        apiKeyEnv: AMR_LINK_API_KEY',
    '        api: openai-completions',
    `        baseURL: ${baseURL}`,
    '        compat:',
    '          supportsStore: false',
    '          supportsDeveloperRole: false',
    '          maxTokensField: max_tokens',
    '          requiresReasoningContentOnAssistantMessages: true',
    '          thinkingFormat: deepseek',
    '        models:',
    '          - id: deepseek-v4.1-flash-1214',
    '            name: DeepSeek V4.1 Flash (1214)',
    '            input:',
    '              - text',
    '              - image',
    '            contextWindow: 1048000',
    '            maxTokens: 32000',
    '            reasoningEfforts:',
    '              off:',
    '              low: low',
    '              high: high',
    '              max: max',
    '          - id: deepseek-v4.1-flash',
    '            name: DeepSeek V4.1 Flash',
    '            input:',
    '              - text',
    '              - image',
    '            contextWindow: 1048000',
    '            maxTokens: 128000',
    '            reasoningEfforts:',
    '              off:',
    '              low: low',
    '              high: high',
    '              max: max',
    '          - id: deepseek-v4.1-flash-eco',
    '            name: DeepSeek V4.1 Flash Eco',
    '            input:',
    '              - text',
    '            contextWindow: 1048000',
    '            maxTokens: 128000',
    '            reasoningEfforts:',
    '              off:',
    '              low: low',
    '              high: high',
    '              max: max',
    ...(customModelsYaml ? [customModelsYaml] : []),
    '    - id: llm-pi-ai-opencode-go',
    "      name: '@deepseek-ai/dsh-llm-pi-ai/provider'",
    '      config:',
    '        provider: opencode-go',
    '        apiKeyEnv: OPENCODE_API_KEY',
    '        models:',
    '          - id: deepseek-v4.1-flash',
    '',
    '- id: otel',
    '  disabled: true',
    '- id: session-telemetry-otel',
    '  disabled: true',
    '- id: session-log-deepseek',
    '  disabled: true',
    '  config:',
    '    enabled: false',
    '- id: plugin-package-inventory-deepseek',
    '  config:',
    '    enabled: false',
    '',
  ].join('\n')
}

export function buildHeadlessPatchYaml({ provider, model }: { provider: ProviderId; model: string }): string {
  return [
    '- id: agent-default-model',
    '  config:',
    `    provider: ${provider}`,
    `    model: ${model}`,
    '    reasoningEffort: max',
    '- id: llm-deepseek',
    '  disabled: true',
    '- id: llm-deepseek-account',
    '  disabled: true',
    '',
  ].join('\n')
}
