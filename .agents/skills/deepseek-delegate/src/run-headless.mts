import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readFile, realpath, rm, stat, unlink, writeFile, type FileHandle } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'
import type { EventSummary, HeadlessReceipt, PermissionMode, WorkerExecutionResult } from './contracts.mjs'
import {
  isErrnoException,
  isPathWithin,
  normalizeGitObjectDir,
  pathsEqual,
  resolveDshHome,
  spawnDsh,
  spawnDshSync,
} from './platform.mjs'

function command(executable: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  const result = executable === 'dsh'
    ? spawnDshSync(args, { cwd, env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
    : spawnSync(executable, args, { cwd, env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${executable} ${args[0]} failed: ${(result.stderr ?? '').trim()}`)
  return result.stdout
}

function git(cwd: string, ...args: string[]): string {
  return command('git', args, cwd, { ...process.env, GIT_OPTIONAL_LOCKS: '0' })
}

async function resolveOverlayPath(input: string): Promise<string> {
  const trimmed = input.trim()
  if (!trimmed) throw new Error('Overlay path must not be empty')
  let resolved: string
  try {
    resolved = await realpath(trimmed)
  } catch (error: unknown) {
    if (isErrnoException(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw new Error(`Overlay file not found: ${trimmed}`)
    }
    throw error
  }
  const info = await stat(resolved)
  if (!info.isFile()) throw new Error(`Overlay path is not a regular file: ${trimmed}`)
  return resolved
}

async function workingTree(checkout: string, baseCommit: string, runDir: string): Promise<{ tree: string; index: string }> {
  const directory = await mkdtemp(join(runDir, 'tree-'))
  try {
    const objects = join(directory, 'objects')
    await mkdir(objects)
    const existingObjects = normalizeGitObjectDir(
      git(checkout, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').trimEnd(),
    )
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_INDEX_FILE: join(directory, 'index'),
      GIT_OBJECT_DIRECTORY: objects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(existingObjects),
      GIT_OPTIONAL_LOCKS: '0',
    }
    const workGit = (...args: string[]): string => command('git', args, checkout, env)
    workGit('read-tree', baseCommit)
    workGit('add', '-A', '--', '.')
    return { tree: workGit('write-tree').trim(), index: git(checkout, 'ls-files', '--stage', '-z') }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function currentCommit(cwd: string): string | null {
  const result = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd, encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status === 1) return null
  if (result.status !== 0) throw new Error('Could not resolve the checkout HEAD')
  return result.stdout.trim()
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, '/').replace(/^\.\//, '')
  if (normalized.endsWith('/')) {
    const escapedPrefix = normalized.replace(/[.+^${}()|[\]\\*?]/g, '\\$&')
    return new RegExp(`^${escapedPrefix}`)
  }
  let source = '^'
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]
    if (ch === '*' && normalized[i + 1] === '*') {
      source += normalized[i + 2] === '/' ? '(?:.*/)?' : '.*'
      i += normalized[i + 2] === '/' ? 2 : 1
    } else if (ch === '*') {
      source += '[^/]*'
    } else if (ch === '?') {
      source += '[^/]'
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      source += '\\' + ch
    } else {
      source += ch
    }
  }
  source += '$'
  return new RegExp(source)
}

function matchesAnyPattern(relPath: string, regexes: readonly RegExp[]): boolean {
  const normalized = relPath.replace(/\\/g, '/')
  return regexes.some(regex => regex.test(normalized))
}

function parsePorcelainZPaths(output: string): string[] {
  const paths = new Set<string>()
  const entries = output.split('\0')
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (!entry || entry.length < 4) continue
    const code = entry.slice(0, 2)
    const filePath = entry.slice(3)
    if (filePath) paths.add(filePath)
    if ((code.includes('R') || code.includes('C')) && i + 1 < entries.length) {
      const originPath = entries[++i]
      if (originPath) paths.add(originPath)
    }
  }
  return [...paths].sort()
}

async function fingerprintPath(checkout: string, relPath: string): Promise<string> {
  const fullPath = join(checkout, relPath)
  try {
    const info = await lstat(fullPath)
    if (info.isSymbolicLink()) {
      return `symlink:${info.size}:${info.mtimeMs}`
    }
    if (!info.isFile()) return `other:${info.mode}:${info.mtimeMs}`
    const data = await readFile(fullPath)
    return `file:${createHash('sha256').update(data).digest('hex')}`
  } catch (error: unknown) {
    if (isErrnoException(error) && error.code === 'ENOENT') return 'deleted'
    throw error
  }
}

async function snapshotDirtyFiles(checkout: string): Promise<Map<string, string>> {
  const output = git(checkout, 'status', '--porcelain=v1', '-z', '--untracked-files=all')
  const map = new Map<string, string>()
  for (const relPath of parsePorcelainZPaths(output)) {
    map.set(relPath, await fingerprintPath(checkout, relPath))
  }
  return map
}

async function computeChangedFiles(
  checkout: string,
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): Promise<string[]> {
  const candidates = new Set<string>([...before.keys(), ...after.keys()])
  const changed: string[] = []
  for (const relPath of [...candidates].sort()) {
    const prev = before.get(relPath)
    const next = after.get(relPath)
    if (prev !== undefined && next !== undefined) {
      if (prev !== next) changed.push(relPath)
      continue
    }
    // Path appeared or disappeared from git status (e.g. clean -> edited or edited -> reverted).
    changed.push(relPath)
  }
  // Ignore paths whose bytes remained identical across snapshot boundaries if re-reported.
  void checkout
  return changed
}

async function runWorker({
  checkout,
  task,
  events,
  diagnostics,
  args,
  timeoutMs,
}: {
  checkout: string
  task: string
  events: string
  diagnostics: string
  args: readonly string[]
  timeoutMs?: number
}): Promise<WorkerExecutionResult> {
  const handles: FileHandle[] = []
  try {
    for (const [file, flags] of [[task, 'r'], [events, 'wx'], [diagnostics, 'wx']] as const) {
      handles.push(await open(file, flags, 0o600))
    }
    const child = spawnDsh(args, {
      cwd: checkout,
      stdio: handles.map(handle => handle.fd),
    })
    let stoppedBy: string | undefined
    let forceStop: NodeJS.Timeout | undefined
    const stop = (reason: string): void => {
      if (stoppedBy) return
      stoppedBy = reason
      child.kill('SIGTERM')
      forceStop = setTimeout(() => child.kill('SIGKILL'), 5000)
    }
    const onInterrupt = (): void => stop('SIGINT')
    const onTerminate = (): void => stop('SIGTERM')
    process.on('SIGINT', onInterrupt)
    process.on('SIGTERM', onTerminate)
    const timeout = timeoutMs === undefined ? undefined : setTimeout(() => stop('timeout'), timeoutMs)
    try {
      return await new Promise<WorkerExecutionResult>(resolveWorker => {
        let launchError: string | undefined
        child.once('error', error => {
          launchError = isErrnoException(error) && error.code ? error.code : 'spawn-failed'
        })
        child.once('close', (exitCode, signal) => {
          resolveWorker({ exitCode, signal, stoppedBy, launchError })
        })
      })
    } finally {
      clearTimeout(timeout)
      clearTimeout(forceStop)
      process.off('SIGINT', onInterrupt)
      process.off('SIGTERM', onTerminate)
    }
  } finally {
    await Promise.all(handles.map(handle => handle.close()))
  }
}

interface ParsedEventFrame {
  type?: unknown
  sessionId?: unknown
  tool?: unknown
  reason?: { kind?: unknown; error?: { code?: unknown } | null } | null
  text?: unknown
}

async function summarizeEvents(file: string): Promise<EventSummary> {
  let sessionId: string | undefined
  let finalSessionId: string | undefined
  let finalReason: string | null | undefined
  let finalErrorCode: string | null | undefined
  let answer = ''
  let malformedLines = 0
  let finalCount = 0
  const tools: Record<string, number> = Object.create(null)
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    if (!line.trim()) continue
    let event: ParsedEventFrame | null
    try {
      event = JSON.parse(line)
    } catch (error) {
      // Malformed JSONL line is counted in malformedLines to fail completion verification.
      void error
      malformedLines++
      continue
    }
    if (!event || typeof event.type !== 'string') {
      malformedLines++
      continue
    }
    if (event.type === 'session' && typeof event.sessionId === 'string') sessionId = event.sessionId
    if (event.type === 'tool_call' && typeof event.tool === 'string') {
      tools[event.tool] = (Object.hasOwn(tools, event.tool) ? tools[event.tool] : 0) + 1
    }
    if (event.type === 'final') {
      finalCount++
      if (typeof event.sessionId === 'string') finalSessionId = event.sessionId
      finalReason = typeof event.reason?.kind === 'string' ? event.reason.kind : null
      finalErrorCode = typeof event.reason?.error?.code === 'string' ? event.reason.error.code : null
      answer = typeof event.text === 'string' ? event.text.slice(0, 32000).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '') : ''
    }
  }
  return { sessionId, finalSessionId, finalReason, finalErrorCode, finalCount, malformedLines, tools, answer }
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      resume: { type: 'string' },
      timeout: { type: 'string' },
      overlay: { type: 'string' },
      cwd: { type: 'string' },
      'allow-dirty': { type: 'boolean', default: false },
      commit: { type: 'boolean', default: false },
      'read-only': { type: 'boolean', default: false },
      'inspect-changes': { type: 'boolean', default: false },
      'allow-path': { type: 'string', multiple: true },
    },
  })
  if (positionals.length !== 3) {
    throw new Error('Usage: node run-headless.mjs <checkout> <task-file> <new-run-dir> [--resume <receipt.json> | --commit] [--read-only [--inspect-changes]] [--allow-dirty] [--allow-path <glob>] [--overlay <patch.yml>] [--cwd <dir>] [--timeout <seconds>]')
  }
  const allowPathPatterns = (values['allow-path'] ?? []).map(item => item.trim()).filter(Boolean)
  const allowPathRegexes = allowPathPatterns.map(globToRegExp)
  if (values.commit && (values.resume || values['read-only'] || values['allow-dirty'])) {
    throw new Error('--commit needs a fresh writable session')
  }
  if (values['allow-dirty'] && values['read-only']) {
    throw new Error('--allow-dirty cannot be combined with --read-only')
  }
  if (values['inspect-changes'] && (!values['read-only'] || values.resume)) {
    throw new Error('--inspect-changes needs a fresh read-only session')
  }
  const overlayPath = values.overlay === undefined ? undefined : await resolveOverlayPath(values.overlay)
  const permissionMode: PermissionMode = values['read-only'] ? 'read-only' : 'workspace-write'
  const [checkoutArg, taskArg, runArg] = positionals
  const timeoutSeconds = values.timeout === undefined ? undefined : Number(values.timeout)
  if (timeoutSeconds !== undefined
    && (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 86400)) {
    throw new Error('Timeout must be an integer between 1 and 86400 seconds')
  }
  const checkout = await realpath(checkoutArg)
  if (!pathsEqual(checkout, await realpath(git(checkout, 'rev-parse', '--show-toplevel').trim()))) {
    throw new Error('Pass the root of the target Git checkout')
  }
  const workingDir = values.cwd ? await realpath(values.cwd) : checkout
  if (!pathsEqual(workingDir, checkout) && !isPathWithin(checkout, workingDir)) {
    throw new Error('--cwd must point inside the target Git checkout')
  }
  const taskSource = await realpath(taskArg)
  const runPath = resolve(runArg)
  const runDir = join(await realpath(dirname(runPath)), basename(runPath))
  if (isPathWithin(checkout, taskSource) || isPathWithin(checkout, runDir)) {
    throw new Error('Put the task file and run directory outside the worker checkout')
  }
  const taskText = await readFile(taskSource, 'utf8')
  if (!taskText.trim()) throw new Error('The task file is empty')

  const lock = join(git(checkout, 'rev-parse', '--absolute-git-dir').trim(), 'dsh-orchestrate.lock')
  const lockHandle = await open(lock, 'wx', 0o600).catch((error: unknown) => {
    if (isErrnoException(error) && error.code === 'EEXIST') {
      throw new Error(`Another run owns this checkout or left a lock at ${lock}`)
    }
    throw error
  })
  try {
    await lockHandle.writeFile(`${process.pid}\n`)
    const baseCommit = currentCommit(checkout)
    const statusBefore = git(checkout, 'status', '--short', '--untracked-files=all')
    let stagedTree: string | undefined
    let stagedPatch: string | undefined
    if (values.commit) {
      if (!isPathWithin(checkout, await realpath(dirname(lock)))) {
        throw new Error('Use an isolated checkout with its Git directory inside the workspace for a commit task')
      }
      if (!git(checkout, 'diff', '--cached', '--name-only', '-z')
        || git(checkout, 'diff', '--name-only', '-z')
        || git(checkout, 'ls-files', '--others', '--exclude-standard', '-z')) {
        throw new Error('Commit mode needs staged changes and a clean unstaged worktree')
      }
      stagedTree = git(checkout, 'write-tree').trim()
      stagedPatch = git(checkout, 'diff', '--cached', '--no-ext-diff', '--no-textconv', '--binary', '--')
    } else if (!baseCommit && !values['read-only']) {
      throw new Error('Implementation mode needs an existing base commit. To commit prepared files, use --commit.')
    }
    const version = command('dsh', ['--version'], checkout).trim()
    const dshHome = resolve(checkout, resolveDshHome(process.env))
    const resumePath = values.resume ? await realpath(values.resume) : undefined
    const previous: HeadlessReceipt | undefined = resumePath
      ? JSON.parse(await readFile(resumePath, 'utf8'))
      : undefined
    if (previous) {
      if (!pathsEqual(previous.checkout, checkout) || previous.baseCommit !== baseCommit || previous.version !== version
        || !pathsEqual(previous.dshHome, dshHome) || previous.profile !== 'headless'
        || (previous.permissionMode ?? 'workspace-write') !== permissionMode
        || typeof previous.sessionId !== 'string' || !previous.sessionId.trim()) {
        throw new Error('The receipt must identify a Headless session from this checkout, base commit, DSH home, and version')
      }
    } else if (statusBefore && !values.commit && !values['inspect-changes'] && !values['allow-dirty']) {
      throw new Error('Start a new task from a clean checkout or pass the previous receipt to resume')
    }

    await mkdir(runDir, { mode: 0o700 })
    const treeBefore = values['inspect-changes'] && baseCommit ? await workingTree(checkout, baseCommit, runDir) : null
    const dirtyBefore = !values.commit ? await snapshotDirtyFiles(checkout) : null
    const save = (name: string, text: string): Promise<void> => writeFile(join(runDir, name), text, { mode: 0o600, flag: 'wx' })
    const workerTask = values.commit
      ? `${taskText.trimEnd()}\n\nCommit only the existing staged snapshot. Keep working files and Git configuration as they are. Run exactly one local commit and do not push.\n`
      : taskText
    await save('task.md', workerTask)
    const events = join(runDir, 'events.jsonl')
    const diagnostics = join(runDir, 'stderr.log')
    const args = [
      'headless',
      ...(overlayPath ? ['--patch', overlayPath] : []),
      '--json', '--permission-mode', permissionMode, '--approval-policy', 'never',
    ]
    if (previous?.sessionId) args.push('--session-id', previous.sessionId)
    args.push('-')
    const execution = await runWorker({
      checkout: workingDir, task: join(runDir, 'task.md'), events, diagnostics, args,
      ...(timeoutSeconds === undefined ? {} : { timeoutMs: timeoutSeconds * 1000 }),
    })
    const { answer, ...summary } = await summarizeEvents(events)
    const headAfter = currentCommit(checkout)
    const statusAfter = git(checkout, 'status', '--short', '--untracked-files=all')
    const dirtyAfter = dirtyBefore ? await snapshotDirtyFiles(checkout) : null
    const changedFiles = dirtyBefore && dirtyAfter
      ? await computeChangedFiles(checkout, dirtyBefore, dirtyAfter)
      : []
    const scopeViolations = allowPathRegexes.length > 0
      ? changedFiles.filter(filePath => !matchesAnyPattern(filePath, allowPathRegexes))
      : []
    const diffStat = !values.commit && baseCommit && changedFiles.length > 0
      ? git(checkout, 'diff', '--stat', '--no-ext-diff', '--no-textconv', baseCommit, '--', ...changedFiles).trimEnd()
      : ''
    const workerDeltaPatch = !values.commit && baseCommit && changedFiles.length > 0
      ? git(checkout, 'diff', '--no-ext-diff', '--no-textconv', '--binary', baseCommit, '--', ...changedFiles)
      : ''
    const treeAfter = treeBefore && baseCommit ? await workingTree(checkout, baseCommit, runDir) : null
    const checkoutUnchanged = !treeBefore || (treeAfter !== null && treeBefore.tree === treeAfter.tree && treeBefore.index === treeAfter.index)
    const commitVerified = Boolean(stagedTree && headAfter && headAfter !== baseCommit && !statusAfter
      && git(checkout, 'rev-parse', 'HEAD^{tree}').trim() === stagedTree
      && git(checkout, 'rev-list', '--parents', '-1', 'HEAD').trim() === [headAfter, baseCommit].filter(Boolean).join(' '))
    const completed = execution.exitCode === 0 && !execution.stoppedBy && !execution.launchError
      && summary.finalCount === 1 && summary.finalReason === 'completed' && summary.malformedLines === 0
      && Boolean(summary.sessionId) && summary.sessionId === summary.finalSessionId
      && (!previous || previous.sessionId === summary.sessionId)
      && (values.commit ? commitVerified : baseCommit === headAfter)
      && (!values['read-only'] || (statusBefore === statusAfter && checkoutUnchanged))
      && scopeViolations.length === 0
    const receipt: HeadlessReceipt = {
      profile: 'headless',
      version,
      checkout,
      ...(pathsEqual(workingDir, checkout) ? {} : { workingDir }),
      dshHome,
      ...(overlayPath ? { overlay: overlayPath } : {}),
      permissionMode,
      baseCommit,
      headAfter,
      ...(resumePath ? { resumePath } : {}),
      ...(values.commit ? { stagedTree, commitVerified } : {}),
      ...(treeBefore ? { checkoutUnchanged } : {}),
      ...(dirtyBefore ? { changedFiles } : {}),
      ...(scopeViolations.length > 0 ? { scopeViolations } : {}),
      ...(diffStat ? { diffStat } : {}),
      ...execution,
      ...summary,
      completed,
    }
    const diffText = stagedPatch ?? (baseCommit
      ? git(checkout, 'diff', '--no-ext-diff', '--no-textconv', '--binary', baseCommit, '--')
      : '')
    const writes: Promise<void>[] = [
      save('status.txt', statusAfter),
      save('answer.md', answer + '\n'),
      save('diff.patch', diffText),
      save('receipt.json', JSON.stringify(receipt, null, 2) + '\n'),
    ]
    if (workerDeltaPatch) writes.push(save('worker-delta.patch', workerDeltaPatch))
    await Promise.all(writes)
    console.log(`Headless turn ${completed ? 'completed' : 'requires review'}: ${join(runDir, 'receipt.json')}`)
    if (!completed) process.exitCode = 1
  } finally {
    await lockHandle.close()
    await unlink(lock)
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
