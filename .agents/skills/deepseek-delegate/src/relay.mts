import { access, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { batchId, batchStatus, validateBatch } from './batch.mjs'
import {
  DISPATCH_SCHEMA,
  HANDOFF_SCHEMA,
  type AcpAgentName,
  type AcpDispatchPlanItem,
  type AcpDispatchResult,
  type AcpDispatchTask,
  type AcpDispatchedRun,
  type AcpHubCreateRunRequest,
  type AcpHubCreateRunResponse,
  type AcpHubCreateTurnRequest,
  type AcpHubCreateTurnResponse,
  type AcpHubRunSnapshot,
  type BatchDispatchResult,
  type BatchRecoveryPolicy,
  type BatchTaskKind,
  type DeepSeekDispatchTask,
  type DispatchSpecV1,
  type DispatchTaskSpec,
  type HandoffEntry,
  type HandoffPacketV1,
  type HandoffSource,
  type HeadlessReceipt,
  type LaneTickInspection,
  type ProposedPlanFile,
  type ProposedPlanPacketSummary,
  type RelayTarget,
  type TaskMetadata,
} from './contracts.mjs'
import { DEFAULT_PROVIDER_ID, PROVIDERS, isErrnoException, resolveProviderSpec } from './platform.mjs'

export { DISPATCH_SCHEMA, HANDOFF_SCHEMA }

interface TargetGuidance {
  readonly label: string
  readonly instructions: readonly string[]
}

const TARGET_GUIDANCE: Readonly<Record<RelayTarget, TargetGuidance>> = {
  neon: {
    label: 'Gemini 4 Neon (Planning & Documentation)',
    instructions: [
      'Review the verified facts, requirements, unknowns, and open decisions collected by DeepSeek V4.1 Flash below.',
      'Propose concrete options, clarify goals and scope, and prepare a decision-ready plan for the User.',
      'Do not lock in low-level system architecture without Astra review when structural design is involved.',
      'Once the User approves direction, emit a fenced `json` block with `"schema": "dsd-dispatch-spec/v1"` if tasks are ready to propagate.',
    ],
  },
  astra: {
    label: 'Astra (Architecture & Technical Design)',
    instructions: [
      'Review the verified facts and open technical decisions below within the User-confirmed goal.',
      'Define system boundaries, module responsibilities, interface contracts, dependencies, and verification gates.',
      'Do not alter higher-level product goals without explicit User approval.',
      'Emit a fenced `json` block with `"schema": "dsd-dispatch-spec/v1"` specifying scoped `implement` / `review` tasks and exact acceptance gates for DeepSeek or ACP clients.',
    ],
  },
  user: {
    label: 'User (Direct Decision)',
    instructions: [
      'Review the verified evidence and open decisions gathered by DeepSeek V4.1 Flash below.',
      'Confirm the chosen option(s) and scope before forwarding to Neon, Astra, or execution.',
    ],
  },
}

const BATCH_KINDS: readonly BatchTaskKind[] = ['implement', 'review', 'diagnose', 'intake']
const ACP_AGENTS: readonly AcpAgentName[] = ['deepseek', 'opencode', 'codex']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRelayTarget(value: string): value is RelayTarget {
  return Object.hasOwn(TARGET_GUIDANCE, value)
}

function isBatchTaskKind(value: unknown): value is BatchTaskKind {
  return typeof value === 'string' && BATCH_KINDS.some(kind => kind === value)
}

function isAcpAgentName(value: unknown): value is AcpAgentName {
  return typeof value === 'string' && ACP_AGENTS.some(agent => agent === value)
}

function readJsonOptional<T>(path: string): Promise<T | undefined> {
  return readFile(path, 'utf8').then((text): T => JSON.parse(text)).catch((error: unknown) => {
    if (isErrnoException(error) && error.code === 'ENOENT') return undefined
    throw error
  })
}

function readTextOptional(path: string): Promise<string> {
  return readFile(path, 'utf8').catch((error: unknown) => {
    if (isErrnoException(error) && error.code === 'ENOENT') return ''
    throw error
  })
}

function sanitizeBlock(text: string | null | undefined, limit = 32000): string {
  return String(text ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim().slice(0, limit)
}

async function loadEntryFromRunDir({
  id,
  kind,
  provider,
  model,
  state,
  runDir,
  reason,
}: {
  id: string
  kind?: string
  provider?: string
  model?: string
  state?: string
  runDir: string | null
  reason?: string
}): Promise<HandoffEntry> {
  const receiptPath = runDir ? join(runDir, 'receipt.json') : null
  const answerPath = runDir ? join(runDir, 'answer.md') : null
  const receipt = receiptPath ? await readJsonOptional<HeadlessReceipt>(receiptPath) : undefined
  const answer = answerPath ? sanitizeBlock(await readTextOptional(answerPath)) : ''
  const resolvedState = state ?? (receipt?.completed ? 'completed' : 'incomplete')
  return {
    id,
    kind: kind ?? 'intake',
    provider: provider ?? model?.split('/')[0] ?? DEFAULT_PROVIDER_ID,
    model: model ?? `${DEFAULT_PROVIDER_ID}/${PROVIDERS[DEFAULT_PROVIDER_ID].defaultModel}`,
    state: resolvedState,
    ...(reason ? { reason } : {}),
    checkout: receipt?.checkout ?? null,
    baseCommit: receipt?.baseCommit ?? null,
    sessionId: receipt?.sessionId ?? null,
    exitCode: receipt?.exitCode ?? null,
    finalReason: receipt?.finalReason ?? null,
    tools: receipt?.tools ?? {},
    receiptPath,
    answerPath,
    answer,
  }
}

export async function collectBatchEntries(
  stateRoot: string,
  id: string,
): Promise<{ source: HandoffSource; entries: HandoffEntry[] }> {
  const report = await batchStatus(stateRoot, id)
  const entries: HandoffEntry[] = []
  for (const row of report.tasks ?? []) {
    const finalStage = Array.isArray(row.stages) && row.stages.length ? row.stages.at(-1) : row
    const runDir = finalStage?.runDir ?? row.runDir ?? null
    entries.push(await loadEntryFromRunDir({
      id: row.id,
      kind: row.kind ?? 'intake',
      state: row.state,
      reason: row.reason,
      runDir,
    }))
  }
  return {
    source: { type: 'batch', batchId: report.id, batchState: report.state },
    entries,
  }
}

export async function collectTaskEntries({
  openTask,
  listAttempts,
  project,
  taskNames,
}: {
  openTask: (project: string, name: string) => Promise<string>
  listAttempts: (taskDir: string) => Promise<string[]>
  project: string
  taskNames: readonly string[]
}): Promise<{ source: HandoffSource; entries: HandoffEntry[] }> {
  const entries: HandoffEntry[] = []
  for (const name of taskNames) {
    const taskDir = await openTask(project, name)
    const metadata = await readJsonOptional<TaskMetadata>(join(taskDir, 'task.json'))
    if (!metadata) throw new Error(`Task "${name}" does not exist for project ${project}`)
    const history = await listAttempts(taskDir)
    const last = history.at(-1)
    const runDir = last ? join(taskDir, last, 'run') : null
    entries.push(await loadEntryFromRunDir({
      id: name,
      kind: metadata.kind,
      provider: metadata.provider,
      model: metadata.model,
      runDir,
    }))
  }
  return {
    source: { type: 'tasks', project, tasks: [...taskNames] },
    entries,
  }
}

export function renderHandoffMarkdown(packet: HandoffPacketV1): string {
  const guide = TARGET_GUIDANCE[packet.target]
  const lines = [
    `# ${packet.title}`,
    '',
    `- **Schema:** \`${packet.schema}\``,
    `- **Target:** ${guide.label}`,
    `- **Generated:** ${packet.createdAt}`,
    `- **Source:** ${
      packet.source.type === 'batch'
        ? `batch \`${packet.source.batchId}\` (${packet.source.batchState})`
        : packet.source.type === 'plans'
          ? `plans in \`${packet.source.root}\` (${packet.source.planIds.join(', ')})`
          : `project \`${packet.source.project}\``
    }`,
    `- **Completeness:** ${packet.summary.completed}/${packet.summary.total} completed`,
    '',
  ]
  if (packet.summary.incomplete > 0) {
    lines.push(
      `> **Warning:** ${packet.summary.incomplete} task(s) did not complete cleanly. Review incomplete statuses before making final decisions.`,
      '',
    )
  }
  lines.push('## Handoff instructions (Human → AGY)', '')
  for (const step of guide.instructions) lines.push(`- ${step}`)
  lines.push(
    '',
    '## Collected worker runs',
    '',
    '| Task | Kind | State | Model | Base commit |',
    '| --- | --- | --- | --- | --- |',
  )
  for (const entry of packet.entries) {
    const commit = entry.baseCommit ? `\`${entry.baseCommit.slice(0, 10)}\`` : '—'
    lines.push(`| \`${entry.id}\` | \`${entry.kind}\` | \`${entry.state}\` | \`${entry.model}\` | ${commit} |`)
  }
  lines.push('')
  for (const entry of packet.entries) {
    lines.push(
      `## Findings: \`${entry.id}\``,
      '',
      `- **Checkout:** ${entry.checkout ? `\`${entry.checkout}\`` : '—'}`,
      `- **Session:** ${entry.sessionId ? `\`${entry.sessionId}\`` : '—'}`,
      `- **Receipt:** ${entry.receiptPath ? `\`${entry.receiptPath}\`` : '—'}`,
      ...(entry.reason ? [`- **Failure/Skip reason:** \`${entry.reason}\``] : []),
      '',
      entry.answer || '_(No worker answer recorded.)_',
      '',
    )
  }
  return lines.join('\n')
}

export async function buildHandoffPacket({
  source,
  entries,
  target = 'neon',
  title,
}: {
  source: HandoffSource
  entries: readonly HandoffEntry[]
  target?: string
  title?: string
}): Promise<{ packet: HandoffPacketV1; markdown: string }> {
  if (!isRelayTarget(target)) {
    throw new Error(`Choose --target from: ${Object.keys(TARGET_GUIDANCE).join(', ')}`)
  }
  if (!entries.length) throw new Error('No tasks found to pack')
  const completed = entries.filter(
    entry => entry.state === 'completed' || entry.state === 'passed'
      || entry.state === 'pending_approval' || entry.state === 'already_materialized',
  ).length
  const packet: HandoffPacketV1 = {
    schema: HANDOFF_SCHEMA,
    createdAt: new Date().toISOString(),
    target,
    title: title?.trim() || `AGY Handoff Packet (${target})`,
    source,
    summary: {
      total: entries.length,
      completed,
      incomplete: entries.length - completed,
    },
    entries,
  }
  return { packet, markdown: renderHandoffMarkdown(packet) }
}

export async function writeHandoffPacket(
  outputPath: string,
  packet: HandoffPacketV1,
  markdown: string,
): Promise<{ markdownPath: string; jsonPath: string }> {
  const mdPath = resolve(outputPath)
  const jsonPath = mdPath.endsWith('.md') ? mdPath.slice(0, -3) + '.json' : `${mdPath}.json`
  await mkdir(dirname(mdPath), { recursive: true, mode: 0o700 })
  await writeFile(mdPath, markdown, { mode: 0o600 })
  await writeFile(jsonPath, JSON.stringify(packet, null, 2) + '\n', { mode: 0o600 })
  return { markdownPath: mdPath, jsonPath }
}

/**
 * Parse a `dsd-dispatch-spec/v1` object from either a raw JSON file or a Markdown file containing a fenced `json` block.
 */
export function parseDispatchSpecText(rawText: string): DispatchSpecV1 {
  const trimmed = rawText.trim()
  if (!trimmed) throw new Error('Dispatch spec file is empty')
  let parsed: unknown
  if (trimmed.startsWith('{')) {
    parsed = JSON.parse(trimmed)
  } else {
    const blocks = [...rawText.matchAll(/```json\s*\r?\n([\s\S]*?)```/gi)]
    for (const match of blocks) {
      try {
        const candidate: unknown = JSON.parse(match[1])
        if (isRecord(candidate) && candidate.schema === DISPATCH_SCHEMA) {
          parsed = candidate
          break
        }
      } catch (error) {
        // Ignore non-spec JSON fences inside narrative Markdown.
        void error
      }
    }
    if (!parsed) {
      throw new Error(`No fenced json block with "schema": "${DISPATCH_SCHEMA}" found in Markdown file`)
    }
  }
  return validateDispatchSpec(parsed)
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function parseOptionalRecovery(value: unknown): BatchRecoveryPolicy | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.diagnose !== 'string' || typeof value.repair !== 'string' || typeof value.reevaluate !== 'string') {
    return undefined
  }
  const maxRetries = typeof value.maxRetries === 'number' ? value.maxRetries : 1
  return {
    maxRetries,
    diagnose: value.diagnose,
    repair: value.repair,
    reevaluate: value.reevaluate,
  }
}

export function validateDispatchSpec(spec: unknown): DispatchSpecV1 {
  if (!isRecord(spec)) {
    throw new Error('Dispatch spec must be a JSON object')
  }
  if (spec.schema !== DISPATCH_SCHEMA) {
    throw new Error(`Dispatch spec requires "schema": "${DISPATCH_SCHEMA}"`)
  }
  const id = batchId(spec.id)
  if (!Array.isArray(spec.tasks) || spec.tasks.length < 1 || spec.tasks.length > 128) {
    throw new Error('Dispatch spec must contain 1–128 tasks')
  }
  const seen = new Set<string>()
  const tasks: DispatchTaskSpec[] = spec.tasks.map((input): DispatchTaskSpec => {
    if (!isRecord(input)) throw new Error('Each dispatch task must be a JSON object')
    const taskId = batchId(input.id)
    if (seen.has(taskId)) throw new Error(`Duplicate dispatch task: ${taskId}`)
    seen.add(taskId)
    const targetRaw = input.target ?? (input.projectId && input.checkoutId ? 'acp' : 'deepseek')
    if (targetRaw !== 'deepseek' && targetRaw !== 'acp') {
      throw new Error(`Unsupported dispatch target "${String(targetRaw)}" for ${taskId}`)
    }
    const goal = typeof input.goal === 'string' ? input.goal.trim() : ''
    const brief = typeof input.brief === 'string' ? input.brief.trim() : ''
    if (!goal && !brief) throw new Error(`Task ${taskId} requires either "goal" or "brief"`)
    const resultToReport = typeof input.resultToReport === 'string' ? input.resultToReport : undefined
    const allowedChanges = asStringArray(input.allowedChanges)
    const checks = asStringArray(input.checks)

    if (targetRaw === 'deepseek') {
      const project = input.project
      const checkout = input.checkout
      if (typeof project !== 'string' || !project.trim()) throw new Error(`DeepSeek task ${taskId} requires project`)
      if (typeof checkout !== 'string' || !checkout.trim()) throw new Error(`DeepSeek task ${taskId} requires checkout`)
      const kindRaw = input.kind ?? 'implement'
      if (!isBatchTaskKind(kindRaw)) {
        throw new Error(`Unsupported kind "${String(kindRaw)}" for ${taskId}`)
      }
      const providerArg = typeof input.provider === 'string' ? input.provider : undefined
      const modelArg = typeof input.model === 'string' ? input.model : undefined
      const route = resolveProviderSpec(providerArg, modelArg)
      const timeout = typeof input.timeout === 'number' ? input.timeout : undefined
      const maxRetries = typeof input.maxRetries === 'number' ? input.maxRetries : undefined
      const retryDelay = typeof input.retryDelay === 'number' ? input.retryDelay : undefined
      const gate = Array.isArray(input.gate) && input.gate.every((arg): arg is string => typeof arg === 'string')
        ? input.gate
        : undefined
      const recovery = parseOptionalRecovery(input.recovery)
      const task: DeepSeekDispatchTask = {
        id: taskId,
        target: 'deepseek',
        project,
        checkout,
        kind: kindRaw,
        provider: route.id,
        model: route.model,
        goal,
        brief,
        dependsOn: asStringArray(input.dependsOn),
        allowedChanges,
        checks,
        ...(resultToReport ? { resultToReport } : {}),
        ...(timeout !== undefined ? { timeout } : {}),
        ...(maxRetries !== undefined ? { maxRetries } : {}),
        ...(retryDelay !== undefined ? { retryDelay } : {}),
        ...(gate ? { gate } : {}),
        ...(recovery ? { recovery } : {}),
      }
      return task
    }

    const projectId = input.projectId
    const checkoutId = input.checkoutId
    if (typeof projectId !== 'string' || !projectId.trim()) throw new Error(`ACP task ${taskId} requires projectId`)
    if (typeof checkoutId !== 'string' || !checkoutId.trim()) throw new Error(`ACP task ${taskId} requires checkoutId`)
    const agentRaw = input.agent ?? 'deepseek'
    if (!isAcpAgentName(agentRaw)) {
      throw new Error(`Unsupported ACP agent "${String(agentRaw)}" for ${taskId}`)
    }
    const acpTask: AcpDispatchTask = {
      id: taskId,
      target: 'acp',
      agent: agentRaw,
      projectId,
      checkoutId,
      goal,
      brief,
      allowedChanges,
      checks,
      ...(resultToReport ? { resultToReport } : {}),
    }
    return acpTask
  })

  return {
    schema: DISPATCH_SCHEMA,
    id,
    decisionSummary: typeof spec.decisionSummary === 'string' ? spec.decisionSummary.trim() : '',
    sourcePacket: typeof spec.sourcePacket === 'string' ? spec.sourcePacket.trim() : '',
    tasks,
  }
}

export function renderTaskBrief(spec: DispatchSpecV1, task: DispatchTaskSpec): string {
  const isImplement = task.target === 'deepseek' && task.kind === 'implement'
  const lines = [
    `# Dispatch task: ${task.id}`,
    '',
    ...(spec.decisionSummary ? ['## Approved decision context', '', spec.decisionSummary, ''] : []),
    '## Goal',
    '',
    task.goal,
    '',
    '## Allowed changes',
    '',
    ...(task.allowedChanges.length
      ? task.allowedChanges.map(item => `- ${item}`)
      : [isImplement ? '- Keep edits strictly scoped to the goal above.' : '- Read-only: do not modify repository files.']),
    '',
    '## Checks and acceptance criteria',
    '',
    ...(task.checks.length
      ? task.checks.map(item => `- ${item}`)
      : ['- Verify findings or edits directly and cite exact paths and command results.']),
    '',
    '## Result to report',
    '',
    task.resultToReport?.trim()
      ? task.resultToReport.trim()
      : 'Summarize changed paths (or findings), exact check commands executed, and any residual risks.',
    '',
  ]
  return lines.join('\n')
}

export async function materializeBatchDispatch({
  spec,
  specDir,
  outDir,
  dryRun = false,
}: {
  spec: DispatchSpecV1
  specDir: string
  outDir: string
  dryRun?: boolean
}): Promise<BatchDispatchResult> {
  const deepseekTasks = spec.tasks.filter((task): task is DeepSeekDispatchTask => task.target === 'deepseek')
  if (!deepseekTasks.length) {
    throw new Error('Dispatch spec contains no "deepseek" tasks for --mode batch')
  }
  const targetDir = resolve(outDir)
  const briefsDir = join(targetDir, 'briefs')
  const manifestPath = join(targetDir, 'batch.json')
  const deepseekIds = new Set(deepseekTasks.map(task => task.id))
  const plannedBriefs: { path: string; content: string }[] = []
  const manifestTasks: Record<string, unknown>[] = []

  for (const task of deepseekTasks) {
    const unknownDep = task.dependsOn.find(dep => !deepseekIds.has(dep))
    if (unknownDep) {
      throw new Error(`Batch task "${task.id}" depends on non-batch task "${unknownDep}"`)
    }
    const briefPath = task.brief
      ? resolve(specDir, task.brief)
      : join(briefsDir, `${task.id}.md`)
    if (!task.brief) {
      plannedBriefs.push({ path: briefPath, content: renderTaskBrief(spec, task) })
    }
    const entry: Record<string, unknown> = {
      id: task.id,
      project: resolve(specDir, task.project),
      checkout: resolve(specDir, task.checkout),
      brief: briefPath,
      kind: task.kind,
      provider: task.provider,
      model: task.model,
      dependsOn: [...task.dependsOn],
      ...(task.timeout !== undefined ? { timeout: task.timeout } : {}),
      ...(task.maxRetries !== undefined ? { maxRetries: task.maxRetries } : {}),
      ...(task.retryDelay !== undefined ? { retryDelay: task.retryDelay } : {}),
      ...(task.gate !== undefined ? { gate: [...task.gate] } : {}),
      ...(task.recovery !== undefined ? { recovery: task.recovery } : {}),
    }
    manifestTasks.push(entry)
  }

  const manifest = { id: spec.id, tasks: manifestTasks }
  validateBatch(manifest)

  if (!dryRun) {
    await mkdir(briefsDir, { recursive: true, mode: 0o700 })
    for (const brief of plannedBriefs) {
      await writeFile(brief.path, brief.content, { mode: 0o600 })
    }
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 })
  }

  return {
    mode: 'batch',
    dryRun,
    specId: spec.id,
    manifestPath,
    briefCount: plannedBriefs.length,
    manifest,
  }
}

function defaultHubTokenFile(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (env.ACPHUB_STATE_DIR?.trim()) return join(resolve(env.ACPHUB_STATE_DIR.trim()), 'token')
  if (platform === 'win32' && env.LOCALAPPDATA?.trim()) {
    return join(resolve(env.LOCALAPPDATA.trim()), 'deepseek-acp-hub', 'token')
  }
  return join(env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'deepseek-acp-hub', 'token')
}

async function resolveHubToken({
  token,
  tokenFile,
  env = process.env,
}: {
  token?: string
  tokenFile?: string
  env?: NodeJS.ProcessEnv
}): Promise<string> {
  if (token?.trim()) return token.trim()
  if (env.ACPHUB_TOKEN?.trim()) return env.ACPHUB_TOKEN.trim()
  const path = tokenFile?.trim() ? resolve(tokenFile.trim()) : defaultHubTokenFile(env)
  const content = await readFile(path, 'utf8').catch((error: unknown) => {
    if (isErrnoException(error) && error.code === 'ENOENT') {
      throw new Error(`Set ACPHUB_TOKEN or pass --token-file (checked ${path})`)
    }
    throw error
  })
  const trimmed = content.trim()
  if (!trimmed) throw new Error(`Hub token file is empty: ${path}`)
  return trimmed
}

async function hubJson<TResponse>(
  url: string,
  headers: Record<string, string>,
  body?: AcpHubCreateRunRequest | AcpHubCreateTurnRequest,
): Promise<TResponse> {
  const response = await fetch(url, body === undefined
    ? { headers, signal: AbortSignal.timeout(15000) }
    : {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    })
  const text = await response.text()
  let parsed: unknown = {}
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      // Non-JSON error response body; preserve snippet for error reporting.
      void error
      parsed = { raw: text }
    }
  }
  if (!response.ok) {
    const message = isRecord(parsed) && typeof parsed.error === 'string' ? parsed.error : text.slice(0, 200)
    throw new Error(`ACP Hub ${response.status} at ${url}: ${message}`)
  }
  return parsed as TResponse
}

export async function propagateToAcpHub({
  spec,
  specDir,
  hubUrl = process.env.ACPHUB_URL?.trim() || 'http://127.0.0.1:4358',
  token,
  tokenFile,
  dryRun = false,
  readyTimeoutMs = 30000,
}: {
  spec: DispatchSpecV1
  specDir: string
  hubUrl?: string
  token?: string
  tokenFile?: string
  dryRun?: boolean
  readyTimeoutMs?: number
}): Promise<AcpDispatchResult> {
  const acpTasks = spec.tasks.filter((task): task is AcpDispatchTask => task.target === 'acp')
  if (!acpTasks.length) {
    throw new Error('Dispatch spec contains no "acp" tasks for --mode acp')
  }
  const baseUrl = hubUrl.replace(/\/+$/, '')
  const plan: (AcpDispatchPlanItem & { promptText: string })[] = []
  for (const task of acpTasks) {
    const promptText = task.brief
      ? await readFile(await realpath(resolve(specDir, task.brief)), 'utf8')
      : renderTaskBrief(spec, task)
    plan.push({
      taskId: task.id,
      agent: task.agent,
      projectId: task.projectId,
      checkoutId: task.checkoutId,
      runRequestId: `dispatch-${spec.id}-${task.id}-run`,
      turnRequestId: `dispatch-${spec.id}-${task.id}-turn`,
      promptText,
    })
  }
  if (dryRun) {
    return {
      mode: 'acp',
      dryRun: true,
      specId: spec.id,
      hubUrl: baseUrl,
      planned: plan.map(({ promptText: _ignored, ...item }) => item),
    }
  }

  const bearer = await resolveHubToken({ token, tokenFile })
  const headers = { Authorization: `Bearer ${bearer}`, Accept: 'application/json' }
  const dispatched: AcpDispatchedRun[] = []
  for (const item of plan) {
    const created = await hubJson<AcpHubCreateRunResponse>(`${baseUrl}/v1/runs`, headers, {
      projectId: item.projectId,
      checkoutId: item.checkoutId,
      agent: item.agent,
      clientRequestId: item.runRequestId,
    })
    const deadline = Date.now() + readyTimeoutMs
    let snapshot = await hubJson<AcpHubRunSnapshot>(`${baseUrl}/v1/runs/${created.runId}`, headers)
    while (snapshot.connection === 'starting' && Date.now() < deadline) {
      await delay(150)
      snapshot = await hubJson<AcpHubRunSnapshot>(`${baseUrl}/v1/runs/${created.runId}`, headers)
    }
    if (snapshot.connection !== 'online') {
      throw new Error(`ACP run ${created.runId} for task "${item.taskId}" did not reach online state (state=${snapshot.connection})`)
    }
    const turn = await hubJson<AcpHubCreateTurnResponse>(`${baseUrl}/v1/runs/${created.runId}/turns`, headers, {
      clientRequestId: item.turnRequestId,
      text: item.promptText,
    })
    dispatched.push({
      taskId: item.taskId,
      agent: item.agent,
      projectId: item.projectId,
      checkoutId: item.checkoutId,
      runId: created.runId,
      turnId: turn.turnId,
      connection: snapshot.connection,
      model: snapshot.model ?? null,
    })
  }
  return {
    mode: 'acp',
    dryRun: false,
    specId: spec.id,
    hubUrl: baseUrl,
    dispatched,
  }
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath)
    return true
  } catch (error) {
    // Missing path is expected when probing optional lane/shim/PAUSE files.
    void error
    return false
  }
}

/**
 * Inspect a File-as-Queue workspace for a 1-tick lane run (`PAUSE` kill-switch first, 0 tokens if paused).
 */
export async function inspectLaneTick({
  root,
  gitRoot,
  handoffDir = 'worker_handoff',
  lane = 'LANE_AUTO_CONTENT.md',
}: {
  root: string
  gitRoot: string
  handoffDir?: string
  lane?: string
}): Promise<LaneTickInspection> {
  const resolvedRoot = await realpath(root)
  const resolvedGitRoot = await realpath(gitRoot)
  const laneName = lane.endsWith('.md') ? lane : `${lane}.md`
  const queueDir = join(resolvedRoot, handoffDir)
  const pauseFile = join(queueDir, 'PAUSE')
  const laneFile = join(queueDir, 'lanes', laneName)
  const candidateShim = join(resolvedRoot, 'scripts', 'worker-handoff.mjs')
  const shimPath = await pathExists(candidateShim) ? candidateShim : null

  if (await pathExists(pauseFile)) {
    const pauseReason = sanitizeBlock(await readTextOptional(pauseFile), 1000) || 'PAUSE file present'
    return {
      status: 'paused',
      root: resolvedRoot,
      gitRoot: resolvedGitRoot,
      handoffDir,
      pauseFile,
      pauseReason,
      laneFile,
      laneName,
      shimPath,
      brief: '',
    }
  }

  if (!await pathExists(laneFile)) {
    const lanesDir = join(queueDir, 'lanes')
    const available = await readdir(lanesDir).catch((error: unknown) => {
      if (isErrnoException(error) && error.code === 'ENOENT') return [] as string[]
      throw error
    })
    const hint = available.length ? ` Available lanes: ${available.sort().join(', ')}` : ''
    throw new Error(`Lane file not found: ${laneFile}.${hint}`)
  }

  const relativeLane = `${handoffDir}/lanes/${laneName}`
  const briefLines = [
    `# File-as-Queue Lane Tick (\`${laneName}\`)`,
    '',
    `Read \`${relativeLane}\` in \`${resolvedRoot}\` first, then execute its instructions (\`PAUSE\` check -> atomic claim of 1 item -> resolve -> verify -> submit) strictly **once** and stop.`,
    '',
    '## Execution rules',
    `- Workspace root: \`${resolvedRoot}\``,
    `- Lane protocol: \`${relativeLane}\``,
    ...(shimPath ? ['- Queue CLI shim: `node scripts/worker-handoff.mjs`'] : []),
    '- Perform at most **1** claimed unit (maker, planner, or reviewer per lane rules) and terminate immediately after submitting or checkpointing.',
    '- If `PAUSE` exists or no actionable item is available, stop cleanly without editing files.',
    '- Do not run `git commit` or `git push`, and never auto-approve Fail-Closed canonical `proposed_plan` files.',
    '',
    '## Result to report',
    '- Claimed context or plan ID (or idle/paused status)',
    '- Verification command outcomes',
    '- Emitted receipt, audit, checkpoint, or `proposed.json` path',
    '',
  ]

  return {
    status: 'ready',
    root: resolvedRoot,
    gitRoot: resolvedGitRoot,
    handoffDir,
    pauseFile,
    laneFile,
    laneName,
    shimPath,
    brief: briefLines.join('\n'),
  }
}

function renderProposedPlanMarkdown(
  plan: ProposedPlanFile,
  {
    root,
    planPath,
    hasShim,
    materializedIds,
  }: {
    root: string
    planPath: string
    hasShim: boolean
    materializedIds: ReadonlySet<string>
  },
): string {
  const packets: readonly ProposedPlanPacketSummary[] = Array.isArray(plan.proposedPackets) ? plan.proposedPackets : []
  const rationale = sanitizeBlock(plan.rationaleKo ?? plan.rationale ?? '', 4000)
  const lines = [
    `- **Plan ID:** \`${plan.planId}\``,
    `- **Planner Worker:** \`${plan.plannerWorkerId ?? 'unknown'}\``,
    `- **Emitted At:** ${plan.emittedAt ?? '—'}`,
    `- **Proposed File:** \`${planPath}\``,
    `- **Proposed Packets:** ${packets.length} (${materializedIds.size} already in manifest)`,
    '',
    '### Rationale',
    '',
    rationale || '_(No rationale recorded.)_',
    '',
    '### Proposed Packets',
    '',
    '| Context ID | Priority | Workstream | Depends On | Write Paths | Tier |',
    '| --- | --- | --- | --- | --- | --- |',
  ]
  for (const packet of packets) {
    const deps = packet.dependsOn?.length ? packet.dependsOn.join(', ') : '—'
    const writeCount = packet.exclusiveWritePaths?.length ?? 0
    const tier = packet.budget?.tier ?? '—'
    lines.push(
      `| \`${packet.contextId}\` | ${packet.priority ?? '—'} | ${packet.workstream ?? '—'} | ${deps} | ${writeCount} | ${tier} |`,
    )
  }
  lines.push('')
  for (const packet of packets) {
    const title = packet.titleKo ?? packet.title ?? packet.contextId
    const goal = packet.goalKo ?? packet.goal ?? ''
    lines.push(`#### \`${packet.contextId}\` — ${title}`, '')
    if (goal) lines.push(goal, '')
    if (packet.exclusiveWritePaths?.length) {
      lines.push('- **Exclusive Write Paths:**', ...packet.exclusiveWritePaths.map(item => `  - \`${item}\``))
    }
    if (packet.deliverables?.length) {
      lines.push('- **Deliverables:**', ...packet.deliverables.map(item => `  - ${item}`))
    }
    if (packet.verificationCommands?.length) {
      lines.push('- **Verification Commands:**', ...packet.verificationCommands.map(item => `  - \`${item}\``))
    }
    if (packet.rejectionGates?.length) {
      lines.push('- **Rejection Gates:**', ...packet.rejectionGates.map(item => `  - ${item}`))
    }
    lines.push('')
  }
  lines.push(
    '### Human / Host Approval Commands (Run ONLY After AGY + User Approval)',
    '',
    '```sh',
    ...(hasShim
      ? [`node ${join(root, 'scripts', 'worker-handoff.mjs')} approve-plan ${plan.planId} --approved-by user-agy`]
      : []),
    `acp-queue approve-plan ${plan.planId} --root ${root} --approved-by user-agy`,
    '```',
  )
  return lines.join('\n')
}

/**
 * Collect Fail-Closed `worker_handoff/plans/*.proposed.json` files into AGY handoff entries.
 */
export async function collectProposedPlanEntries({
  root,
  handoffDir = 'worker_handoff',
  planId,
}: {
  root: string
  handoffDir?: string
  planId?: string
}): Promise<{ source: HandoffSource; entries: HandoffEntry[] }> {
  const resolvedRoot = await realpath(root)
  const plansDir = join(resolvedRoot, handoffDir, 'plans')
  const files = (await readdir(plansDir).catch((error: unknown) => {
    if (isErrnoException(error) && error.code === 'ENOENT') return [] as string[]
    throw error
  })).filter(file => file.endsWith('.proposed.json')).sort()

  const filtered = planId
    ? files.filter(file => file === `${planId}.proposed.json` || basename(file, '.proposed.json') === planId)
    : files

  if (!filtered.length) {
    throw new Error(
      planId
        ? `Proposed plan "${planId}" not found under ${plansDir}`
        : `No *.proposed.json files found under ${plansDir}`,
    )
  }

  const manifest = await readJsonOptional<{ packets?: readonly { contextId?: string }[] }>(
    join(resolvedRoot, handoffDir, 'manifest.json'),
  )
  const manifestIds = new Set(
    (manifest?.packets ?? [])
      .map(packet => packet.contextId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0),
  )
  const hasShim = await pathExists(join(resolvedRoot, 'scripts', 'worker-handoff.mjs'))

  const entries: HandoffEntry[] = []
  const planIds: string[] = []
  for (const file of filtered) {
    const planPath = join(plansDir, file)
    const raw = await readJsonOptional<ProposedPlanFile>(planPath)
    if (!raw || typeof raw.planId !== 'string' || !Array.isArray(raw.proposedPackets)) {
      throw new Error(`Invalid proposed plan file: ${planPath}`)
    }
    const packetIds = raw.proposedPackets
      .map((packet: ProposedPlanPacketSummary) => packet.contextId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
    const materializedIds = new Set(packetIds.filter(id => manifestIds.has(id)))
    const alreadyMaterialized = packetIds.length > 0 && materializedIds.size === packetIds.length
    planIds.push(raw.planId)
    entries.push({
      id: raw.planId,
      kind: 'planning_gate',
      provider: 'acp-file-queue',
      model: raw.plannerWorkerId ?? 'planner',
      state: alreadyMaterialized ? 'already_materialized' : 'pending_approval',
      checkout: resolvedRoot,
      baseCommit: null,
      sessionId: null,
      exitCode: 0,
      finalReason: alreadyMaterialized ? 'already_materialized' : 'awaiting_host_approval',
      tools: {},
      receiptPath: planPath,
      answerPath: null,
      answer: renderProposedPlanMarkdown(raw, {
        root: resolvedRoot,
        planPath,
        hasShim,
        materializedIds,
      }),
    })
  }

  return {
    source: { type: 'plans', root: resolvedRoot, handoffDir, planIds },
    entries,
  }
}
