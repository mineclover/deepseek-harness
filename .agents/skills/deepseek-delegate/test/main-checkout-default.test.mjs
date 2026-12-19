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

async function setupFixture() {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-main-default-'))
  const repo = join(root, 'repo')
  const stateHome = join(root, 'state')
  const bin = join(root, 'bin')
  await mkdir(repo)
  await mkdir(stateHome)
  await mkdir(bin)

  const git = (...args) => exec('git', ['-C', repo, ...args])
  await git('init', '--quiet')
  await writeFile(join(repo, 'tracked.txt'), 'base\n')
  await git('add', 'tracked.txt')
  await git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base')
  // Dirty both tracked and untracked paths (e.g. .DS_Store / WIP edits) in the main checkout.
  await writeFile(join(repo, 'tracked.txt'), 'local edit\n')
  await writeFile(join(repo, 'untracked.txt'), 'local untracked\n')

  const fakeScript = `#!/usr/bin/env node
    import('node:fs').then(({ readFileSync, writeFileSync }) => {
      if (process.argv.includes('--version')) return console.log('test-version')
      if (process.argv.includes('--dump-config')) return console.log('{}')
      const prompt = readFileSync(0, 'utf8')
      if (prompt.includes('TRIGGER_EDIT')) writeFileSync('untracked.txt', 'mutated\\n')
      console.log(JSON.stringify({ type: 'session', sessionId: 'sess-main-default' }))
      console.log(JSON.stringify({ type: 'final', sessionId: 'sess-main-default', reason: { kind: 'completed' }, text: 'ok' }))
    })
  `
  await writeFile(join(bin, 'dsh'), fakeScript, { mode: 0o700 })
  await writeFile(join(bin, 'dsh-entry.mjs'), fakeScript, { mode: 0o700 })
  await writeFile(join(bin, 'dsh.cmd'), '@ECHO off\r\n"%~dp0node.exe" "%~dp0\\dsh-entry.mjs" %*\r\n')

  const env = {
    ...process.env,
    PATH: bin + delimiter + process.env.PATH,
    DEEPSEEK_DELEGATE_HOME: stateHome,
    AMR_LINK_API_KEY: 'test-only-placeholder',
  }
  delete env.FAKE_DSH_EDIT
  return { root, repo, env }
}

test('dsd run defaults to the main checkout with dirty files allowed and supports --require-clean', async () => {
  const { root, repo, env } = await setupFixture()
  try {
    const runCli = (args, extraEnv = env) => exec(process.execPath, [cli, '-P', repo, ...args], { env: extraEnv })

    // 1. implement without -C runs directly on the dirty main checkout.
    const { stdout: implBriefPath } = await runCli(['new', 'impl-main', '--kind', 'implement'])
    await writeFile(implBriefPath.trim(), 'Implement directly on main.\n')
    await runCli(['run', 'impl-main', '--max-retries', '0'])
    const { stdout: implResult } = await runCli(['result', 'impl-main'])
    assert.match(implResult, /completed.*true|ok/)
    const implTaskDir = join(implBriefPath.trim(), '..')
    const implReceipt = JSON.parse(await readFile(join(implTaskDir, 'attempt-000001', 'run', 'receipt.json'), 'utf8'))
    assert.equal(implReceipt.completed, true)
    assert.equal(implReceipt.permissionMode, 'workspace-write')

    // 2. read-only review without -C runs directly on the dirty main checkout via --inspect-changes.
    const { stdout: reviewBriefPath } = await runCli(['new', 'review-main', '--kind', 'review'])
    await writeFile(reviewBriefPath.trim(), 'Review directly on main.\n')
    await runCli(['run', 'review-main', '--max-retries', '0'])
    const reviewTaskDir = join(reviewBriefPath.trim(), '..')
    const reviewReceipt = JSON.parse(await readFile(join(reviewTaskDir, 'attempt-000001', 'run', 'receipt.json'), 'utf8'))
    assert.equal(reviewReceipt.completed, true)
    assert.equal(reviewReceipt.permissionMode, 'read-only')
    assert.equal(reviewReceipt.checkoutUnchanged, true)

    // 3. read-only review still fails if a dirty untracked file is unexpectedly mutated.
    const { stdout: tamperBriefPath } = await runCli(['new', 'review-tamper', '--kind', 'review'])
    await writeFile(tamperBriefPath.trim(), 'Review without editing. TRIGGER_EDIT\n')
    await assert.rejects(
      runCli(['run', 'review-tamper', '--max-retries', '0']),
      error => error.code === 1,
    )
    const tamperTaskDir = join(tamperBriefPath.trim(), '..')
    const tamperReceipt = JSON.parse(await readFile(join(tamperTaskDir, 'attempt-000001', 'run', 'receipt.json'), 'utf8'))
    assert.equal(tamperReceipt.checkoutUnchanged, false)
    assert.equal(tamperReceipt.completed, false)

    // 4. --require-clean restores the strict clean-checkout check.
    const { stdout: cleanBriefPath } = await runCli(['new', 'impl-clean', '--kind', 'implement'])
    await writeFile(cleanBriefPath.trim(), 'Require clean checkout.\n')
    await assert.rejects(
      runCli(['run', 'impl-clean', '--require-clean', '--max-retries', '0']),
      /Start a new task from a clean checkout/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
