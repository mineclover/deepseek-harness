import { spawn, execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, open, readFile, readdir, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { batchCapacity, batchConcurrency, batchStatus, readBatch, runBatch } from './batch.mjs'
import { reportHeadless } from './headless-reports.mjs'
import {
  buildHandoffPacket,
  collectBatchEntries,
  collectTaskEntries,
  materializeBatchDispatch,
  parseDispatchSpecText,
  propagateToAcpHub,
  writeHandoffPacket,
} from './relay.mjs'
import {
  ALL_PROVIDER_KEY_ENVS,
  DEFAULT_AMR_LINK_BASE_URL,
  PROVIDERS,
  buildHeadlessPatchYaml,
  buildHomePatchYaml,
  defaultStateRoot,
  isProcessMatching,
  resolveCredentialValue,
  resolveDshHome,
  resolveProviderSpec,
  safeBaseEnv,
} from './platform.mjs'

const runner = fileURLToPath(new URL('./run-headless.mjs', import.meta.url))
const kinds = ['implement', 'review', 'diagnose', 'intake', 'commit']
const readOnlyKinds = ['review', 'diagnose', 'intake']
const usage = `Usage: node dsd.mjs [-P PROJECT] COMMAND [NAME] [options]
  new NAME [--kind implement|review|diagnose|intake|commit] [--provider amr-link|opencode-go] [--model MODEL]
  run NAME -C CHECKOUT [--timeout SECONDS]
  status [NAME]
  result NAME
  followup NAME --brief FILE [--timeout SECONDS]
  cancel NAME
  usage
  pack (--batch ID | --tasks A,B) [--target neon|astra|user] [--title TEXT] [--output FILE] [--json]
  dispatch SPEC_FILE [--mode batch|acp] [--out-dir DIR] [--execute] [--dry-run] [--hub-url URL] [--token-file FILE]
  batch MANIFEST [--dry-run]
  batch-status ID`

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const executeFile = promisify(execFile)
const repositoryRoot = path => realpath(git(path, 'rev-parse', '--show-toplevel'))
const stateRoot = () => defaultStateRoot()
const readJson = path => readFile(path, 'utf8').then(JSON.parse).catch(error => {
  if (error.code !== 'ENOENT') throw error
  return undefined
})
async function save(path, value) {
  const temporary = `${path}.${process.pid}.tmp`
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}

async function openTask(project, name) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name ?? '')) throw new Error('Use a short lowercase task name')
  const commonDir = await realpath(git(project, 'rev-parse', '--path-format=absolute', '--git-common-dir'))
  const key = createHash('sha256').update(commonDir).digest('hex').slice(0, 12)
  return join(stateRoot(), key, name)
}

async function initialize(task, project, kind, { provider, model } = {}) {
  if (!kinds.includes(kind)) throw new Error(`Choose a kind from ${kinds.join(', ')}`)
  const route = resolveProviderSpec(provider, model)
  await mkdir(join(task, '..'), { recursive: true, mode: 0o700 })
  await mkdir(task, { mode: 0o700 })
  const brief = join(task, 'brief.md')
  try {
    await mkdir(join(task, 'home', 'profiles', 'headless'), { recursive: true, mode: 0o700 })
    await mkdir(join(task, 'agents'), { mode: 0o700 })
    const baseURL = process.env.DSD_AMR_LINK_BASE_URL?.trim() || DEFAULT_AMR_LINK_BASE_URL
    await writeFile(
      join(task, 'home', 'cordis.patch.yml'),
      buildHomePatchYaml({ baseURL, extraAmrModels: route.id === 'amr-link' ? [route.model] : [] }),
      { mode: 0o600 },
    )
    await writeFile(
      join(task, 'home', 'profiles', 'headless', 'cordis.patch.yml'),
      buildHeadlessPatchYaml({ provider: route.id, model: route.model }),
      { mode: 0o600 },
    )
    const briefTemplate = kind === 'intake' ? '../references/brief-intake.md' : '../references/brief.md'
    await copyFile(new URL(briefTemplate, import.meta.url), brief)
    await save(join(task, 'task.json'), {
      project,
      kind,
      provider: route.id,
      model: `${route.id}/${route.model}`,
    })
  } catch (error) {
    await rm(task, { recursive: true, force: true })
    throw error
  }
  return brief
}

async function attempts(task) {
  return (await readdir(task)).filter(name => /^attempt-\d{6}$/.test(name)).sort()
}

function isActive(active) {
  if (!active || !Number.isSafeInteger(active.pid) || active.pid <= 0 || !active.runDir?.length) return false
  return isProcessMatching(active.pid, [runner, active.runDir])
}

async function status(task, result = false) {
  const metadata = await readJson(join(task, 'task.json'))
  if (!metadata) throw new Error('Task does not exist. Run new first.')
  const last = (await attempts(task)).at(-1)
  const current = last ? join(task, last) : undefined
  const active = await readJson(join(task, 'active.json'))
  const receipt = current ? await readJson(join(current, 'run', 'receipt.json')) : undefined
  const outcome = current ? await readJson(join(current, 'outcome.json')) : undefined
  const state = isActive(active) ? 'running' : receipt?.completed ? 'completed'
    : outcome ? 'requires review' : last ? 'interrupted' : 'ready'
  const details = {
    name: basename(task),
    kind: metadata.kind,
    provider: metadata.provider ?? metadata.model?.split('/')[0] ?? 'amr-link',
    model: metadata.model,
    state,
  }
  if (current) details.attempt = current
  if (receipt) {
    Object.assign(details, {
      checkout: receipt.checkout, baseCommit: receipt.baseCommit, headAfter: receipt.headAfter,
      exitCode: receipt.exitCode, finalReason: receipt.finalReason, sessionId: receipt.sessionId,
      commitVerified: receipt.commitVerified, tools: receipt.tools,
    })
  }
  console.log(JSON.stringify(details, null, 2))
  if (result && receipt) {
    const answer = await readFile(join(current, 'run', 'answer.md'), 'utf8')
    console.log('\nWorker report\n' + answer.trim())
    console.log('Review ' + join(current, 'run', 'diff.patch') + ' and ' + join(current, 'run', 'status.txt'))
  }
}

async function list(project) {
  const parent = join(await openTask(project, 'placeholder'), '..')
  const entries = await readdir(parent, { withFileTypes: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return []
  })
  for (const entry of entries) {
    if (entry.isDirectory() && await readJson(join(parent, entry.name, 'task.json'))) {
      await status(join(parent, entry.name))
    }
  }
}

async function isolatedEnvironment(task, metadata) {
  const providerId = metadata?.provider || metadata?.model?.split('/')[0] || 'amr-link'
  const spec = PROVIDERS[providerId]
  if (!spec) throw new Error(`Unsupported task provider "${providerId}"`)
  const sourceHome = resolveDshHome(process.env)
  const credential = await resolveCredentialValue(sourceHome, [spec.apiKeyEnv, ...spec.fallbackKeyEnvs], process.env)
  if (!credential) {
    throw new Error(
      `Set ${spec.apiKeyEnv} in ${join(sourceHome, '.credentials.yaml')}, ${join(sourceHome, '.env')}, or the launching environment`,
    )
  }
  return {
    ...safeBaseEnv(process.env),
    [spec.apiKeyEnv]: credential.key,
    DSH_HOME: join(task, 'home'),
    DSH_AGENTS_HOME: join(task, 'agents'),
    DSH_TELEMETRY_DISABLED: '1',
  }
}

async function launch(task, values, followup, { signal, onRun, inspectChanges = false } = {}) {
  signal?.throwIfAborted()
  const metadata = await readJson(join(task, 'task.json'))
  if (!metadata) throw new Error('Task does not exist. Run new first.')
  const lockPath = join(task, 'run.lock')
  const lock = await open(lockPath, 'wx', 0o600).catch(error => {
    if (error.code !== 'EEXIST') throw error
    throw new Error('A run owns this task. Check status before starting another attempt.')
  })
  try {
    const history = await attempts(task)
    let resume
    for (const attempt of history.toReversed()) {
      const path = join(task, attempt, 'run', 'receipt.json')
      const previous = await readJson(path)
      if (previous?.sessionId) {
        resume = { path, previous }
        break
      }
    }
    if (followup && (metadata.kind === 'commit' || !values.brief || !resume)) {
      throw new Error('Follow-up requires a brief file and a previously recorded implementation or read-only session')
    }
    if (!followup && (!values.checkout || resume)) throw new Error('Specify -C CHECKOUT for a new run or use followup for an existing session')

    const checkout = await realpath(followup ? resume.previous.checkout : values.checkout)
    const brief = await realpath(followup ? values.brief : join(task, 'brief.md'))
    const text = await readFile(brief, 'utf8')
    if (!text.trim() || text.includes('<!-- Fill in ')) throw new Error('Complete the task brief before launching')
    const env = await isolatedEnvironment(task, metadata)
    const attempt = join(task, `attempt-${String(history.length + 1).padStart(6, '0')}`)
    await mkdir(attempt, { mode: 0o700 })
    const runDir = join(attempt, 'run')
    const args = [runner, checkout, brief, runDir]
    if (metadata.kind === 'commit') args.push('--commit')
    if (readOnlyKinds.includes(metadata.kind)) args.push('--read-only')
    if (inspectChanges) args.push('--inspect-changes')
    if (followup) args.push('--resume', resume.path)
    if (values.timeout) args.push('--timeout', String(values.timeout))
    signal?.throwIfAborted()
    onRun?.(runDir, history.length + 1, metadata)
    const child = spawn(process.execPath, args, { env, stdio: onRun ? 'ignore' : 'inherit' })
    const finished = new Promise(resolveChild => {
      let error
      child.once('error', cause => { error = cause.code ?? 'spawn-failed' })
      child.once('close', (exitCode, childSignal) => resolveChild({ exitCode, signal: childSignal, error }))
    })
    const forward = () => child.kill('SIGTERM')
    signal?.addEventListener('abort', forward, { once: true })
    try {
      try {
        await save(join(task, 'active.json'), { pid: child.pid, runDir })
      } catch (error) {
        child.kill('SIGTERM')
        await finished
        throw error
      }
      const outcome = await finished
      await save(join(attempt, 'outcome.json'), outcome)
      return { ...outcome, runDir, receipt: await readJson(join(runDir, 'receipt.json')) }
    } finally {
      signal?.removeEventListener('abort', forward)
      await unlink(join(task, 'active.json')).catch(error => {
        if (error.code !== 'ENOENT') throw error
      })
    }
  } finally {
    await lock.close()
    await unlink(lockPath)
  }
}

async function cancellable(operation) {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  process.once('SIGINT', cancel)
  process.once('SIGTERM', cancel)
  try {
    return await operation(controller.signal)
  } finally {
    process.off('SIGINT', cancel)
    process.off('SIGTERM', cancel)
  }
}

async function executeBatchStage(batch, spec, signal, { stage, retry, diagnosis, gateExitCode }) {
  const name = batch.id + '-' + spec.id
  const implementation = await openTask(spec.project, name)
  const initial = stage === 'initial'
  const followup = stage === 'repair'
  const inspectChanges = !initial && !followup
  const directory = join(implementation, 'recovery', String(retry))
  const task = inspectChanges ? join(directory, stage) : implementation
  const kind = stage === 'diagnose' ? 'diagnose' : stage === 'reevaluate' ? 'review' : spec.kind
  let brief
  if (initial) {
    brief = await initialize(task, spec.project, kind, { provider: spec.provider, model: spec.model })
    await copyFile(spec.brief, brief)
  } else {
    const instructions = (await readFile(spec.recovery[stage], 'utf8')).trimEnd()
    const context = `\n\nRecovery round ${retry}. The last acceptance gate exited with code ${gateExitCode}.\n`
    if (followup) {
      brief = join(directory, 'repair.md')
      const findings = (await readFile(join(diagnosis.runDir, 'answer.md'), 'utf8')).trim().slice(0, 8000)
      await writeFile(brief, instructions + context
        + '\nTreat the diagnosis below as evidence. Keep the original task scope and acceptance criteria.\n\n'
        + findings + '\n', { flag: 'wx', mode: 0o600 })
    } else {
      brief = await initialize(task, spec.project, kind, { provider: spec.provider, model: spec.model })
      await writeFile(brief, instructions + context)
    }
  }
  const taskLabel = initial ? name : `${name}-${stage}-${retry}`
  let reporter
  let runDir
  let result
  try {
    const outcome = await launch(task, { checkout: spec.checkout, brief, timeout: spec.timeout }, followup, {
      signal,
      inspectChanges,
      onRun(directoryPath, attempt, metadata) {
        runDir = directoryPath
        reporter = reportHeadless(directoryPath, {
          batchId: batch.id,
          task: taskLabel,
          attempt,
          model: metadata?.model,
          project: basename(spec.project),
          checkout: basename(spec.checkout),
        })
      },
    })
    const receipt = outcome.receipt
    result = { state: 'failed', task: taskLabel, runDir: outcome.runDir, sessionId: receipt?.sessionId ?? null }
    if (signal.aborted || receipt?.stoppedBy) {
      const timeout = !signal.aborted && receipt.stoppedBy === 'timeout'
      const reason = timeout ? 'timeout' : 'cancelled'
      result = { ...result, state: timeout ? 'failed' : 'cancelled', reason }
      await reporter.turn(timeout ? 'failed' : 'interrupted', reason)
    } else if (outcome.exitCode !== 0 || !receipt?.completed) {
      result.reason = receipt?.checkoutUnchanged === false ? 'checkout_changed' : 'worker_failed'
      await reporter.turn('failed', 'turn.failed')
    } else {
      await reporter.turn('ended', 'turn.completed')
      result.state = 'passed'
      if (spec.gate && (initial || stage === 'reevaluate')) {
        try {
          const env = {
            ...process.env,
            DSD_RECEIPT: join(runDir, 'receipt.json'),
            DSD_ANSWER: join(runDir, 'answer.md'),
            DSD_STAGE: stage,
            DSD_RETRY: String(retry),
          }
          for (const secretKey of ALL_PROVIDER_KEY_ENVS) delete env[secretKey]
          await executeFile(spec.gate[0], spec.gate.slice(1), {
            cwd: spec.checkout, env, signal, timeout: spec.timeout * 1000, maxBuffer: 1024 * 1024,
          })
          reporter.verification('passed', 'gate_passed')
        } catch (error) {
          result.state = signal.aborted ? 'cancelled' : 'failed'
          const rejected = Number.isInteger(error.code)
          result.reason = signal.aborted ? 'cancelled' : rejected ? 'gate_failed' : 'gate_error'
          if (rejected) result.gateExitCode = error.code
          reporter.verification('failed', signal.aborted ? 'cancelled' : 'gate_failed')
        }
      }
    }
  } catch (error) {
    result = { state: signal.aborted ? 'cancelled' : 'failed', reason: signal.aborted ? 'cancelled' : 'worker_failed', detail: error.message, task: taskLabel, runDir }
    await reporter?.turn(signal.aborted ? 'interrupted' : 'failed', signal.aborted ? 'cancelled' : 'turn.failed')
  } finally {
    if (reporter && result) result.hubConnected = await reporter.close()
  }
  return result
}

async function checkUsage() {
  const sourceHome = resolveDshHome(process.env)
  const amrCred = await resolveCredentialValue(sourceHome, ['AMR_LINK_API_KEY', 'OPENDESIGN_API_KEY'], process.env)
  const ocCred = await resolveCredentialValue(sourceHome, ['OPENCODE_API_KEY'], process.env)
  const report = {
    'amr-link': {
      configured: Boolean(amrCred),
      quotaApiAvailable: false,
      dashboard: 'https://open-design.ai/cloud/dashboard',
    },
    'opencode-go': {
      configured: Boolean(ocCred),
      quotaApiAvailable: true,
    },
  }
  if (ocCred) {
    try {
      const response = await fetch('https://opencode.ai/zen/go/v1/usage', {
        headers: { Authorization: `Bearer ${ocCred.key}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      })
      if (response.ok) {
        const data = await response.json()
        report['opencode-go'].usage = data.usage ?? data
      } else {
        report['opencode-go'].error = `HTTP ${response.status}`
      }
    } catch (error) {
      report['opencode-go'].error = error.message
    }
  }
  console.log(JSON.stringify(report, null, 2))
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      project: { type: 'string', short: 'P' },
      checkout: { type: 'string', short: 'C' },
      kind: { type: 'string', default: 'implement' },
      provider: { type: 'string' },
      model: { type: 'string' },
      brief: { type: 'string' },
      timeout: { type: 'string' },
      batch: { type: 'string' },
      tasks: { type: 'string' },
      target: { type: 'string', default: 'neon' },
      title: { type: 'string' },
      output: { type: 'string', short: 'o' },
      json: { type: 'boolean', default: false },
      mode: { type: 'string', default: 'batch' },
      'out-dir': { type: 'string' },
      execute: { type: 'boolean', default: false },
      'hub-url': { type: 'string' },
      'token-file': { type: 'string' },
      'dry-run': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  const [command, name, ...extra] = positionals
  if (values.help) return console.log(usage)
  if (!['new', 'run', 'status', 'result', 'followup', 'cancel', 'usage', 'pack', 'dispatch', 'batch', 'batch-status'].includes(command)
    || extra.length || (!name && !['status', 'usage', 'pack'].includes(command))
    || (name && ['usage', 'pack'].includes(command))
    || (values['dry-run'] && !['batch', 'dispatch'].includes(command))) {
    throw new Error(usage)
  }
  if (command === 'usage') return checkUsage()
  if (command === 'pack') {
    const batchArg = values.batch?.trim()
    const tasksArg = values.tasks?.trim()
    if (Boolean(batchArg) === Boolean(tasksArg)) {
      throw new Error('Specify either --batch ID or --tasks NAME1,NAME2')
    }
    const collected = batchArg
      ? await collectBatchEntries(stateRoot(), batchArg)
      : await collectTaskEntries({
        openTask,
        listAttempts: attempts,
        project: await repositoryRoot(values.project ?? process.cwd()),
        taskNames: tasksArg.split(',').map(item => item.trim()).filter(Boolean),
      })
    const { packet, markdown } = await buildHandoffPacket({
      ...collected,
      target: values.target,
      title: values.title,
    })
    if (values.output) {
      const written = await writeHandoffPacket(values.output, packet, markdown)
      return console.log(JSON.stringify({ ...written, summary: packet.summary, target: packet.target }, null, 2))
    }
    return console.log(values.json ? JSON.stringify(packet, null, 2) : markdown)
  }
  if (command === 'dispatch') {
    if (!['batch', 'acp'].includes(values.mode)) throw new Error('Choose --mode batch or --mode acp')
    const specPath = await realpath(name)
    const spec = parseDispatchSpecText(await readFile(specPath, 'utf8'))
    const specDir = join(specPath, '..')
    if (values.mode === 'acp') {
      const result = await propagateToAcpHub({
        spec,
        specDir,
        hubUrl: values['hub-url'],
        tokenFile: values['token-file'],
        dryRun: Boolean(values['dry-run']),
      })
      return console.log(JSON.stringify(result, null, 2))
    }
    const outDir = values['out-dir']?.trim() || join(stateRoot(), 'dispatches', spec.id)
    const staged = await materializeBatchDispatch({
      spec,
      specDir,
      outDir,
      dryRun: Boolean(values['dry-run']),
    })
    if (!values.execute || values['dry-run']) {
      return console.log(JSON.stringify(staged, null, 2))
    }
    const batch = await readBatch(staged.manifestPath, repositoryRoot)
    const report = await cancellable(signal =>
      runBatch(stateRoot(), batch, (specItem, phase) => executeBatchStage(batch, specItem, signal, phase), signal))
    console.log(JSON.stringify({ staged: { manifestPath: staged.manifestPath, specId: staged.specId }, report }, null, 2))
    if (report.state !== 'passed') process.exitCode = 1
    return
  }
  if (command === 'batch-status') return console.log(JSON.stringify(await batchStatus(stateRoot(), name), null, 2))
  if (command === 'batch') {
    const batch = await readBatch(name, repositoryRoot)
    if (values['dry-run']) {
      return console.log(JSON.stringify({ ...batch, capacity: batchCapacity, limit: batchConcurrency }, null, 2))
    }
    const report = await cancellable(signal =>
      runBatch(stateRoot(), batch, (spec, phase) => executeBatchStage(batch, spec, signal, phase), signal))
    console.log(JSON.stringify(report, null, 2))
    if (report.state !== 'passed') process.exitCode = 1
    return
  }
  const project = await repositoryRoot(values.project ?? process.cwd())
  if (command === 'status' && !name) return list(project)
  const task = await openTask(project, name)
  if (command === 'new') {
    return console.log(await initialize(task, project, values.kind, { provider: values.provider, model: values.model }))
  }
  if (command === 'status' || command === 'result') return status(task, command === 'result')
  if (command === 'cancel') {
    const active = await readJson(join(task, 'active.json'))
    if (!isActive(active)) throw new Error('No current runner matches this task')
    process.kill(active.pid, 'SIGTERM')
    return console.log('Cancellation requested. Wait for the runner to exit before resuming.')
  }
  const outcome = await cancellable(signal => launch(task, values, command === 'followup', { signal }))
  if (outcome.exitCode !== 0) process.exitCode = 1
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
