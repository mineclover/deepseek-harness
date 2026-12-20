import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'
import { classifyRetryDecision, parseRetryPolicy, retryBackoffMs } from '../scripts/retry.mjs'

const exec = promisify(execFile)
const dsdScript = fileURLToPath(new URL('../scripts/dsd.mjs', import.meta.url))

function baseReceipt(overrides = {}) {
  return {
    profile: 'headless',
    version: '0.3.0-rc.3',
    checkout: '/tmp/checkout',
    dshHome: '/tmp/dsh',
    permissionMode: 'workspace-write',
    baseCommit: 'abc123',
    headAfter: 'abc123',
    exitCode: 1,
    signal: null,
    sessionId: 'session-1',
    finalSessionId: undefined,
    finalReason: null,
    finalErrorCode: null,
    finalCount: 0,
    malformedLines: 0,
    tools: {},
    completed: false,
    ...overrides,
  }
}

test('classifyRetryDecision distinguishes resumable premature exit, fresh crash, and non-retryable failures', () => {
  const resumeIncomplete = classifyRetryDecision({
    kind: 'implement',
    outcome: { exitCode: 1, signal: null },
    receipt: baseReceipt({ sessionId: 'sess-1', finalCount: 0 }),
  })
  assert.deepEqual(resumeIncomplete, { shouldRetry: true, mode: 'resume', reason: 'session_ended_before_final' })

  const resumeError = classifyRetryDecision({
    kind: 'intake',
    outcome: { exitCode: 1, signal: null },
    receipt: baseReceipt({ sessionId: 'sess-2', finalCount: 1, finalReason: 'error', finalErrorCode: 'TRANSPORT' }),
  })
  assert.deepEqual(resumeError, { shouldRetry: true, mode: 'resume', reason: 'session_ended_error' })

  const freshCrash = classifyRetryDecision({
    kind: 'implement',
    outcome: { exitCode: 1, signal: null },
    receipt: baseReceipt({ sessionId: undefined }),
  })
  assert.deepEqual(freshCrash, { shouldRetry: true, mode: 'fresh', reason: 'worker_failed_before_session' })

  const inspectChangesFresh = classifyRetryDecision({
    kind: 'review',
    outcome: { exitCode: 1, signal: null },
    receipt: baseReceipt({ sessionId: 'sess-3' }),
    inspectChanges: true,
  })
  assert.equal(inspectChangesFresh.mode, 'fresh')

  const authStop = classifyRetryDecision({
    kind: 'implement',
    outcome: { exitCode: 1, signal: null },
    receipt: baseReceipt({ finalErrorCode: 'AUTH' }),
  })
  assert.equal(authStop.shouldRetry, false)
  assert.equal(authStop.mode, 'stop')

  const commitStop = classifyRetryDecision({
    kind: 'commit',
    outcome: { exitCode: 1, signal: null },
    receipt: baseReceipt({}),
  })
  assert.equal(commitStop.shouldRetry, false)

  const timeoutStop = classifyRetryDecision({
    kind: 'implement',
    outcome: { exitCode: null, signal: 'SIGTERM' },
    receipt: baseReceipt({ stoppedBy: 'timeout' }),
  })
  assert.equal(timeoutStop.shouldRetry, false)

  const cancelStop = classifyRetryDecision({
    kind: 'implement',
    outcome: { exitCode: null, signal: 'SIGINT' },
    receipt: baseReceipt({ stoppedBy: 'SIGINT' }),
    aborted: true,
  })
  assert.equal(cancelStop.shouldRetry, false)

  const readonlyMutationStop = classifyRetryDecision({
    kind: 'review',
    outcome: { exitCode: 1, signal: null },
    receipt: baseReceipt({ checkoutUnchanged: false }),
  })
  assert.equal(readonlyMutationStop.shouldRetry, false)

  assert.deepEqual(parseRetryPolicy(), { maxRetries: 2, retryDelaySeconds: 3 })
  assert.equal(retryBackoffMs(3, 1), 3000)
  assert.equal(retryBackoffMs(3, 2), 6000)
  assert.equal(retryBackoffMs(0, 2), 0)
  assert.throws(() => parseRetryPolicy(9), /--max-retries/)
})

test('dsd.mjs run automatically resumes premature session exits, retries startup crashes fresh, and stops on AUTH errors', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-retry-e2e-'))
  try {
    const repo = join(root, 'repo')
    const bin = join(root, 'bin')
    const state = join(root, 'state')
    const dshHome = join(root, 'dsh-home')
    const counterFile = join(root, 'calls.json')
    await mkdir(repo)
    await mkdir(bin)
    await mkdir(dshHome)
    await writeFile(join(dshHome, '.env'), 'OPENCODE_API_KEY=sk-test-retry\n')

    const git = (...args) => exec('git', ['-C', repo, ...args])
    await git('init', '--quiet')
    await writeFile(join(repo, 'app.txt'), 'v1\n')
    await git('add', 'app.txt')
    await git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
      '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base')

    const fakeDsh = `#!/usr/bin/env node
      import('node:fs').then(({ readFileSync, writeFileSync }) => {
        if (process.argv.includes('--version')) return console.log('0.3.0-rc.3')
        const stateFile = ${JSON.stringify(counterFile)}
        const log = JSON.parse(readFileSync(stateFile, 'utf8'))
        const mode = log.mode
        const resumeIdx = process.argv.indexOf('--session-id')
        const resumedId = resumeIdx >= 0 ? process.argv[resumeIdx + 1] : null
        const call = log.calls.length + 1
        log.calls.push({ call, resumedId })
        writeFileSync(stateFile, JSON.stringify(log))
        if (mode === 'premature-exit') {
          if (call === 1) {
            writeFileSync('app.txt', 'v1-partial\\n')
            console.log(JSON.stringify({ type: 'session', sessionId: 'sess-premature' }))
            process.exit(1)
          }
          if (resumedId !== 'sess-premature') process.exit(3)
          writeFileSync('app.txt', 'v2-finished\\n')
          console.log(JSON.stringify({ type: 'session', sessionId: 'sess-premature' }))
          console.log(JSON.stringify({ type: 'final', sessionId: 'sess-premature', reason: { kind: 'completed' }, text: 'resumed-ok' }))
          return
        }
        if (mode === 'startup-crash') {
          if (call === 1) process.exit(1)
          if (resumedId !== null) process.exit(4)
          console.log(JSON.stringify({ type: 'session', sessionId: 'sess-fresh' }))
          console.log(JSON.stringify({ type: 'final', sessionId: 'sess-fresh', reason: { kind: 'completed' }, text: 'fresh-ok' }))
          return
        }
        if (mode === 'permanent-auth') {
          console.log(JSON.stringify({ type: 'session', sessionId: 'sess-auth' }))
          console.log(JSON.stringify({
            type: 'final',
            sessionId: 'sess-auth',
            reason: { kind: 'error', error: { code: 'AUTH', message: 'invalid api key' } },
            text: '',
          }))
          process.exit(1)
        }
      })
    `
    await writeFile(join(bin, 'dsh'), fakeDsh, { mode: 0o700 })
    await writeFile(join(bin, 'dsh-entry.mjs'), fakeDsh, { mode: 0o700 })
    await writeFile(join(bin, 'dsh.cmd'), '@ECHO off\r\n"%~dp0node.exe" "%~dp0\\dsh-entry.mjs" %*\r\n')

    const env = {
      ...process.env,
      PATH: bin + delimiter + process.env.PATH,
      DEEPSEEK_DELEGATE_HOME: state,
      DSH_HOME: dshHome,
    }

    // Scenario A: premature exit after partial edit -> resumes same session automatically
    await writeFile(counterFile, JSON.stringify({ mode: 'premature-exit', calls: [] }))
    const { stdout: briefA } = await exec(process.execPath, [dsdScript, '-P', repo, 'new', 'task-resume', '--kind', 'implement'], { env })
    await writeFile(briefA.trim(), '# Goal\nUpdate app.txt.\n')
    await exec(process.execPath, [dsdScript, '-P', repo, 'run', 'task-resume', '-C', repo, '--max-retries', '2', '--retry-delay', '0'], { env })
    const logA = JSON.parse(await readFile(counterFile, 'utf8'))
    assert.deepEqual(logA.calls, [{ call: 1, resumedId: null }, { call: 2, resumedId: 'sess-premature' }])
    assert.equal(await readFile(join(repo, 'app.txt'), 'utf8'), 'v2-finished\n')
    const attemptsA = (await readdir(join(briefA.trim(), '..'))).filter(name => name.startsWith('attempt-')).sort()
    assert.deepEqual(attemptsA, ['attempt-000001', 'attempt-000002'])

    // Reset repo to clean state for Scenario B
    await writeFile(join(repo, 'app.txt'), 'v1\n')

    // Scenario B: crash before session start -> retries fresh without --session-id
    await writeFile(counterFile, JSON.stringify({ mode: 'startup-crash', calls: [] }))
    const { stdout: briefB } = await exec(process.execPath, [dsdScript, '-P', repo, 'new', 'task-fresh', '--kind', 'review'], { env })
    await writeFile(briefB.trim(), '# Goal\nReview app.txt.\n')
    await exec(process.execPath, [dsdScript, '-P', repo, 'run', 'task-fresh', '-C', repo, '--max-retries', '2', '--retry-delay', '0'], { env })
    const logB = JSON.parse(await readFile(counterFile, 'utf8'))
    assert.deepEqual(logB.calls, [{ call: 1, resumedId: null }, { call: 2, resumedId: null }])

    // Scenario C: permanent AUTH error -> fails fast on attempt 1 without retrying
    await writeFile(counterFile, JSON.stringify({ mode: 'permanent-auth', calls: [] }))
    const { stdout: briefC } = await exec(process.execPath, [dsdScript, '-P', repo, 'new', 'task-auth', '--kind', 'review'], { env })
    await writeFile(briefC.trim(), '# Goal\nReview app.txt.\n')
    await assert.rejects(
      exec(process.execPath, [dsdScript, '-P', repo, 'run', 'task-auth', '-C', repo, '--max-retries', '2', '--retry-delay', '0'], { env }),
      error => error.code === 1,
    )
    const logC = JSON.parse(await readFile(counterFile, 'utf8'))
    assert.deepEqual(logC.calls, [{ call: 1, resumedId: null }])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
