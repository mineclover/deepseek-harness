import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'
import {
  buildHeadlessPatchYaml,
  buildHomePatchYaml,
  defaultStateRoot,
  normalizeGitObjectDir,
  parseCredentialsYamlRefs,
  parseNpmCmdShimTarget,
  resolveCredentialValue,
  resolveProviderSpec,
  safeBaseEnv,
} from '../scripts/platform.mjs'
import { runSetup } from '../scripts/setup-dsh.mjs'

const exec = promisify(execFile)
const dsdScript = fileURLToPath(new URL('../scripts/dsd.mjs', import.meta.url))

test('defaults to amr-link/deepseek-v4.1-flash-1214 and supports opencode-go and custom models', () => {
  const prevProvider = process.env.DSD_PROVIDER
  const prevModel = process.env.DSD_MODEL
  delete process.env.DSD_PROVIDER
  delete process.env.DSD_MODEL
  try {
    const def = resolveProviderSpec()
    assert.equal(def.id, 'amr-link')
    assert.equal(def.model, 'deepseek-v4.1-flash-1214')
    assert.equal(def.apiKeyEnv, 'AMR_LINK_API_KEY')

    const oc = resolveProviderSpec('opencode-go')
    assert.equal(oc.id, 'opencode-go')
    assert.equal(oc.apiKeyEnv, 'OPENCODE_API_KEY')

    const custom = resolveProviderSpec('amr-link', 'deepseek-chat')
    assert.equal(custom.model, 'deepseek-chat')
    const yaml = buildHomePatchYaml({ extraAmrModels: [custom.model] })
    assert.match(yaml, /baseURL: https:\/\/amr-link\.open-design\.ai\/v1/)
    assert.match(yaml, /thinkingFormat: deepseek/)
    assert.match(yaml, /id: deepseek-chat/)
    assert.match(yaml, /id: llm-pi-ai-opencode-go/)
    assert.doesNotMatch(yaml, /deepseek-v4-pro/)
  } finally {
    if (prevProvider !== undefined) process.env.DSD_PROVIDER = prevProvider
    if (prevModel !== undefined) process.env.DSD_MODEL = prevModel
  }
})

test('resolves credentials in DSH precedence: .credentials.yaml > env > .env', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-cred-'))
  try {
    await writeFile(join(root, '.env'), 'AMR_LINK_API_KEY=from-dotenv\n')
    const fromDotenv = await resolveCredentialValue(root, ['AMR_LINK_API_KEY', 'OPENDESIGN_API_KEY'], {})
    assert.deepEqual(fromDotenv, { key: 'from-dotenv', source: '.env', ref: 'AMR_LINK_API_KEY' })

    const fromEnv = await resolveCredentialValue(root, ['AMR_LINK_API_KEY'], { AMR_LINK_API_KEY: 'from-env' })
    assert.deepEqual(fromEnv, { key: 'from-env', source: 'env', ref: 'AMR_LINK_API_KEY' })

    await writeFile(join(root, '.credentials.yaml'), [
      'refs:',
      '  AMR_LINK_API_KEY: "from-yaml"',
      '  OPENCODE_API_KEY: \'oc-yaml\'',
      'records:',
      '  other: ignored',
      '',
    ].join('\n'))
    const fromYaml = await resolveCredentialValue(root, ['AMR_LINK_API_KEY'], { AMR_LINK_API_KEY: 'from-env' })
    assert.deepEqual(fromYaml, { key: 'from-yaml', source: 'credentials.yaml', ref: 'AMR_LINK_API_KEY' })

    const parsed = parseCredentialsYamlRefs('refs:\n  OPENCODE_API_KEY: \'oc-yaml\'\n')
    assert.equal(parsed.OPENCODE_API_KEY, 'oc-yaml')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Windows helpers preserve required env vars, LOCALAPPDATA state root, and unwrap .cmd shims', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-win-'))
  try {
    const winEnv = safeBaseEnv({
      Path: 'C:\\Windows\\System32',
      SystemRoot: 'C:\\Windows',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      USERPROFILE: 'C:\\Users\\dev',
      LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
      SECRET_TOKEN: 'must-not-leak',
    }, 'win32')
    assert.equal(winEnv.Path, 'C:\\Windows\\System32')
    assert.equal(winEnv.SystemRoot, 'C:\\Windows')
    assert.equal(winEnv.USERPROFILE, 'C:\\Users\\dev')
    assert.equal(winEnv.SECRET_TOKEN, undefined)

    const state = defaultStateRoot({ LOCALAPPDATA: join(root, 'LocalAppData') }, 'win32', root)
    assert.equal(state, join(root, 'LocalAppData', 'deepseek-delegate'))
    assert.equal(normalizeGitObjectDir('C:\\repo\\.git\\objects', 'win32'), 'C:/repo/.git/objects')

    const binDir = join(root, 'npm')
    const cliDir = join(binDir, 'node_modules', '@deepseek-ai', 'dsh', 'bin')
    await mkdir(cliDir, { recursive: true })
    const entry = join(cliDir, 'dsh.mjs')
    await writeFile(entry, 'console.log("ok")\n')
    const shimPath = join(binDir, 'dsh.cmd')
    const shimContent = '@ECHO off\r\n"%dp0%\\node.exe" "%dp0%\\node_modules\\@deepseek-ai\\dsh\\bin\\dsh.mjs" %*\r\n'
    assert.equal(parseNpmCmdShimTarget(shimPath, shimContent), entry)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('dsd.mjs new generates task-local AMR Link and OpenCode Go patches cleanly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-dsd-'))
  try {
    const repo = join(root, 'repo')
    const state = join(root, 'state')
    await mkdir(repo)
    await exec('git', ['-C', repo, 'init', '--quiet'])
    const { stdout: briefPath } = await exec(process.execPath, [dsdScript, '-P', repo, 'new', 'amr-task', '--kind', 'review'], {
      env: { ...process.env, DEEPSEEK_DELEGATE_HOME: state },
    })
    const taskDir = join(briefPath.trim(), '..')
    const taskJson = JSON.parse(await readFile(join(taskDir, 'task.json'), 'utf8'))
    assert.equal(taskJson.provider, 'amr-link')
    assert.equal(taskJson.model, 'amr-link/deepseek-v4.1-flash-1214')
    const headlessPatch = await readFile(join(taskDir, 'home', 'profiles', 'headless', 'cordis.patch.yml'), 'utf8')
    assert.equal(headlessPatch, buildHeadlessPatchYaml({ provider: 'amr-link', model: 'deepseek-v4.1-flash-1214' }))

    const { stdout: ocBrief } = await exec(
      process.execPath,
      [dsdScript, '-P', repo, 'new', 'oc-task', '--kind', 'intake', '--provider', 'opencode-go'],
      { env: { ...process.env, DEEPSEEK_DELEGATE_HOME: state } },
    )
    const ocJson = JSON.parse(await readFile(join(ocBrief.trim(), '..', 'task.json'), 'utf8'))
    assert.equal(ocJson.kind, 'intake')
    assert.equal(ocJson.provider, 'opencode-go')
    assert.equal(ocJson.model, 'opencode-go/deepseek-v4.1-flash')
    const intakeBriefText = await readFile(ocBrief.trim(), 'utf8')
    assert.match(intakeBriefText, /Decision Intake & Refinement Brief/)
    assert.match(intakeBriefText, /Open decisions for User/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('setup-dsh.mjs writes all four DSH profiles and supports dry-run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-setup-'))
  try {
    const dshHome = join(root, '.dsh')
    const dry = await runSetup(['--dsh-home', dshHome, '--dry-run', '--skip-verify'])
    assert.equal(dry.dryRun, true)
    assert.equal(dry.files.every(file => file.status === 'would-create'), true)

    const applied = await runSetup(['--dsh-home', dshHome, '--skip-verify'])
    assert.equal(applied.dryRun, false)
    assert.equal(applied.defaultRoute, 'amr-link/deepseek-v4.1-flash-1214')
    const homePatch = await readFile(join(dshHome, 'cordis.patch.yml'), 'utf8')
    assert.match(homePatch, /provider: amr-link/)
    assert.match(homePatch, /provider: opencode-go/)
    const acpPatch = await readFile(join(dshHome, 'profiles', 'acp', 'cordis.patch.yml'), 'utf8')
    assert.match(acpPatch, /provider: amr-link/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
