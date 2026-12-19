import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'

const exec = promisify(execFile)
const cli = fileURLToPath(new URL('../scripts/dsd.mjs', import.meta.url))

async function setupRepo() {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-feedback-'))
  const repo = join(root, 'repo')
  const stateHome = join(root, 'state')
  const bin = join(root, 'bin')
  await mkdir(repo)
  await mkdir(stateHome)
  await mkdir(bin)
  const git = (...args) => exec('git', ['-C', repo, ...args])
  await git('init', '--quiet')
  await writeFile(join(repo, 'allowed.txt'), 'base\n')
  await writeFile(join(repo, 'other.txt'), 'base\n')
  await git('add', 'allowed.txt', 'other.txt')
  await git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base')
  // Pre-existing dirty tracked and untracked files unrelated to worker runs.
  await writeFile(join(repo, 'other.txt'), 'preexisting wip\n')
  await writeFile(join(repo, '.DS_Store'), 'finder\n')

  const fakeScript = `#!/usr/bin/env node
    import('node:fs').then(({ readFileSync, writeFileSync }) => {
      if (process.argv.includes('--version')) return console.log('test-version')
      if (process.argv.includes('--dump-config')) return console.log('{}')
      const prompt = readFileSync(0, 'utf8')
      console.log(JSON.stringify({ type: 'session', sessionId: 'sess-feedback' }))
      console.log(JSON.stringify({ type: 'status', phase: 'step_start', turn: 1, step: 2 }))
      console.log(JSON.stringify({ type: 'tool_call', tool: 'write' }))
      if (prompt.includes('EDIT_ALLOWED')) writeFileSync('allowed.txt', 'worker update\\n')
      if (prompt.includes('EDIT_OUT_OF_SCOPE')) writeFileSync('forbidden.txt', 'leak\\n')
      console.log(JSON.stringify({ type: 'final', sessionId: 'sess-feedback', reason: { kind: 'completed' }, text: 'done' }))
    })
  `
  await writeFile(join(bin, 'dsh'), fakeScript, { mode: 0o700 })
  await writeFile(join(bin, 'dsh-entry.mjs'), fakeScript, { mode: 0o700 })
  await writeFile(join(bin, 'dsh.cmd'), '@ECHO off\r\n"%~dp0node.exe" "%~dp0\\dsh-entry.mjs" %*\r\n')

  const env = {
    ...process.env,
    PATH: bin + delimiter + process.env.PATH,
    DEEPSEEK_DELEGATE_HOME: stateHome,
    AMR_LINK_API_KEY: ['test', 'key', 'placeholder'].join('-'),
  }
  return { root, repo, env }
}

test('changedFiles excludes preexisting dirty files, allow-path fails closed, and status reports progress', async () => {
  const { root, repo, env } = await setupRepo()
  try {
    const runCli = args => exec(process.execPath, [cli, '-P', repo, ...args], { env })

    // 1. In-scope edit: excludes preexisting other.txt and .DS_Store from changedFiles & worker-delta.patch.
    const { stdout: okBrief } = await runCli(['new', 'scope-ok', '--kind', 'implement'])
    await writeFile(okBrief.trim(), 'EDIT_ALLOWED\n')
    await runCli(['run', 'scope-ok', '--allow-path', 'allowed.txt', '--max-retries', '0'])
    const { stdout: okResultOut } = await runCli(['result', 'scope-ok'])
    const okJson = JSON.parse(okResultOut.split('\n\nWorker report')[0])
    assert.deepEqual(okJson.changedFiles, ['allowed.txt'])
    assert.equal(okJson.scopeViolations, undefined)
    assert.match(okJson.diffStat, /allowed\.txt/)
    assert.doesNotMatch(okJson.diffStat, /other\.txt/)
    assert.match(okResultOut, /worker-delta\.patch/)
    const delta = await readFile(join(okJson.attempt, 'run', 'worker-delta.patch'), 'utf8')
    assert.match(delta, /allowed\.txt/)
    assert.doesNotMatch(delta, /other\.txt/)

    // 2. Live progress extraction works even after run completes if receipt is removed (simulating active run).
    const statusJson = JSON.parse((await runCli(['status', 'scope-ok'])).stdout)
    assert.equal(statusJson.state, 'completed')
    assert.deepEqual(statusJson.changedFiles, ['allowed.txt'])
    await rm(join(okJson.attempt, 'run', 'receipt.json'))
    const liveJson = JSON.parse((await runCli(['status', 'scope-ok'])).stdout)
    assert.equal(liveJson.progress.turn, 1)
    assert.equal(liveJson.progress.step, 2)
    assert.equal(liveJson.progress.toolCount, 1)
    assert.equal(liveJson.progress.lastTool, 'write')
    assert.equal(typeof liveJson.progress.lastEventAt, 'string')

    // 3. Out-of-scope edit fails closed with scopeViolations.
    const { stdout: badBrief } = await runCli(['new', 'scope-bad', '--kind', 'implement'])
    await writeFile(badBrief.trim(), 'EDIT_OUT_OF_SCOPE\n')
    await assert.rejects(
      runCli(['run', 'scope-bad', '--allow-path', 'allowed.txt', '--max-retries', '0']),
      error => error.code === 1,
    )
    const badTaskDir = join(badBrief.trim(), '..')
    const badReceipt = JSON.parse(await readFile(join(badTaskDir, 'attempt-000001', 'run', 'receipt.json'), 'utf8'))
    assert.equal(badReceipt.completed, false)
    assert.deepEqual(badReceipt.changedFiles, ['forbidden.txt'])
    assert.deepEqual(badReceipt.scopeViolations, ['forbidden.txt'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
