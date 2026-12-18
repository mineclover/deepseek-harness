import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'
import {
  inspectAllSpaces,
  parseMarkdownTableRow,
  parseSpaceCatalogMarkdown,
  renderSpaceReadinessBrief,
  renderSpaceReadinessMatrix,
} from '../scripts/space-readiness.mjs'

const exec = promisify(execFile)
const dsdScript = fileURLToPath(new URL('../scripts/dsd.mjs', import.meta.url))

test('parseMarkdownTableRow preserves escaped pipes inside Space titles', () => {
  const row = '| `ai-shortform-drama` | AI 숏폼 드라마 \\| 아키텍처 관리 | `page_space_7d003ca7606c81918d7fce2213acef43` | 8 | 8 | 3 | 0 | `blake3` | `2026-12-17T21:35:46.935Z` | `2026-12-18T15:57:35.555Z` | [open](https://chatgpt.com/space/s/page_space_7d003ca7606c81918d7fce2213acef43) | [INDEX.md](/tmp/space/INDEX.md) | `/tmp/repo` |'
  const cells = parseMarkdownTableRow(row)
  assert.equal(cells.length, 13)
  assert.equal(cells[1], 'AI 숏폼 드라마 | 아키텍처 관리')

  const entries = parseSpaceCatalogMarkdown(`# Catalog\n| Alias | Name | Space ID | Pages | Verified | Ext Refs | Att | Hash | Synced At | Last Checked | ChatGPT | Local Index | Linked Repo |\n| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- | --- | --- | --- | --- |\n${row}\n`)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].alias, 'ai-shortform-drama')
  assert.equal(entries[0].name, 'AI 숏폼 드라마 | 아키텍처 관리')
  assert.equal(entries[0].pages, 8)
  assert.equal(entries[0].verified, 8)
  assert.equal(entries[0].localIndexPath, '/tmp/space/INDEX.md')
  assert.equal(entries[0].linkedRepo, '/tmp/repo')
})

test('inspectAllSpaces classifies all readiness stages and counts open issues across bullet, TODO, and table formats', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-space-readiness-'))
  try {
    const gptSpace = join(root, 'gpt_space')
    const reposRoot = join(root, 'repos')
    await mkdir(join(gptSpace, 'projects'), { recursive: true })
    await mkdir(reposRoot, { recursive: true })

    const makeSpace = async (spaceId, verified = 5) => {
      const dir = join(gptSpace, spaceId)
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'INDEX.md'), '# Index\n')
      await writeFile(join(dir, '.space-mirror.json'), '{"schema":"chatgpt-space-mirror/v1"}\n')
      await writeFile(join(dir, 'id-map.json'), '{}\n')
      return { indexPath: join(dir, 'INDEX.md'), verified }
    }

    const s1 = await makeSpace('page_space_0001')
    const repo1 = join(reposRoot, 'alpha-intake')
    await mkdir(join(repo1, '.git'), { recursive: true })
    await writeFile(join(repo1, 'ISSUES.md'), '# Issues\n- **TODO** First task\n- [ ] Second task\n- [x] Done task\n')

    const s2 = await makeSpace('page_space_0002')
    const repo2 = join(reposRoot, 'beta-ready')
    await mkdir(join(repo2, '.git'), { recursive: true })
    await mkdir(join(repo2, 'worker_handoff', 'lanes'), { recursive: true })
    await mkdir(join(repo2, 'scripts'), { recursive: true })
    await writeFile(join(repo2, 'worker_handoff', 'blueprint.json'), '{}\n')
    await writeFile(join(repo2, 'worker_handoff', 'manifest.json'), '{}\n')
    await writeFile(join(repo2, 'scripts', 'worker-handoff.mjs'), 'export {}\n')
    await writeFile(join(repo2, 'ISSUES.md'), '## 열린 작업\n\n| 작업 | 비고 |\n| --- | --- |\n| 항목 A | 진행 |\n| 항목 B | 대기 |\n')

    const s3 = await makeSpace('page_space_0003')
    const repo3 = join(reposRoot, 'gamma-pending-plan')
    await mkdir(join(repo3, 'worker_handoff', 'plans'), { recursive: true })
    await writeFile(join(repo3, 'worker_handoff', 'plans', 'PLAN-01.proposed.json'), '{}')

    const s4 = await makeSpace('page_space_0004')
    const repo4 = join(reposRoot, 'delta-paused')
    await mkdir(join(repo4, 'worker_handoff'), { recursive: true })
    await writeFile(join(repo4, 'worker_handoff', 'PAUSE'), 'Frozen\n')

    const s5 = await makeSpace('page_space_0005', 3)
    const repo5 = join(reposRoot, 'epsilon-drift')
    await mkdir(repo5, { recursive: true })

    const s6 = await makeSpace('page_space_0006')
    const repo6 = join(reposRoot, 'zeta-missing')

    const catalogLines = [
      '# ChatGPT Space Local Mirror Catalog',
      '',
      '| Alias | Name | Space ID | Pages | Verified | Ext Refs | Att | Hash | Synced At | Last Checked | ChatGPT | Local Index | Linked Repo |',
      '| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- | --- | --- | --- | --- |',
      `| \`alpha\` | Alpha | \`page_space_0001\` | 5 | 5 | 0 | 0 | \`blake3\` | \`2026-12-18T00:00:00Z\` | \`2026-12-18T00:00:00Z\` | [open](https://chatgpt.com/space/s/page_space_0001) | [INDEX.md](${s1.indexPath}) | \`${repo1}\` |`,
      `| \`beta\` | Beta | \`page_space_0002\` | 5 | 5 | 0 | 0 | \`blake3\` | \`2026-12-18T00:00:00Z\` | \`2026-12-18T00:00:00Z\` | [open](https://chatgpt.com/space/s/page_space_0002) | [INDEX.md](${s2.indexPath}) | \`${repo2}\` |`,
      `| \`gamma\` | Gamma | \`page_space_0003\` | 5 | 5 | 0 | 0 | \`blake3\` | \`2026-12-18T00:00:00Z\` | \`2026-12-18T00:00:00Z\` | [open](https://chatgpt.com/space/s/page_space_0003) | [INDEX.md](${s3.indexPath}) | \`${repo3}\` |`,
      `| \`delta\` | Delta | \`page_space_0004\` | 5 | 5 | 0 | 0 | \`blake3\` | \`2026-12-18T00:00:00Z\` | \`2026-12-18T00:00:00Z\` | [open](https://chatgpt.com/space/s/page_space_0004) | [INDEX.md](${s4.indexPath}) | \`${repo4}\` |`,
      `| \`epsilon\` | Epsilon | \`page_space_0005\` | 5 | 3 | 0 | 0 | \`blake3\` | \`2026-12-18T00:00:00Z\` | \`2026-12-18T00:00:00Z\` | [open](https://chatgpt.com/space/s/page_space_0005) | [INDEX.md](${s5.indexPath}) | \`${repo5}\` |`,
      `| \`zeta\` | Zeta | \`page_space_0006\` | 5 | 5 | 0 | 0 | \`blake3\` | \`2026-12-18T00:00:00Z\` | \`2026-12-18T00:00:00Z\` | [open](https://chatgpt.com/space/s/page_space_0006) | [INDEX.md](${s6.indexPath}) | \`${repo6}\` |`,
    ]
    await writeFile(join(gptSpace, 'CATALOG.md'), catalogLines.join('\n') + '\n')

    const reports = await inspectAllSpaces(gptSpace)
    const byAlias = Object.fromEntries(reports.map(item => [item.alias, item]))
    assert.equal(byAlias.alpha.stage, 'needs_intake')
    assert.equal(byAlias.alpha.issues.openItems, 2)
    assert.equal(byAlias.alpha.issues.doneItems, 1)
    assert.equal(byAlias.alpha.gates.g1SourceAndTargetPinned, 'pass')

    assert.equal(byAlias.beta.stage, 'queue_ready')
    assert.equal(byAlias.beta.issues.openItems, 2)
    assert.equal(byAlias.beta.queue.hasShim, true)
    assert.match(byAlias.beta.nextCommand, /lane-tick/)

    assert.equal(byAlias.gamma.stage, 'queue_pending_plan_approval')
    assert.deepEqual(byAlias.gamma.queue.pendingPlans, ['PLAN-01'])
    assert.match(byAlias.gamma.nextCommand, /pack-plans/)

    assert.equal(byAlias.delta.stage, 'queue_paused')
    assert.equal(byAlias.epsilon.stage, 'mirror_drift')
    assert.equal(byAlias.zeta.stage, 'unlinked_or_missing')

    const matrix = renderSpaceReadinessMatrix(reports)
    assert.match(matrix, /Total Spaces:\*\* 6/)
    assert.match(matrix, /`beta` \| `queue_ready`/)

    const brief = renderSpaceReadinessBrief(byAlias.alpha, gptSpace)
    assert.match(brief, /G1 — Source & Target Pinned/)
    assert.match(brief, /READY_FOR_BLUEPRINT/)

    const cliAll = await exec(process.execPath, [dsdScript, 'space-readiness', '--all', '--gpt-space-root', gptSpace, '--json'])
    const parsedAll = JSON.parse(cliAll.stdout)
    assert.equal(parsedAll.length, 6)

    const outBrief = join(root, 'alpha-brief.md')
    const cliBrief = await exec(process.execPath, [
      dsdScript,
      'space-readiness',
      '--space',
      'alpha',
      '--gpt-space-root',
      gptSpace,
      '--output',
      outBrief,
    ])
    const parsedBrief = JSON.parse(cliBrief.stdout)
    assert.equal(parsedBrief.briefPath, outBrief)
    assert.match(await readFile(outBrief, 'utf8'), /Orchestration Readiness Intake \(`alpha`\)/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('readiness --root works source-agnostically with local repos and external docs without ChatGPT Space', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-generic-readiness-'))
  try {
    const repo = join(root, 'scene-app')
    const externalSpec = join(root, 'obsidian-plan.md')
    await mkdir(join(repo, '.git'), { recursive: true })
    await writeFile(join(repo, 'package.json'), '{"name":"scene-app"}\n')
    await writeFile(join(repo, 'TODO.md'), '- [ ] Build canvas shell\n- [ ] Add tests\n')
    await writeFile(externalSpec, '# Plan\nExternal spec from Obsidian/Drive/Notion.\n')

    const dry = await exec(process.execPath, [
      dsdScript,
      'readiness',
      '--root',
      repo,
      '--source',
      externalSpec,
      '--dry-run',
    ])
    const parsed = JSON.parse(dry.stdout)
    assert.equal(parsed.id, 'scene-app')
    assert.equal(parsed.channel, 'external-docs')
    assert.equal(parsed.stage, 'needs_intake')
    assert.equal(parsed.gates.g1SourceAndTargetPinned, 'pass')
    assert.equal(parsed.issues.openItems, 2)
    assert.match(parsed.brief, /External Input Sources/)
    assert.match(parsed.brief, /obsidian-plan\.md/)
    assert.match(parsed.brief, /NEEDS_MORE_PLANNING/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('run-headless.mjs supports --read-only on an unborn Git checkout and preserves answers up to 32KB', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deepseek-unborn-readonly-'))
  try {
    const repo = join(root, 'repo')
    const binDir = join(root, 'bin')
    const runDir = join(root, 'run')
    const taskFile = join(root, 'task.md')
    await mkdir(repo, { recursive: true })
    await mkdir(binDir, { recursive: true })
    await exec('git', ['init', '-q'], { cwd: repo })
    await writeFile(join(repo, 'ISSUES.md'), '- **TODO** Item 1\n')
    await writeFile(taskFile, 'Inspect repository in read-only mode.\n')

    const longAnswer = 'SECTION_START\n' + 'A'.repeat(10000) + '\nSECTION_END'
    const fakeDsh = join(binDir, 'dsh')
    await writeFile(fakeDsh, `#!/usr/bin/env node
if (process.argv.includes('--version')) {
  console.log('0.3.0-test')
  process.exit(0)
}
const text = ${JSON.stringify(longAnswer)}
console.log(JSON.stringify({ type: 'session', sessionId: 'sess-unborn-01' }))
console.log(JSON.stringify({ type: 'final', sessionId: 'sess-unborn-01', reason: { kind: 'completed' }, text }))
`, { mode: 0o755 })

    const runnerScript = fileURLToPath(new URL('../scripts/run-headless.mjs', import.meta.url))
    await exec(process.execPath, [runnerScript, repo, taskFile, runDir, '--read-only', '--inspect-changes'], {
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}`, DSH_BIN: fakeDsh },
    })

    const receipt = JSON.parse(await readFile(join(runDir, 'receipt.json'), 'utf8'))
    const answer = await readFile(join(runDir, 'answer.md'), 'utf8')
    assert.equal(receipt.completed, true)
    assert.equal(receipt.baseCommit, null)
    assert.equal(receipt.headAfter, null)
    assert.ok(answer.includes('SECTION_START'))
    assert.ok(answer.includes('SECTION_END'))
    assert.ok(answer.length > 10000)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
