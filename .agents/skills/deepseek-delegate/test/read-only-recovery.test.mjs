import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'

const exec = promisify(execFile)
const runner = fileURLToPath(new URL('../scripts/run-headless.mjs', import.meta.url))

test('recovery review can read dirty files and detects edits to already-dirty paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-readonly-'))
  try {
    const checkout = join(root, 'checkout')
    const bin = join(root, 'bin')
    await mkdir(checkout)
    await mkdir(bin)
    const git = (...args) => exec('git', ['-C', checkout, ...args])
    await git('init', '--quiet')
    await writeFile(join(checkout, 'tracked.txt'), 'base\n')
    await git('add', 'tracked.txt')
    await git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
      '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
    await writeFile(join(checkout, 'tracked.txt'), 'preexisting edit\n')
    await writeFile(join(checkout, 'untracked.txt'), 'preexisting file\n')
    const fakeScript = `#!/usr/bin/env node
      import('node:fs').then(({ writeFileSync }) => {
        if (process.argv.includes('--version')) return console.log('test-version')
        if (process.env.READONLY_TEST_EDIT) writeFileSync(process.env.READONLY_TEST_EDIT, 'unexpected edit\\n')
        console.log(JSON.stringify({ type: 'session', sessionId: 'test-session' }))
        console.log(JSON.stringify({ type: 'final', sessionId: 'test-session', reason: { kind: 'completed' } }))
      })
    `
    await writeFile(join(bin, 'dsh'), fakeScript, { mode: 0o700 })
    await writeFile(join(bin, 'dsh-entry.mjs'), fakeScript, { mode: 0o700 })
    await writeFile(join(bin, 'dsh.cmd'), '@ECHO off\r\n"%~dp0node.exe" "%~dp0\\dsh-entry.mjs" %*\r\n')
    const brief = join(root, 'brief.md')
    await writeFile(brief, 'Review this checkout.\n')
    const env = { ...process.env, PATH: bin + delimiter + process.env.PATH }
    delete env.READONLY_TEST_EDIT
    const run = (id, options, environment = env) =>
      exec(process.execPath, [runner, checkout, brief, join(root, id), ...options], { env: environment })
    const receipt = async id => JSON.parse(await readFile(join(root, id, 'receipt.json'), 'utf8'))
    const mode = ['--read-only', '--inspect-changes']
    const { stdout: before } = await git('count-objects', '-v')
    await assert.rejects(run('normal', ['--read-only']), /clean checkout/)
    await run('inspected', mode)
    assert.equal((await receipt('inspected')).checkoutUnchanged, true)
    for (const file of ['tracked.txt', 'untracked.txt']) {
      await assert.rejects(run(file, mode, { ...env, READONLY_TEST_EDIT: file }), error => error.code === 1)
      const result = await receipt(file)
      assert.equal(result.checkoutUnchanged, false)
      assert.equal(result.completed, false)
    }
    assert.equal((await git('count-objects', '-v')).stdout, before)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
