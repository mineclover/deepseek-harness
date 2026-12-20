import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const script = fileURLToPath(new URL('../scripts/verify-overlay.mjs', import.meta.url))
const presetsDir = fileURLToPath(new URL('../presets', import.meta.url))

function runVerify(args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })
}

function parseJson(result) {
  return JSON.parse(result.stdout)
}

test('all shipped presets pass dsh --dump-config verification', async () => {
  const presets = (await readdir(presetsDir)).filter(name => name.endsWith('.cordis.patch.yml')).sort()
  assert.deepEqual(presets, [
    'minimal-intake.cordis.patch.yml',
    'ptc-code.cordis.patch.yml',
    'strict-edit.cordis.patch.yml',
  ])
  for (const preset of presets) {
    const result = runVerify([join(presetsDir, preset), '--json'])
    assert.equal(result.status, 0, `${preset}: ${result.stdout}\n${result.stderr}`)
    const report = parseJson(result)
    assert.equal(report.ok, true, preset)
    assert.equal(report.composed, true, preset)
    assert.deepEqual(report.violations, [], preset)
    assert.equal(report.guards.length, 7, preset)
    assert.equal(report.guards.every(guard => guard.ok), true, preset)
  }
})

test('guard-weakening overlay fails by default', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-profile-guard-'))
  try {
    const overlay = join(root, 'weaken.cordis.patch.yml')
    await writeFile(overlay, '- id: credentials\n  disabled: false\n')
    const result = runVerify([overlay, '--json'])
    assert.notEqual(result.status, 0)
    const report = parseJson(result)
    assert.equal(report.ok, false)
    assert.ok(report.violations.some(violation => violation.includes('credentials')))
    assert.equal(report.guards.find(guard => guard.id === 'credentials').ok, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('--allow-guard-override credentials permits that override', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-profile-override-'))
  try {
    const overlay = join(root, 'weaken.cordis.patch.yml')
    await writeFile(overlay, '- id: credentials\n  disabled: false\n')
    const result = runVerify([overlay, '--allow-guard-override', 'credentials', '--json'])
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
    const report = parseJson(result)
    assert.equal(report.ok, true)
    assert.deepEqual(report.allowedGuardOverrides, ['credentials'])
    const credentials = report.guards.find(guard => guard.id === 'credentials')
    assert.equal(credentials.ok, true)
    assert.equal(credentials.allowedOverride, true)
    assert.equal(report.guards.filter(guard => !guard.ok).length, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('deepseek-v4-pro is rejected in overlay text', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-profile-model-'))
  try {
    const overlay = join(root, 'forbidden.cordis.patch.yml')
    await writeFile(overlay, [
      '- id: agent-default-model',
      '  config:',
      '    provider: deepseek-official',
      '    model: deepseek-v4-pro',
      '',
    ].join('\n'))
    const result = runVerify([overlay, '--json'])
    assert.notEqual(result.status, 0)
    const report = parseJson(result)
    assert.equal(report.ok, false)
    assert.ok(report.violations.some(violation => violation.includes('deepseek-v4-pro')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('missing customSkillDirs literal path fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-profile-skills-'))
  try {
    const missing = join(root, 'missing-skill-root')
    const overlay = join(root, 'skills.cordis.patch.yml')
    await writeFile(overlay, [
      '- id: skill-filesystem',
      '  config:',
      '    customSkillDirs:',
      `      - ${JSON.stringify(missing)}`,
      '',
    ].join('\n'))
    const result = runVerify([overlay, '--json'])
    assert.notEqual(result.status, 0)
    const report = parseJson(result)
    assert.equal(report.ok, false)
    assert.ok(report.violations.some(violation => violation.includes('customSkillDirs')))
    assert.equal(report.customSkillDirs.length, 1)
    assert.equal(report.customSkillDirs[0].exists, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('missing or non-regular overlay fails loudly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-profile-missing-'))
  try {
    const missing = join(root, 'missing.cordis.patch.yml')
    const missingRun = runVerify([missing])
    assert.notEqual(missingRun.status, 0)
    assert.match(missingRun.stderr, /Overlay file not found/)
    assert.match(missingRun.stdout, /FAIL/)

    const directory = join(root, 'overlay-dir')
    await mkdir(directory)
    const directoryRun = runVerify([directory, '--json'])
    assert.notEqual(directoryRun.status, 0)
    const report = parseJson(directoryRun)
    assert.equal(report.ok, false)
    assert.ok(report.violations.some(violation => violation.includes('not a regular file')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
