import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'
import { buildHeadlessPatchYaml } from '../scripts/platform.mjs'

const exec = promisify(execFile)
const dsdScript = fileURLToPath(new URL('../scripts/dsd.mjs', import.meta.url))

test('shipped headless profile patch matches the opencode-go default', async () => {
  const shipped = await readFile(new URL('../profiles/headless/cordis.patch.yml', import.meta.url), 'utf8')
  assert.equal(shipped, buildHeadlessPatchYaml({ provider: 'opencode-go', model: 'deepseek-v4.1-flash' }))
})

test('dsd.mjs run rejects missing and non-regular overlays before launch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-overlay-validation-'))
  try {
    const repo = join(root, 'repo')
    await mkdir(repo)
    await exec('git', ['-C', repo, 'init', '--quiet'])
    const env = {
      ...process.env,
      DEEPSEEK_DELEGATE_HOME: join(root, 'state'),
      DSH_HOME: join(root, 'dsh-home'),
    }
    const run = args => exec(process.execPath, [dsdScript, '-P', repo, ...args], { env })

    await assert.rejects(
      run(['run', 'overlay-task', '--overlay', join(root, 'missing.yml')]),
      error => {
        assert.equal(error.code, 1)
        assert.match(error.stderr, /Overlay file not found/)
        return true
      },
    )
    const directory = join(root, 'overlay-dir')
    await mkdir(directory)
    await assert.rejects(
      run(['run', 'overlay-task', '--overlay', directory]),
      error => {
        assert.equal(error.code, 1)
        assert.match(error.stderr, /Overlay path is not a regular file/)
        return true
      },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('dsd.mjs run forwards --overlay as --patch after headless and records it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-overlay-run-'))
  try {
    const repo = join(root, 'repo')
    const stateHome = join(root, 'state')
    const sourceHome = join(root, 'source-home')
    const bin = join(root, 'bin')
    const logPath = join(root, 'dsh-args.jsonl')
    await mkdir(repo)
    await mkdir(stateHome)
    await mkdir(sourceHome)
    await mkdir(bin)
    await writeFile(join(repo, 'tracked.txt'), 'base\n')
    const git = (...args) => exec('git', ['-C', repo, ...args])
    await git('init', '--quiet')
    await git('add', 'tracked.txt')
    await git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
      '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base')

    const fakeScript = `#!/usr/bin/env node
import('node:fs').then(({ appendFileSync }) => {
  if (process.argv.includes('--version')) {
    console.log('0.3.0-test')
    return
  }
  appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(process.argv.slice(2)) + '\\n')
  console.log(JSON.stringify({ type: 'session', sessionId: 'sess-overlay' }))
  console.log(JSON.stringify({ type: 'final', sessionId: 'sess-overlay', reason: { kind: 'completed' }, text: 'overlay done' }))
})
`
    await writeFile(join(bin, 'dsh'), fakeScript, { mode: 0o700 })
    await writeFile(join(bin, 'dsh-entry.mjs'), fakeScript, { mode: 0o700 })
    await writeFile(join(bin, 'dsh.cmd'), '@ECHO off\r\n"%~dp0node.exe" "%~dp0\\dsh-entry.mjs" %*\r\n')

    const env = {
      ...process.env,
      PATH: bin + delimiter + (process.env.PATH ?? ''),
      DEEPSEEK_DELEGATE_HOME: stateHome,
      DSH_HOME: sourceHome,
      OPENCODE_API_KEY: ['test', 'key', 'placeholder'].join('-'),
    }
    delete env.DSH_BIN
    delete env.DSD_PROVIDER
    delete env.DSD_MODEL

    const { stdout: briefOutput } = await exec(
      process.execPath,
      [dsdScript, '-P', repo, 'new', 'overlay-task', '--kind', 'implement'],
      { env },
    )
    const briefPath = briefOutput.trim()
    const taskDir = dirname(briefPath)
    await writeFile(briefPath, 'Apply the overlay and report status.\n')
    const overlay = join(root, 'task.cordis.patch.yml')
    await writeFile(overlay, '[]\n')
    const overlayReal = await realpath(overlay)

    await exec(
      process.execPath,
      [dsdScript, '-P', repo, 'run', 'overlay-task', '--overlay', overlay, '--max-retries', '0'],
      { env },
    )
    const receipt = JSON.parse(await readFile(join(taskDir, 'attempt-000001', 'run', 'receipt.json'), 'utf8'))
    assert.equal(receipt.completed, true)
    assert.equal(receipt.overlay, overlayReal)

    const logged = (await readFile(logPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    assert.equal(logged.length, 1)
    const args = logged[0]
    const patchIndex = args.indexOf('--patch')
    const headlessIndex = args.indexOf('headless')
    assert.equal(headlessIndex, 0)
    assert.equal(patchIndex, headlessIndex + 1)
    assert.equal(args[patchIndex + 1], overlayReal)
    assert.ok(args.includes('--json'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
