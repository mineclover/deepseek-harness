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

test('defaults to opencode-go/deepseek-v4.1-flash and supports amr-link and custom models', () => {
  const prevProvider = process.env.DSD_PROVIDER
  const prevModel = process.env.DSD_MODEL
  delete process.env.DSD_PROVIDER
  delete process.env.DSD_MODEL
  try {
    const def = resolveProviderSpec()
    assert.equal(def.id, 'opencode-go')
    assert.equal(def.model, 'deepseek-v4.1-flash')
    assert.equal(def.apiKeyEnv, 'OPENCODE_API_KEY')

    const amr = resolveProviderSpec('amr-link')
    assert.equal(amr.id, 'amr-link')
    assert.equal(amr.model, 'deepseek-v4.1-flash-1214')
    assert.equal(amr.apiKeyEnv, 'AMR_LINK_API_KEY')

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
    const { stdout: briefPath } = await exec(process.execPath, [dsdScript, '-P', repo, 'new', 'oc-default-task', '--kind', 'review'], {
      env: { ...process.env, DEEPSEEK_DELEGATE_HOME: state },
    })
    const taskDir = join(briefPath.trim(), '..')
    const taskJson = JSON.parse(await readFile(join(taskDir, 'task.json'), 'utf8'))
    assert.equal(taskJson.provider, 'opencode-go')
    assert.equal(taskJson.model, 'opencode-go/deepseek-v4.1-flash')
    const headlessPatch = await readFile(join(taskDir, 'home', 'profiles', 'headless', 'cordis.patch.yml'), 'utf8')
    assert.equal(headlessPatch, buildHeadlessPatchYaml({ provider: 'opencode-go', model: 'deepseek-v4.1-flash' }))

    const { stdout: amrBrief } = await exec(
      process.execPath,
      [dsdScript, '-P', repo, 'new', 'amr-task', '--kind', 'intake', '--provider', 'amr-link'],
      { env: { ...process.env, DEEPSEEK_DELEGATE_HOME: state } },
    )
    const amrJson = JSON.parse(await readFile(join(amrBrief.trim(), '..', 'task.json'), 'utf8'))
    assert.equal(amrJson.kind, 'intake')
    assert.equal(amrJson.provider, 'amr-link')
    assert.equal(amrJson.model, 'amr-link/deepseek-v4.1-flash-1214')
    const intakeBriefText = await readFile(amrBrief.trim(), 'utf8')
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
    assert.equal(applied.defaultRoute, 'opencode-go/deepseek-v4.1-flash')
    const homePatch = await readFile(join(dshHome, 'cordis.patch.yml'), 'utf8')
    assert.match(homePatch, /provider: amr-link/)
    assert.match(homePatch, /provider: opencode-go/)
    const acpPatch = await readFile(join(dshHome, 'profiles', 'acp', 'cordis.patch.yml'), 'utf8')
    assert.match(acpPatch, /provider: opencode-go/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
