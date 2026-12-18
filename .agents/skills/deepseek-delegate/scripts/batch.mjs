import { lstat, mkdir, open, readFile, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isWindows, pathsEqual, resolveProviderSpec } from './platform.mjs'

export const batchCapacity = 128
export const batchConcurrency = 8
const identifier = /^[a-z0-9][a-z0-9-]{0,31}$/
const fields = new Set(['id', 'project', 'checkout', 'brief', 'kind', 'provider', 'model', 'dependsOn', 'timeout', 'gate', 'recovery'])
const recoveryBriefs = ['diagnose', 'repair', 'reevaluate']
const recoveryLimit = 3

export function batchId(value) {
  if (typeof value !== 'string' || !identifier.test(value)) throw new Error('Use a lowercase batch or task ID of 1–32 characters')
  return value
}

export function validateBatch(manifest) {
  if (!manifest || !Array.isArray(manifest.tasks) || manifest.tasks.length < 1 || manifest.tasks.length > batchCapacity) {
    throw new Error('A batch must contain 1–128 tasks')
  }
  const id = batchId(manifest.id)
  if (Object.keys(manifest).some(key => !['id', 'tasks'].includes(key))) throw new Error('Unknown batch setting')
  const tasks = new Map()
  for (const input of manifest.tasks) {
    const name = batchId(input?.id)
    if (tasks.has(name)) throw new Error('Duplicate task: ' + name)
    if (id.length + name.length > 63) throw new Error('Batch and task IDs are too long together: ' + name)
    if (Object.keys(input).some(key => !fields.has(key))) throw new Error('Unknown setting for ' + name)
    for (const key of ['project', 'checkout', 'brief']) {
      if (typeof input[key] !== 'string' || !input[key].trim()) throw new Error(name + ' requires ' + key)
    }
    const { kind = 'review', provider, model, dependsOn = [], timeout = 600, gate, recovery } = input
    if (!['review', 'diagnose', 'intake', 'implement'].includes(kind)) throw new Error('Unsupported batch task kind for ' + name)
    if (provider !== undefined && typeof provider !== 'string') throw new Error('Invalid provider for ' + name)
    if (model !== undefined && typeof model !== 'string') throw new Error('Invalid model for ' + name)
    if (provider !== undefined || model !== undefined) resolveProviderSpec(provider, model)
    if (!Array.isArray(dependsOn) || dependsOn.some(dependency => typeof dependency !== 'string')) {
      throw new Error('Invalid dependencies for ' + name)
    }
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 86400) throw new Error('Invalid timeout for ' + name)
    if (gate !== undefined && (!Array.isArray(gate) || !gate.length || gate.some(arg => typeof arg !== 'string') || !gate[0].trim())) {
      throw new Error('Use an argv array for the gate in ' + name)
    }
    let policy
    if (recovery !== undefined) {
      if (kind !== 'implement' || !gate || !recovery || typeof recovery !== 'object' || Array.isArray(recovery)) {
        throw new Error('Recovery requires an implementation task and a gate in ' + name)
      }
      const { maxRetries = 1 } = recovery
      if (!Number.isSafeInteger(maxRetries) || maxRetries < 1 || maxRetries > recoveryLimit) {
        throw new Error('Recovery maxRetries must be an integer from 1 to ' + recoveryLimit + ' in ' + name)
      }
      if (Object.keys(recovery).some(key => key !== 'maxRetries' && !recoveryBriefs.includes(key))
        || recoveryBriefs.some(key => typeof recovery[key] !== 'string' || !recovery[key].trim())) {
        throw new Error('Recovery requires diagnose, repair, and reevaluate brief paths in ' + name)
      }
      policy = { ...recovery, maxRetries }
    }
    tasks.set(name, {
      ...input, kind, dependsOn: [...new Set(dependsOn)], timeout, gate,
      ...(provider && { provider }), ...(model && { model }), ...(policy && { recovery: policy }),
    })
  }
  const ordered = []
  const visited = new Set()
  const visiting = new Set()
  function visit(name) {
    if (visiting.has(name)) throw new Error('Dependency cycle at ' + name)
    if (visited.has(name)) return
    const task = tasks.get(name)
    if (!task) throw new Error('Unknown dependency: ' + name)
    visiting.add(name)
    for (const dependency of task.dependsOn) visit(dependency)
    visiting.delete(name)
    visited.add(name)
    ordered.push(task)
  }
  for (const name of tasks.keys()) visit(name)
  return { id, tasks: ordered }
}

export async function readBatch(path, repositoryRoot) {
  const manifest = await realpath(path)
  const batch = validateBatch(JSON.parse(await readFile(manifest, 'utf8')))
  const checkouts = new Set()
  for (const task of batch.tasks) {
    const folder = dirname(manifest)
    task.project = await repositoryRoot(resolve(folder, task.project))
    task.checkout = await realpath(resolve(folder, task.checkout))
    const checkoutKey = isWindows ? task.checkout.toLowerCase() : task.checkout
    if (!pathsEqual(task.checkout, await repositoryRoot(task.checkout)) || checkouts.has(checkoutKey)) {
      throw new Error('Each batch task needs a separate Git checkout root: ' + task.id)
    }
    checkouts.add(checkoutKey)
    const resolveBrief = async briefPath => {
      const brief = await realpath(resolve(folder, briefPath))
      if (!(await readFile(brief, 'utf8')).trim()) throw new Error('Empty brief for ' + task.id)
      return brief
    }
    task.brief = await resolveBrief(task.brief)
    if (task.recovery) {
      for (const stage of recoveryBriefs) task.recovery[stage] = await resolveBrief(task.recovery[stage])
    }
  }
  return batch
}

export async function batchStatus(root, id) {
  return JSON.parse(await readFile(join(root, 'batches', batchId(id), 'report.json'), 'utf8'))
}

async function executeTask(task, execute, signal, recordStage) {
  const run = async (stage, retry, context = {}) => {
    if (signal?.aborted) return { state: 'cancelled', reason: 'batch_cancelled' }
    const started = { stage, retry, state: 'running', startedAt: new Date().toISOString() }
    const update = await recordStage(started)
    let outcome
    try {
      outcome = await execute(task, { stage, retry, ...context })
    } catch (error) {
      outcome = { state: signal?.aborted ? 'cancelled' : 'failed', reason: error.message }
    }
    await update({ ...outcome, finishedAt: new Date().toISOString() })
    return outcome
  }
  if (!task.recovery) return execute(task, { stage: 'initial', retry: 0 })
  let outcome = await run('initial', 0)
  for (let retry = 1; outcome.reason === 'gate_failed' && Number.isInteger(outcome.gateExitCode); retry++) {
    if (signal?.aborted) return { state: 'cancelled', reason: 'batch_cancelled' }
    if (retry > task.recovery.maxRetries) return { ...outcome, recoveryExhausted: true }
    const gateExitCode = outcome.gateExitCode
    const diagnosis = await run('diagnose', retry, { gateExitCode })
    if (diagnosis.state !== 'passed') return diagnosis
    const repair = await run('repair', retry, { diagnosis, gateExitCode })
    if (repair.state !== 'passed') return repair
    outcome = await run('reevaluate', retry, { gateExitCode })
  }
  return outcome
}

// Only ready tasks consume a slot. A failed branch does not prevent independent work.
export async function scheduleBatch(batch, execute, { signal, save = async () => {} } = {}) {
  const report = {
    id: batch.id, capacity: batchCapacity, limit: batchConcurrency, peakActive: 0, state: 'running',
    startedAt: new Date().toISOString(), tasks: batch.tasks.map(task => ({
      id: task.id, dependsOn: task.dependsOn, state: 'queued',
      ...(task.recovery && { maxRetries: task.recovery.maxRetries, stages: [] }),
    })),
  }
  const records = new Map(report.tasks.map(task => [task.id, task]))
  const pending = new Map(batch.tasks.map(task => [task.id, task]))
  const active = new Map()
  let saving = Promise.resolve()
  const persist = () => {
    saving = saving.then(() => save(report))
    return saving
  }
  await persist()
  try {
    while (pending.size || active.size) {
      const ready = []
      for (const task of pending.values()) {
        const record = records.get(task.id)
        const dependencies = task.dependsOn.map(id => records.get(id))
        const rejected = dependencies.find(dep => ['failed', 'skipped', 'cancelled'].includes(dep.state))
        if (signal?.aborted || rejected) {
          record.state = signal?.aborted ? 'cancelled' : 'skipped'
          record.reason = signal?.aborted ? 'batch_cancelled' : 'dependency_' + rejected.state
          if (rejected) record.dependency = rejected.id
          pending.delete(task.id)
          continue
        }
        if (active.size + ready.length >= batchConcurrency || dependencies.some(dep => dep.state !== 'passed')) continue
        record.state = 'running'
        record.startedAt = new Date().toISOString()
        pending.delete(task.id)
        ready.push(task)
      }
      report.peakActive = Math.max(report.peakActive, active.size + ready.length)
      await persist()
      for (const task of ready) {
        const recordStage = async stage => {
          records.get(task.id).stages.push(stage)
          await persist()
          return async outcome => {
            Object.assign(stage, outcome)
            await persist()
          }
        }
        active.set(task.id, Promise.resolve().then(() => executeTask(task, execute, signal, recordStage)).then(
          outcome => ({ id: task.id, ...outcome }),
          error => ({ id: task.id, state: signal?.aborted ? 'cancelled' : 'failed', reason: error.message }),
        ))
      }
      if (!active.size) {
        if (pending.size) throw new Error('No batch task can be released')
        break
      }
      const { id, ...outcome } = await Promise.race(active.values())
      Object.assign(records.get(id), outcome, { finishedAt: new Date().toISOString() })
      active.delete(id)
    }
  } finally {
    await Promise.allSettled(active.values())
  }
  report.finishedAt = new Date().toISOString()
  report.state = signal?.aborted ? 'cancelled' : report.tasks.every(t => t.state === 'passed') ? 'passed' : 'failed'
  await persist()
  return report
}

export async function runBatch(root, batch, execute, signal) {
  const directory = join(root, 'batches')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const permissions = await lstat(directory)
  const hasPosixUid = typeof process.getuid === 'function'
  if (!permissions.isDirectory()
    || (hasPosixUid && (permissions.uid !== process.getuid() || (permissions.mode & 0o077)))) {
    throw new Error('The batch state directory must be private and owned by the launching user')
  }
  const lockPath = join(directory, 'active.lock')
  const lock = await open(lockPath, 'wx', 0o600).catch(error => {
    if (error.code !== 'EEXIST') throw error
    throw new Error('Another batch owns the queue or left an active.lock. Inspect it before retrying.')
  })
  try {
    await lock.writeFile(String(process.pid) + '\n')
    const run = join(directory, batch.id)
    await mkdir(run, { mode: 0o700 })
    const next = join(run, 'report.tmp')
    return await scheduleBatch(batch, execute, {
      signal,
      async save(report) {
        // The latest complete snapshot survives a partial write or a cancelled CLI.
        await writeFile(next, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
        try {
          await rename(next, join(run, 'report.json'))
        } finally {
          await rm(next, { force: true })
        }
      },
    })
  } finally {
    await lock.close()
    await unlink(lockPath)
  }
}
