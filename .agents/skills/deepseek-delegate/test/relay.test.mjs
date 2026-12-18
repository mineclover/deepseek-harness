import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'
import {
  DISPATCH_SCHEMA,
  HANDOFF_SCHEMA,
  collectProposedPlanEntries,
  inspectLaneTick,
  materializeBatchDispatch,
  parseDispatchSpecText,
  propagateToAcpHub,
} from '../scripts/relay.mjs'

const exec = promisify(execFile)
const dsdScript = fileURLToPath(new URL('../scripts/dsd.mjs', import.meta.url))

test('dsd.mjs pack compiles completed and failed batch entries into Markdown + JSON handoff packets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-relay-pack-'))
  try {
    const state = join(root, 'state')
    const run1 = join(root, 'run-api')
    const run2 = join(root, 'run-ui')
    await mkdir(join(state, 'batches', 'intake-01'), { recursive: true })
    await mkdir(run1, { recursive: true })
    await mkdir(run2, { recursive: true })
    await writeFile(join(run1, 'receipt.json'), JSON.stringify({
      checkout: '/tmp/repo-api',
      baseCommit: 'abcdef1234567890',
      sessionId: 'session-api-1',
      exitCode: 0,
      finalReason: 'completed',
      completed: true,
      tools: { read: 2 },
    }))
    await writeFile(join(run1, 'answer.md'), '### Verified facts\n- API handler lives at `src/api.ts`.\n')
    await writeFile(join(run2, 'receipt.json'), JSON.stringify({
      checkout: '/tmp/repo-ui',
      baseCommit: '1234567890abcdef',
      sessionId: 'session-ui-1',
      exitCode: 1,
      finalReason: 'error',
      completed: false,
      tools: {},
    }))
    await writeFile(join(run2, 'answer.md'), '')
    await writeFile(join(state, 'batches', 'intake-01', 'report.json'), JSON.stringify({
      id: 'intake-01',
      state: 'failed',
      tasks: [
        { id: 'api', kind: 'intake', state: 'passed', runDir: run1 },
        { id: 'ui', kind: 'intake', state: 'failed', reason: 'worker_failed', runDir: run2 },
      ],
    }))

    const outMd = join(root, 'out', 'handoff-astra.md')
    const { stdout } = await exec(
      process.execPath,
      [dsdScript, 'pack', '--batch', 'intake-01', '--target', 'astra', '--title', 'Auth Architecture Intake', '--output', outMd],
      { env: { ...process.env, DEEPSEEK_DELEGATE_HOME: state } },
    )
    const meta = JSON.parse(stdout)
    assert.equal(meta.target, 'astra')
    assert.deepEqual(meta.summary, { total: 2, completed: 1, incomplete: 1 })
    const markdown = await readFile(meta.markdownPath, 'utf8')
    const packet = JSON.parse(await readFile(meta.jsonPath, 'utf8'))
    assert.equal(packet.schema, HANDOFF_SCHEMA)
    assert.equal(packet.entries.length, 2)
    assert.match(markdown, /# Auth Architecture Intake/)
    assert.match(markdown, /Astra \(Architecture & Technical Design\)/)
    assert.match(markdown, /Warning:.*1 task\(s\) did not complete cleanly/)
    assert.match(markdown, /API handler lives at `src\/api\.ts`/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('parseDispatchSpecText extracts dsd-dispatch-spec/v1 from Markdown and materializes batch manifests', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-relay-dispatch-'))
  try {
    const markdown = [
      '# Approved Plan from AGY',
      '',
      'Here is the decision summary and dispatch specification:',
      '',
      '```json',
      JSON.stringify({
        schema: DISPATCH_SCHEMA,
        id: 'rollout-01',
        decisionSummary: 'Use Flash-only worker with explicit test gate.',
        tasks: [
          {
            id: 'impl-core',
            target: 'deepseek',
            project: './repo',
            checkout: './wt-core',
            kind: 'implement',
            goal: 'Add token rotation helper.',
            allowedChanges: ['src/token.ts'],
            checks: ['node --test'],
            gate: ['node', '--test'],
          },
          {
            id: 'review-core',
            target: 'deepseek',
            project: './repo',
            checkout: './wt-review',
            kind: 'review',
            dependsOn: ['impl-core'],
            goal: 'Review token rotation diff.',
          },
        ],
      }, null, 2),
      '```',
      '',
    ].join('\n')

    const spec = parseDispatchSpecText(markdown)
    assert.equal(spec.id, 'rollout-01')
    assert.equal(spec.tasks.length, 2)
    assert.equal(spec.tasks[0].provider, 'amr-link')
    assert.equal(spec.tasks[0].model, 'deepseek-v4.1-flash-1214')

    const outDir = join(root, 'staged')
    const staged = await materializeBatchDispatch({ spec, specDir: root, outDir, dryRun: false })
    assert.equal(staged.briefCount, 2)
    const manifest = JSON.parse(await readFile(staged.manifestPath, 'utf8'))
    assert.equal(manifest.id, 'rollout-01')
    assert.equal(manifest.tasks[0].model, 'deepseek-v4.1-flash-1214')
    const briefText = await readFile(manifest.tasks[0].brief, 'utf8')
    assert.match(briefText, /Use Flash-only worker with explicit test gate\./)
    assert.match(briefText, /Add token rotation helper\./)
    assert.doesNotMatch(briefText, /<!-- Fill in /)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('propagateToAcpHub creates idempotent runs, waits for online, and submits turns', async () => {
  const calls = []
  let pollCount = 0
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer test-hub-token')
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined
    calls.push({ method: req.method, url: req.url, body })
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'POST' && req.url === '/v1/runs') {
      res.writeHead(201)
      return res.end(JSON.stringify({ runId: '00000000-0000-4000-8000-000000000001', connection: 'starting' }))
    }
    if (req.method === 'GET' && req.url === '/v1/runs/00000000-0000-4000-8000-000000000001') {
      pollCount++
      res.writeHead(200)
      return res.end(JSON.stringify({
        runId: '00000000-0000-4000-8000-000000000001',
        connection: pollCount >= 2 ? 'online' : 'starting',
        model: 'amr-link/deepseek-v4.1-flash-1214',
      }))
    }
    if (req.method === 'POST' && req.url === '/v1/runs/00000000-0000-4000-8000-000000000001/turns') {
      res.writeHead(202)
      return res.end(JSON.stringify({ turnId: '00000000-0000-4000-8000-000000000002', phase: 'submitting' }))
    }
    res.writeHead(404)
    res.end(JSON.stringify({ error: 'not found' }))
  })
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
  try {
    const { port } = server.address()
    const spec = parseDispatchSpecText(JSON.stringify({
      schema: DISPATCH_SCHEMA,
      id: 'acp-sync',
      decisionSummary: 'Propagate approved architecture review.',
      tasks: [
        {
          id: 'check-boundary',
          target: 'acp',
          agent: 'deepseek',
          projectId: 'proj-a',
          checkoutId: 'wt-a',
          goal: 'Verify module boundaries.',
        },
      ],
    }))
    const dry = await propagateToAcpHub({ spec, specDir: process.cwd(), hubUrl: `http://127.0.0.1:${port}`, dryRun: true })
    assert.equal(dry.dryRun, true)
    assert.equal(dry.planned[0].runRequestId, 'dispatch-acp-sync-check-boundary-run')
    assert.equal(calls.length, 0)

    const live = await propagateToAcpHub({
      spec,
      specDir: process.cwd(),
      hubUrl: `http://127.0.0.1:${port}`,
      token: 'test-hub-token',
    })
    assert.equal(live.dispatched.length, 1)
    assert.equal(live.dispatched[0].runId, '00000000-0000-4000-8000-000000000001')
    assert.equal(live.dispatched[0].turnId, '00000000-0000-4000-8000-000000000002')
    assert.equal(live.dispatched[0].model, 'amr-link/deepseek-v4.1-flash-1214')
    assert.equal(calls.at(-1).body.clientRequestId, 'dispatch-acp-sync-check-boundary-turn')
    assert.match(calls.at(-1).body.text, /Verify module boundaries\./)
  } finally {
    await new Promise(resolveClose => server.close(resolveClose))
  }
})

test('lane-tick short-circuits on PAUSE with 0 tokens and builds a 1-tick brief on --dry-run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-lane-tick-'))
  try {
    const repo = join(root, 'repo')
    const queueRoot = join(repo, 'sub-queue')
    await mkdir(join(queueRoot, 'worker_handoff', 'lanes'), { recursive: true })
    await mkdir(join(queueRoot, 'scripts'), { recursive: true })
    await exec('git', ['init', '-q'], { cwd: repo })
    await writeFile(join(queueRoot, 'worker_handoff', 'lanes', 'LANE_AUTO_CONTENT.md'), '# Auto Lane\n')
    await writeFile(join(queueRoot, 'scripts', 'worker-handoff.mjs'), 'export {}\n')

    const dry = await exec(process.execPath, [dsdScript, 'lane-tick', '--root', queueRoot, '--dry-run'])
    const dryJson = JSON.parse(dry.stdout)
    assert.equal(dryJson.status, 'dry-run')
    assert.equal(dryJson.laneName, 'LANE_AUTO_CONTENT.md')
    assert.equal(dryJson.model, 'amr-link/deepseek-v4.1-flash-1214')
    assert.match(dryJson.brief, /LANE_AUTO_CONTENT\.md/)
    assert.match(dryJson.brief, /worker-handoff\.mjs/)

    await writeFile(join(queueRoot, 'worker_handoff', 'PAUSE'), 'Wave acceptance freeze\n')
    const paused = await exec(process.execPath, [dsdScript, 'lane-tick', '--root', queueRoot])
    const pausedJson = JSON.parse(paused.stdout)
    assert.equal(pausedJson.status, 'paused')
    assert.match(pausedJson.pauseReason, /Wave acceptance freeze/)

    const inspected = await inspectLaneTick({ root: queueRoot, gitRoot: repo })
    assert.equal(inspected.status, 'paused')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('pack-plans extracts Fail-Closed proposed.json files into an AGY handoff packet with approve-plan commands', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-pack-plans-'))
  try {
    const plansDir = join(root, 'worker_handoff', 'plans')
    await mkdir(plansDir, { recursive: true })
    await mkdir(join(root, 'scripts'), { recursive: true })
    await writeFile(join(root, 'scripts', 'worker-handoff.mjs'), 'export {}\n')
    await writeFile(join(root, 'worker_handoff', 'manifest.json'), JSON.stringify({ packets: [] }))
    await writeFile(join(plansDir, 'PLAN-CANON-01.proposed.json'), JSON.stringify({
      format: 'atelier-proposed-task-plan/v1',
      planId: 'PLAN-CANON-01',
      plannerWorkerId: 'deepseek-planner-01',
      emittedAt: '2026-12-19T00:00:00.000Z',
      rationaleKo: '보호 디렉터리 수정으로 호스트 승인이 필요합니다.',
      proposedPackets: [
        {
          contextId: 'CTX-CANON-01',
          priority: 'P1',
          workstream: 'WS-1',
          dependsOn: ['PLAN-CANON-01'],
          titleKo: '정본 반영',
          goalKo: '정본 스키마를 업데이트합니다.',
          exclusiveWritePaths: ['resources/canon.json'],
          verificationCommands: ['node scripts/worker-handoff.mjs verify CTX-CANON-01'],
          budget: { tier: 'medium' },
        },
      ],
    }, null, 2))

    const collected = await collectProposedPlanEntries({ root })
    assert.equal(collected.source.type, 'plans')
    assert.deepEqual(collected.source.planIds, ['PLAN-CANON-01'])
    assert.equal(collected.entries[0].state, 'pending_approval')

    const { stdout } = await exec(process.execPath, [dsdScript, 'pack-plans', '--root', root, '--json'])
    const packet = JSON.parse(stdout)
    assert.equal(packet.schema, HANDOFF_SCHEMA)
    assert.equal(packet.target, 'astra')
    assert.equal(packet.summary.completed, 1)
    assert.equal(packet.summary.incomplete, 0)
    assert.match(packet.entries[0].answer, /CTX-CANON-01/)
    assert.match(packet.entries[0].answer, /approve-plan PLAN-CANON-01/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
