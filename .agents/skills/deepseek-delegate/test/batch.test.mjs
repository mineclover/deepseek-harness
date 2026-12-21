import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import test from 'node:test'
import { batchStatus, readBatch, runBatch, scheduleBatch, validateBatch } from '../scripts/batch.mjs'

function task(id, dependsOn = []) {
  return { id, dependsOn, project: 'repo', checkout: id, brief: id + '.md' }
}

test('batch tasks are unlimited by default and accept explicit positive timeouts', () => {
  const { tasks } = validateBatch({ id: 'timeouts', tasks: [
    { ...task('implement'), kind: 'implement' },
    task('review'),
    { ...task('explicit'), kind: 'implement', timeout: 900 },
  ] })
  assert.deepEqual(tasks.map(({ timeout }) => timeout), [undefined, undefined, 900])
  assert.throws(() => validateBatch({ id: 'timeouts', tasks: [{ ...task('invalid'), timeout: 0 }] }), /Invalid timeout/)
})

test('admits 128 tasks, starts at most eight at a time, and rejects task 129', async () => {
  const tasks = Array.from({ length: 128 }, (_, index) => task('task-' + index))
  const batch = validateBatch({ id: 'capacity', tasks })
  assert.throws(() => validateBatch({ id: 'overflow', tasks: [...tasks, task('extra')] }), /1–128/)
  let active = 0
  let peak = 0
  const launched = new Set()
  const report = await scheduleBatch(batch, async spec => {
    assert.ok(!launched.has(spec.id))
    launched.add(spec.id)
    peak = Math.max(peak, ++active)
    await tick()
    active--
    return { state: 'passed' }
  })
  assert.equal(launched.size, 128)
  assert.equal(peak, 8)
  assert.equal(report.peakActive, 8)
  assert.equal(report.state, 'passed')
})

test('waits for each prerequisite, skips a failed branch and persists the result', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-batch-'))
  const batch = validateBatch({ id: 'spaces', tasks: [
    task('join', ['streaming', 'markdown']), task('blocked', ['fail']),
    task('streaming'), task('markdown'), task('fail', ['streaming']),
  ] })
  const finished = new Set()
  try {
    const result = await runBatch(root, batch, async spec => {
      assert.ok(spec.dependsOn.every(id => finished.has(id)))
      await tick()
      if (spec.id === 'fail') return { state: 'failed', reason: 'gate_failed' }
      finished.add(spec.id)
      return { state: 'passed' }
    })
    assert.equal(result.state, 'failed')
    assert.deepEqual([...finished].sort(), ['join', 'markdown', 'streaming'])
    const blocked = result.tasks.find(row => row.id === 'blocked')
    assert.equal(blocked.state, 'skipped')
    assert.equal(blocked.startedAt, undefined)
    assert.deepEqual(await batchStatus(root, 'spaces'), result)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('rejects cycles or missing dependencies before dispatch', () => {
  assert.throws(() => validateBatch({ id: 'cycle', tasks: [task('a', ['b']), task('b', ['a'])] }), /cycle/)
  assert.throws(() => validateBatch({ id: 'missing', tasks: [task('a', ['b'])] }), /Unknown dependency/)
})

test('validates optional per-task provider, model, and intake kind fields', () => {
  const batch = validateBatch({
    id: 'providers',
    tasks: [
      { ...task('amr'), kind: 'intake', provider: 'amr-link', model: 'deepseek-v4.1-flash-1214' },
      { ...task('oc'), provider: 'opencode-go', model: 'deepseek-v4.1-flash' },
    ],
  })
  assert.equal(batch.tasks[0].kind, 'intake')
  assert.equal(batch.tasks[0].provider, 'amr-link')
  assert.equal(batch.tasks[0].model, 'deepseek-v4.1-flash-1214')
  assert.equal(batch.tasks[1].provider, 'opencode-go')
  assert.throws(() => validateBatch({ id: 'bad-prov', tasks: [{ ...task('x'), provider: 'unknown' }] }), /Unsupported provider/)
})

test('a second batch cannot open another eight slots in the same queue', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-batch-lock-'))
  let active
  let release
  const entered = new Promise(resolve => { active = resolve })
  const held = new Promise(resolve => { release = resolve })
  const first = validateBatch({ id: 'first', tasks: [task('run')] })
  const other = validateBatch({ id: 'other', tasks: [task('run')] })
  const run = runBatch(root, first, async () => {
    active()
    await held
    return { state: 'passed' }
  })
  try {
    await Promise.race([entered, run])
    await assert.rejects(runBatch(root, other, async () => ({ state: 'passed' })), /Another batch owns/)
  } finally {
    release()
    try { await run } finally { await rm(root, { recursive: true, force: true }) }
  }
})

test('cancellation prevents queued tasks from consuming more slots', async () => {
  const controller = new AbortController()
  const tasks = Array.from({ length: 12 }, (_, index) => task('task-' + index))
  let started = 0
  const result = await scheduleBatch(validateBatch({ id: 'cancelled', tasks }), async () => {
    if (++started === 8) controller.abort()
    await tick()
    return { state: 'cancelled' }
  }, { signal: controller.signal })
  assert.equal(started, 8)
  assert.equal(result.state, 'cancelled')
  assert.equal(result.tasks.filter(item => item.state === 'cancelled').length, 12)
})

function recoverable(maxRetries) {
  return {
    ...task('change'), kind: 'implement', gate: ['node', 'check.mjs'],
    recovery: { maxRetries, diagnose: 'diagnose.md', repair: 'repair.md', reevaluate: 'reevaluate.md' },
  }
}

const gateRejected = { state: 'failed', reason: 'gate_failed', gateExitCode: 17 }

test('recovery holds dependents and passes diagnosis evidence to the repair', async () => {
  const batch = validateBatch({ id: 'repair', tasks: [task('downstream', ['change']), recoverable()] })
  const phases = []
  const reports = []
  const report = await scheduleBatch(batch, async (spec, phase) => {
    phases.push([spec.id, phase.stage, phase.retry])
    if (spec.id === 'downstream') assert.deepEqual(phases.at(-2), ['change', 'reevaluate', 1])
    if (spec.id === 'change' && phase.stage === 'initial') return gateRejected
    if (phase.stage === 'diagnose') return { state: 'passed', runDir: 'diagnosis-output' }
    if (phase.stage === 'repair') assert.equal(phase.diagnosis.runDir, 'diagnosis-output')
    return { state: 'passed' }
  }, { save: snapshot => reports.push(structuredClone(snapshot)) })
  assert.deepEqual(phases, [
    ['change', 'initial', 0], ['change', 'diagnose', 1], ['change', 'repair', 1],
    ['change', 'reevaluate', 1], ['downstream', 'initial', 0],
  ])
  assert.equal(report.state, 'passed')
  assert.equal(report.tasks[0].maxRetries, 1)
  assert.deepEqual(report.tasks[0].stages.map(stage => stage.state), ['failed', 'passed', 'passed', 'passed'])
  assert.ok(reports.some(snapshot => snapshot.tasks[0].stages.at(-1)?.state === 'running'
    && snapshot.tasks[0].stages.at(-1)?.stage === 'reevaluate' && snapshot.tasks[1].state === 'queued'))
})

test('retry exhaustion skips dependents and still allows independent work', async () => {
  const batch = validateBatch({ id: 'exhaust', tasks: [recoverable(2), task('blocked', ['change']), task('free')] })
  const report = await scheduleBatch(batch, async (spec, { stage }) => {
    assert.notEqual(spec.id, 'blocked')
    if (spec.id === 'change' && ['initial', 'reevaluate'].includes(stage)) return gateRejected
    return { state: 'passed' }
  })
  assert.deepEqual(report.tasks.map(spec => spec.state), ['failed', 'skipped', 'passed'])
  assert.equal(report.tasks[0].recoveryExhausted, true)
  assert.deepEqual(report.tasks[0].stages.filter(stage => stage.stage === 'reevaluate').map(stage => stage.retry), [1, 2])
})

test('worker, gate infrastructure, and cancellation failures do not launch recovery', async () => {
  const batch = validateBatch({ id: 'stop', tasks: [recoverable(1)] })
  for (const outcome of [
    { state: 'failed', reason: 'worker_failed' },
    { state: 'failed', reason: 'gate_error' },
    { state: 'failed', reason: 'timeout' },
    { state: 'cancelled', reason: 'cancelled' },
  ]) {
    const report = await scheduleBatch(batch, async (_, { stage }) => {
      assert.equal(stage, 'initial')
      return outcome
    })
    assert.equal(report.tasks[0].reason, outcome.reason)
    assert.equal(report.tasks[0].stages.length, 1)
  }
})

test('a failed recovery stage stops the branch', async () => {
  const batch = validateBatch({ id: 'stage-failed', tasks: [recoverable(2)] })
  const report = await scheduleBatch(batch, async (_, { stage }) => {
    if (stage === 'initial') return gateRejected
    assert.equal(stage, 'diagnose')
    return { state: 'failed', reason: 'checkout_changed' }
  })
  assert.equal(report.tasks[0].reason, 'checkout_changed')
  assert.equal(report.tasks[0].stages.length, 2)
})

test('requires an implementation gate, complete briefs, and a retry limit within bounds', () => {
  const input = recoverable(1)
  const batch = item => validateBatch({ id: 'bad', tasks: [item] })
  assert.throws(() => batch({ ...input, kind: 'review' }), /implementation task and a gate/)
  assert.throws(() => batch({ ...input, gate: undefined }), /implementation task and a gate/)
  assert.throws(() => batch(recoverable(4)), /integer from 1 to 3/)
  assert.throws(() => batch(recoverable(0)), /integer from 1 to 3/)
  assert.throws(() => batch({ ...input, recovery: { ...input.recovery, reevaluate: '' } }), /brief paths/)
})

test('shared checkout tasks serialize via per-checkout mutex while distinct checkouts run concurrently', async () => {
  const batch = validateBatch({
    id: 'shared-mutex',
    tasks: [
      { id: 'main-a', project: 'repo', checkout: 'main', brief: 'a.md', kind: 'implement', allowPaths: ['a.json'] },
      { id: 'main-b', project: 'repo', checkout: 'main', brief: 'b.md', kind: 'implement', allowPaths: ['b.json'] },
      { id: 'other-c', project: 'repo', checkout: 'other', brief: 'c.md', kind: 'implement', allowPaths: ['c.json'] },
    ],
  })
  assert.deepEqual(batch.tasks[0].allowPaths, ['a.json'])
  assert.throws(
    () => validateBatch({ id: 'bad-allow', tasks: [{ ...task('x'), allowPaths: [''] }] }),
    /Invalid allowPaths/,
  )

  let mainActive = 0
  let mainPeak = 0
  let globalActive = 0
  let globalPeak = 0
  const report = await scheduleBatch(batch, async spec => {
    globalPeak = Math.max(globalPeak, ++globalActive)
    if (spec.checkout === 'main') mainPeak = Math.max(mainPeak, ++mainActive)
    await new Promise(resolve => setTimeout(resolve, 15))
    if (spec.checkout === 'main') mainActive--
    globalActive--
    return { state: 'passed' }
  })
  assert.equal(report.state, 'passed')
  assert.equal(mainPeak, 1)
  assert.equal(globalPeak, 2)
})

test('readBatch accepts multiple tasks sharing one Git checkout root', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-batch-shared-'))
  try {
    execFileSync('git', ['init', '-q'], { cwd: root })
    const briefA = join(root, 'a.md')
    const briefB = join(root, 'b.md')
    const manifestPath = join(root, 'batch.json')
    await writeFile(briefA, 'Task A\n')
    await writeFile(briefB, 'Task B\n')
    await writeFile(manifestPath, JSON.stringify({
      id: 'shared-read',
      tasks: [
        { id: 'a', project: '.', checkout: '.', brief: 'a.md', kind: 'implement', allowPaths: ['a.txt'] },
        { id: 'b', project: '.', checkout: '.', brief: 'b.md', kind: 'implement', allowPaths: ['b.txt'] },
      ],
    }))
    const batch = await readBatch(manifestPath, async dir => execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' }).trim())
    assert.equal(batch.tasks.length, 2)
    assert.equal(batch.tasks[0].checkout, batch.tasks[1].checkout)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
