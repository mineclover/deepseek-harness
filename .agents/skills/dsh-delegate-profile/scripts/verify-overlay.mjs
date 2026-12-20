#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  buildHeadlessPatchYaml,
  buildHomePatchYaml,
  isErrnoException,
  resolveDshCommand,
} from '../../deepseek-delegate/scripts/platform.mjs'

const GUARD_ROWS = [
  'credentials',
  'authorization',
  'deepseek-account',
  'otel',
  'session-telemetry-otel',
  'session-log-deepseek',
  'plugin-package-inventory-deepseek',
]
const FORBIDDEN_MODEL = 'deepseek-v4-pro'
const USAGE = 'Usage: node verify-overlay.mjs <overlay-path> [--allow-guard-override <id>]... [--json]'

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function stripInlineComment(raw) {
  let quote = null
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (quote) {
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '#' && (i === 0 || /\s/.test(raw[i - 1]))) return raw.slice(0, i).trimEnd()
  }
  return raw.trimEnd()
}

function unquoteYamlScalar(raw) {
  const text = stripInlineComment(raw).trim()
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    return text.slice(1, -1).replace(/\\(["\\])/g, '$1')
  }
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
    return text.slice(1, -1).replace(/''/g, "'")
  }
  return text
}

function isLiteralSkillPath(value) {
  const text = value.trim()
  if (!text) return false
  if (text === '[]' || text === '{}' || text === 'null' || text === '~') return false
  if (text.startsWith('!') || text.includes('!!js') || text.includes('{{')) return false
  return true
}

function splitFlowList(raw) {
  const inner = raw.trim().slice(1, -1)
  const items = []
  let current = ''
  let quote = null
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]
    if (quote) {
      current += ch
      if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
    } else if (ch === ',') {
      items.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  if (current.trim()) items.push(current)
  return items.map(unquoteYamlScalar)
}

function extractCustomSkillDirs(text) {
  const found = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^\s*#/.test(line)) continue
    const match = line.match(/^(\s*)customSkillDirs\s*:\s*(.*)$/)
    if (!match) continue
    const indent = match[1].length
    const rest = stripInlineComment(match[2]).trim()
    if (rest) {
      if (rest.startsWith('[') && rest.endsWith(']')) {
        for (const item of splitFlowList(rest)) {
          if (isLiteralSkillPath(item)) found.push(item)
        }
      } else if (rest.startsWith('!') || rest.includes('!!js')) {
        continue
      } else {
        const value = unquoteYamlScalar(rest)
        if (isLiteralSkillPath(value)) found.push(value)
      }
      continue
    }
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j]
      if (!next.trim()) continue
      if (/^\s*#/.test(next)) continue
      const childIndent = next.length - next.trimStart().length
      const trimmed = next.trimStart()
      if (trimmed.startsWith('- ') || trimmed === '-') {
        if (childIndent < indent) break
        const rawValue = trimmed === '-' ? '' : trimmed.slice(2)
        const value = unquoteYamlScalar(rawValue)
        if (isLiteralSkillPath(value)) found.push(value)
        continue
      }
      if (childIndent <= indent) break
      break
    }
  }
  return [...new Set(found)]
}

function parseConfigRows(text) {
  const rows = new Map()
  const lines = text.split(/\r?\n/)
  let current
  const flush = () => {
    if (!current) return
    rows.set(current.id, current)
    current = undefined
  }
  for (const line of lines) {
    const start = line.match(/^- id:\s*(.+?)\s*$/)
    if (start) {
      flush()
      current = {
        id: unquoteYamlScalar(start[1]),
        disabled: undefined,
        disabledRaw: undefined,
        configEnabled: undefined,
      }
      continue
    }
    if (!current) continue
    if (line.startsWith('# ==') || /^- /.test(line)) {
      flush()
      continue
    }
    const disabled = line.match(/^  disabled:\s*(.*?)\s*$/)
    if (disabled) {
      current.disabledRaw = disabled[1]
      current.disabled = disabled[1] === 'true'
      continue
    }
    const enabled = line.match(/^    enabled:\s*(.*?)\s*$/)
    if (enabled) {
      current.configEnabled = enabled[1] === 'false' ? false : enabled[1] === 'true' ? true : undefined
    }
  }
  flush()
  return rows
}

async function composeWithDsh(overlayPath) {
  const tempRoot = await mkdtemp(join(tmpdir(), 'dsh-delegate-profile-'))
  try {
    const home = join(tempRoot, 'home')
    const profileDir = join(home, 'profiles', 'headless')
    await mkdir(profileDir, { recursive: true, mode: 0o700 })
    await writeFile(join(home, 'cordis.patch.yml'), buildHomePatchYaml(), { mode: 0o600 })
    await writeFile(
      join(profileDir, 'cordis.patch.yml'),
      buildHeadlessPatchYaml({ provider: 'opencode-go', model: 'deepseek-v4.1-flash' }),
      { mode: 0o600 },
    )
    const env = { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1' }
    const args = ['--profile', 'headless', '--patch', overlayPath, '--dump-config']
    const resolved = resolveDshCommand(args, env)
    const run = spawnSync(resolved.command, resolved.args, {
      cwd: process.cwd(),
      env,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
    if (run.error) {
      return { ok: false, error: `Failed to launch dsh (${resolved.command}): ${errorMessage(run.error)}` }
    }
    if (run.status !== 0) {
      const detail = (run.stderr || '').trim() || (run.stdout || '').trim()
      return {
        ok: false,
        error: `dsh --profile headless --patch <overlay> --dump-config failed (exit ${run.status}): ${detail.slice(0, 1000)}`,
      }
    }
    return { ok: true, output: run.stdout }
  } catch (error) {
    return { ok: false, error: `dsh composition failed: ${errorMessage(error)}` }
  } finally {
    await rm(tempRoot, { recursive: true, force: true }).catch((error) => {
      void error
    })
  }
}

function emitResult(result, json) {
  if (json) {
    console.log(JSON.stringify(result, null, 2))
  } else if (result.ok) {
    const satisfied = result.guards.filter(guard => guard.ok).length
    const overrides = result.allowedGuardOverrides?.length
      ? ` (allowed overrides: ${result.allowedGuardOverrides.join(', ')})`
      : ''
    console.log(`PASS ${result.overlay}`)
    console.log(`  guards: ${satisfied}/${result.guards.length} satisfied${overrides}`)
    console.log(`  customSkillDirs: ${result.customSkillDirs.length} checked`)
  } else {
    console.log(`FAIL ${result.overlay}`)
    for (const violation of result.violations) console.log(`  - ${violation}`)
    console.error(`verify-overlay failed: ${result.violations.join('; ')}`)
  }
  process.exitCode = result.ok ? 0 : 1
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      'allow-guard-override': { type: 'string', multiple: true },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
  if (values.help) {
    console.log(USAGE)
    return
  }
  if (positionals.length !== 1) throw new Error(USAGE)

  const overlayArg = positionals[0]
  const violations = []
  const allowedOverrides = new Set()
  for (const raw of values['allow-guard-override'] ?? []) {
    const id = raw.trim()
    if (!id) {
      violations.push('--allow-guard-override requires a non-empty guard row id')
    } else if (!GUARD_ROWS.includes(id)) {
      violations.push(`Unknown guard row id in --allow-guard-override: ${id} (expected: ${GUARD_ROWS.join(', ')})`)
    } else {
      allowedOverrides.add(id)
    }
  }

  let overlayResolved
  const trimmedOverlay = overlayArg.trim()
  if (!trimmedOverlay) {
    violations.push('Overlay path must not be empty')
  } else {
    try {
      const resolved = await realpath(trimmedOverlay)
      const info = await stat(resolved)
      if (!info.isFile()) {
        violations.push(`Overlay path is not a regular file: ${trimmedOverlay}`)
      } else {
        overlayResolved = resolved
      }
    } catch (error) {
      if (isErrnoException(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
        violations.push(`Overlay file not found: ${trimmedOverlay}`)
      } else {
        throw error
      }
    }
  }

  let overlayText
  let dumpText
  const guardChecks = []
  const customSkillChecks = []

  if (overlayResolved) {
    try {
      overlayText = await readFile(overlayResolved, 'utf8')
    } catch (error) {
      violations.push(`Unable to read overlay ${overlayResolved}: ${errorMessage(error)}`)
    }
  }
  if (overlayText !== undefined && overlayText.toLowerCase().includes(FORBIDDEN_MODEL)) {
    violations.push(`Forbidden model "${FORBIDDEN_MODEL}" found in overlay text`)
  }

  if (overlayResolved && overlayText !== undefined) {
    const composed = await composeWithDsh(overlayResolved)
    if (composed.ok) {
      dumpText = composed.output
    } else {
      violations.push(composed.error)
    }
  }

  if (overlayText !== undefined) {
    for (const rawPath of extractCustomSkillDirs(overlayText)) {
      const absolute = isAbsolute(rawPath) ? rawPath : resolve(rawPath)
      let exists = false
      let detail
      try {
        await stat(absolute)
        exists = true
      } catch (error) {
        if (!isErrnoException(error) || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) {
          detail = errorMessage(error)
        }
      }
      customSkillChecks.push({ path: rawPath, resolved: absolute, exists })
      if (!exists) {
        const suffix = `${absolute !== rawPath ? ` (resolved: ${absolute})` : ''}${detail ? ` [${detail}]` : ''}`
        violations.push(`customSkillDirs path does not exist: ${rawPath}${suffix}`)
      }
    }
  }

  if (dumpText !== undefined) {
    if (dumpText.toLowerCase().includes(FORBIDDEN_MODEL)
      && !violations.some(violation => violation.includes(FORBIDDEN_MODEL))) {
      violations.push(`Forbidden model "${FORBIDDEN_MODEL}" found in composed config`)
    }
    const rows = parseConfigRows(dumpText)
    for (const id of GUARD_ROWS) {
      const row = rows.get(id)
      if (allowedOverrides.has(id)) {
        guardChecks.push({
          id,
          ok: true,
          allowedOverride: true,
          ...(row ? { disabled: row.disabled ?? null } : {}),
        })
        continue
      }
      if (!row) {
        guardChecks.push({ id, ok: false })
        violations.push(`Core guard row "${id}" missing from composed headless config`)
        continue
      }
      if (id === 'plugin-package-inventory-deepseek') {
        const ok = row.disabled === true || row.configEnabled === false
        guardChecks.push({ id, ok, disabled: row.disabled ?? null, configEnabled: row.configEnabled ?? null })
        if (!ok) {
          violations.push('Core guard "plugin-package-inventory-deepseek" must stay disabled: true or config.enabled: false')
        }
      } else {
        const ok = row.disabled === true
        guardChecks.push({ id, ok, disabled: row.disabled ?? null })
        if (!ok) {
          violations.push(`Core guard "${id}" must stay disabled: true (found disabled: ${row.disabledRaw ?? 'absent'})`)
        }
      }
    }
  }

  const result = {
    ok: violations.length === 0,
    overlay: overlayResolved ?? overlayArg,
    ...(allowedOverrides.size ? { allowedGuardOverrides: [...allowedOverrides].sort() } : {}),
    composed: dumpText !== undefined,
    guards: guardChecks,
    customSkillDirs: customSkillChecks,
    violations,
  }
  emitResult(result, values.json)
}

main().catch((error) => {
  console.error(`verify-overlay: ${errorMessage(error)}`)
  process.exitCode = 1
})
