import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'
import { buildHeadlessPatchYaml } from '../scripts/platform.mjs'
import { readBatch, validateBatch } from '../scripts/batch.mjs'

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

test('batch validates and resolves per-task overlay relative to manifest directory', async () => {
  assert.throws(
    () => validateBatch({
      id: 'bad-overlay',
      tasks: [{ id: 'a', project: 'repo', checkout: 'repo', brief: 'a.md', overlay: '   ' }],
    }),
    /Invalid overlay/,
  )
  assert.throws(
    () => validateBatch({
      id: 'non-string-overlay',
      tasks: [{ id: 'a', project: 'repo', checkout: 'repo', brief: 'a.md', overlay: 42 }],
    }),
    /Invalid overlay/,
  )

  const root = await mkdtemp(join(tmpdir(), 'deepseek-batch-overlay-read-'))
  try {
    const repo = join(root, 'repo')
    const manifestDir = join(root, 'manifests')
    await mkdir(repo)
    await mkdir(manifestDir)
    await exec('git', ['-C', repo, 'init', '--quiet'])
    const brief = join(manifestDir, 'brief.md')
    const overlay = join(manifestDir, 'task.cordis.patch.yml')
    const missingManifest = join(manifestDir, 'missing.json')
    const dirManifest = join(manifestDir, 'dir.json')
    const validManifest = join(manifestDir, 'valid.json')
    const overlayDir = join(manifestDir, 'overlay-dir')
    await mkdir(overlayDir)
    await writeFile(brief, 'Check overlay.\n')
    await writeFile(overlay, '[]\n')
    const repoRootFn = async dir => (await exec('git', ['-C', dir, 'rev-parse', '--show-toplevel'])).stdout.trim()

    await writeFile(missingManifest, JSON.stringify({
      id: 'ov-missing',
      tasks: [{ id: 'a', project: '../repo', checkout: '../repo', brief: 'brief.md', overlay: 'nope.yml' }],
    }))
    await assert.rejects(readBatch(missingManifest, repoRootFn), /Overlay file not found/)

    await writeFile(dirManifest, JSON.stringify({
      id: 'ov-dir',
      tasks: [{ id: 'a', project: '../repo', checkout: '../repo', brief: 'brief.md', overlay: 'overlay-dir' }],
    }))
    await assert.rejects(readBatch(dirManifest, repoRootFn), /Overlay path is not a regular file/)

    await writeFile(validManifest, JSON.stringify({
      id: 'ov-valid',
      tasks: [{ id: 'a', project: '../repo', checkout: '../repo', brief: 'brief.md', overlay: 'task.cordis.patch.yml' }],
    }))
    const batch = await readBatch(validManifest, repoRootFn)
    assert.equal(batch.tasks[0].overlay, await realpath(overlay))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('dsd.mjs batch forwards per-task overlay as --patch and skips it when unset', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-batch-overlay-run-'))
  try {
    const repo = join(root, 'repo')
    const stateHome = join(root, 'state')
    const sourceHome = join(root, 'source-home')
    const bin = join(root, 'bin')
    const manifestDir = join(root, 'manifests')
    const logPath = join(root, 'dsh-args.jsonl')
    await mkdir(repo)
    await mkdir(stateHome)
    await mkdir(sourceHome)
    await mkdir(bin)
    await mkdir(manifestDir)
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
  console.log(JSON.stringify({ type: 'session', sessionId: 'sess-batch-overlay' }))
  console.log(JSON.stringify({ type: 'final', sessionId: 'sess-batch-overlay', reason: { kind: 'completed' }, text: 'batch overlay done' }))
})
`
    await writeFile(join(bin, 'dsh'), fakeScript, { mode: 0o700 })
    await writeFile(join(bin, 'dsh-entry.mjs'), fakeScript, { mode: 0o700 })
    await writeFile(join(bin, 'dsh.cmd'), '@ECHO off\r\n"%~dp0node.exe" "%~dp0\\dsh-entry.mjs" %*\r\n')

    const briefA = join(manifestDir, 'a.md')
    const briefB = join(manifestDir, 'b.md')
    const overlay = join(manifestDir, 'task.cordis.patch.yml')
    const manifest = join(manifestDir, 'batch.json')
    await writeFile(briefA, 'Task with overlay.\n')
    await writeFile(briefB, 'Task without overlay.\n')
    await writeFile(overlay, '[]\n')
    const overlayReal = await realpath(overlay)
    await writeFile(manifest, JSON.stringify({
      id: 'batch-ov-test',
      tasks: [
        { id: 'with-ov', project: '../repo', checkout: '../repo', brief: 'a.md', kind: 'review', overlay: 'task.cordis.patch.yml', maxRetries: 0 },
        { id: 'no-ov', project: '../repo', checkout: '../repo', brief: 'b.md', kind: 'review', dependsOn: ['with-ov'], maxRetries: 0 },
      ],
    }))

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

    const { stdout } = await exec(process.execPath, [dsdScript, 'batch', manifest], { env })
    const report = JSON.parse(stdout)
    assert.equal(report.state, 'passed')
    const withOv = report.tasks.find(t => t.id === 'with-ov')
    const noOv = report.tasks.find(t => t.id === 'no-ov')
    assert.equal(JSON.parse(await readFile(join(withOv.runDir, 'receipt.json'), 'utf8')).overlay, overlayReal)
    assert.equal(JSON.parse(await readFile(join(noOv.runDir, 'receipt.json'), 'utf8')).overlay, undefined)

    const logged = (await readFile(logPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    assert.equal(logged.length, 2)
    assert.equal(logged[0][0], 'headless')
    assert.equal(logged[0][1], '--patch')
    assert.equal(logged[0][2], overlayReal)
    assert.ok(!logged[1].includes('--patch'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
