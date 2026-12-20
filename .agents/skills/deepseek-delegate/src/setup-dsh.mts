import { existsSync } from 'node:fs'
import { lstat, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import type { DshSetupSummary, ProviderId, SetupFileStatus, SetupMountStatus } from './contracts.mjs'
import {
  DEFAULT_AMR_LINK_BASE_URL,
  DEFAULT_PROVIDER_ID,
  buildHeadlessPatchYaml,
  buildHomePatchYaml,
  isErrnoException,
  isWindows,
  resolveCredentialValue,
  resolveDshHome,
  resolveProviderSpec,
  spawnDshSync,
} from './platform.mjs'

const skillDir = resolve(fileURLToPath(new URL('..', import.meta.url)))
const routerSkillDir = resolve(skillDir, '..', 'pipeline-router')
const profileSkillDir = resolve(skillDir, '..', 'dsh-delegate-profile')

const usage = `Usage: node setup-dsh.mjs [options]
  --provider opencode-go|amr-link   Default model provider (default: opencode-go)
  --model MODEL                     Default model id (default: deepseek-v4.1-flash for opencode-go)
  --base-url URL                    AMR Link base URL (default: ${DEFAULT_AMR_LINK_BASE_URL})
  --dsh-home PATH                   Override DSH_HOME (default: $DSH_HOME or ~/.dsh)
  --mount-agy                       Link this skill and sibling skills into ~/.agents/skills and ~/.gemini/config/skills
  --skip-verify                     Skip running dsh --profile headless --dump-config
  --dry-run                         Print planned changes without writing files
  -h, --help                        Show help`

function buildAcpPatchYaml({ provider, model }: { provider: ProviderId; model: string }): string {
  return [
    '- id: acp',
    '  config:',
    `    provider: ${provider}`,
    `    model: ${model}`,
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

function buildDesktopPatchYaml({ provider, model }: { provider: ProviderId; model: string }): string {
  return [
    '- id: agent-default-model',
    '  config:',
    `    provider: ${provider}`,
    `    model: ${model}`,
    '    reasoningEffort: max',
    '- id: desktop-product-telemetry',
    '  disabled: true',
    '- id: product-analytics',
    '  disabled: true',
    '',
  ].join('\n')
}

function buildWebPatchYaml({ provider, model }: { provider: ProviderId; model: string }): string {
  return [
    '- id: agent-default-model',
    '  config:',
    `    provider: ${provider}`,
    `    model: ${model}`,
    '    reasoningEffort: max',
    '',
  ].join('\n')
}

async function writeWithBackup(targetPath: string, content: string, dryRun: boolean): Promise<SetupFileStatus> {
  const existing = await readFile(targetPath, 'utf8').catch((error: unknown) => {
    if (isErrnoException(error) && error.code === 'ENOENT') return null
    throw error
  })
  if (existing === content) return { path: targetPath, status: 'unchanged' }
  if (dryRun) return { path: targetPath, status: existing === null ? 'would-create' : 'would-update' }
  await mkdir(dirname(targetPath), { recursive: true, mode: 0o700 })
  if (existing !== null) {
    await writeFile(`${targetPath}.bak`, existing, { mode: 0o600 })
  }
  await writeFile(targetPath, content, { mode: 0o600 })
  return { path: targetPath, status: existing === null ? 'created' : 'updated' }
}

async function mountSkill(sourceDir: string, linkPath: string, dryRun: boolean): Promise<SetupMountStatus> {
  const existing = await lstat(linkPath).catch((error: unknown) => {
    if (isErrnoException(error) && error.code === 'ENOENT') return null
    throw error
  })
  if (dryRun) {
    return { path: linkPath, target: sourceDir, status: existing ? 'would-relink' : 'would-link' }
  }
  await mkdir(dirname(linkPath), { recursive: true })
  if (existing) {
    if (!existing.isSymbolicLink()) {
      return { path: linkPath, target: sourceDir, status: 'skipped-non-symlink' }
    }
    await rm(linkPath, { force: true })
  }
  await symlink(sourceDir, linkPath, isWindows ? 'junction' : 'dir')
  return { path: linkPath, target: sourceDir, status: existing ? 'relinked' : 'linked' }
}

export async function runSetup(argv: string[] = process.argv.slice(2)): Promise<DshSetupSummary | { help: true }> {
  const { values } = parseArgs({
    args: argv,
    options: {
      provider: { type: 'string', default: DEFAULT_PROVIDER_ID },
      model: { type: 'string' },
      'base-url': { type: 'string', default: DEFAULT_AMR_LINK_BASE_URL },
      'dsh-home': { type: 'string' },
      'mount-agy': { type: 'boolean', default: false },
      'skip-verify': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
  if (values.help) {
    console.log(usage)
    return { help: true }
  }
  const route = resolveProviderSpec(values.provider, values.model)
  const dshHome = values['dsh-home']?.trim() ? resolve(values['dsh-home'].trim()) : resolveDshHome(process.env)
  const baseURL = values['base-url'].trim().replace(/\/+$/, '')
  const extraAmrModels = route.id === 'amr-link' ? [route.model] : []

  const plannedFiles: readonly [string, string][] = [
    [join(dshHome, 'cordis.patch.yml'), buildHomePatchYaml({ baseURL, extraAmrModels })],
    [join(dshHome, 'profiles', 'headless', 'cordis.patch.yml'), buildHeadlessPatchYaml({ provider: route.id, model: route.model })],
    [join(dshHome, 'profiles', 'acp', 'cordis.patch.yml'), buildAcpPatchYaml({ provider: route.id, model: route.model })],
    [join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), buildWebPatchYaml({ provider: route.id, model: route.model })],
    [join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml'), buildDesktopPatchYaml({ provider: route.id, model: route.model })],
  ]

  const files: SetupFileStatus[] = []
  for (const [targetPath, content] of plannedFiles) {
    files.push(await writeWithBackup(targetPath, content, values['dry-run']))
  }

  const mounts: SetupMountStatus[] = []
  if (values['mount-agy']) {
    const home = homedir()
    const mountPairs: [string, string][] = [
      [skillDir, join(home, '.agents', 'skills', 'deepseek-delegate')],
      [skillDir, join(home, '.gemini', 'config', 'skills', 'deepseek-delegate')],
    ]
    if (existsSync(join(routerSkillDir, 'SKILL.md'))) {
      mountPairs.push(
        [routerSkillDir, join(home, '.agents', 'skills', 'pipeline-router')],
        [routerSkillDir, join(home, '.gemini', 'config', 'skills', 'pipeline-router')],
      )
    }
    if (existsSync(join(profileSkillDir, 'SKILL.md'))) {
      mountPairs.push(
        [profileSkillDir, join(home, '.agents', 'skills', 'dsh-delegate-profile')],
        [profileSkillDir, join(home, '.gemini', 'config', 'skills', 'dsh-delegate-profile')],
      )
    }
    for (const [sourceDir, target] of mountPairs) {
      mounts.push(await mountSkill(sourceDir, target, values['dry-run']))
    }
  }

  const credentials: Record<ProviderId, boolean> = {
    'amr-link': Boolean(await resolveCredentialValue(dshHome, ['AMR_LINK_API_KEY', 'OPENDESIGN_API_KEY'], process.env)),
    'opencode-go': Boolean(await resolveCredentialValue(dshHome, ['OPENCODE_API_KEY'], process.env)),
  }

  let dshVersion: string | null = null
  let verified: boolean | null = null
  if (!values['skip-verify']) {
    const version = spawnDshSync(['--version'], { encoding: 'utf8' })
    if (version.status === 0) {
      dshVersion = version.stdout.trim()
      if (!values['dry-run']) {
        const check = spawnDshSync(['--profile', 'headless', '--dump-config'], {
          encoding: 'utf8',
          env: { ...process.env, DSH_HOME: dshHome, DSH_TELEMETRY_DISABLED: '1' },
        })
        verified = check.status === 0
      }
    }
  }

  const summary: DshSetupSummary = {
    platform: process.platform,
    dshHome,
    defaultRoute: `${route.id}/${route.model}`,
    amrLinkBaseURL: baseURL,
    dryRun: values['dry-run'],
    dshVersion,
    verified,
    credentialsConfigured: credentials,
    files,
    ...(mounts.length ? { mounts } : {}),
  }
  console.log(JSON.stringify(summary, null, 2))
  if (!credentials[route.id]) {
    console.error(
      `\nNote: Configure ${route.apiKeyEnv} in ${join(dshHome, '.env')} (or ${join(dshHome, '.credentials.yaml')} / environment) before running tasks on ${route.id}.`,
    )
  }
  return summary
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runSetup().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
