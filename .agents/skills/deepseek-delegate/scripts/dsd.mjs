import { spawn, execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, open, readFile, readdir, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { batchCapacity, batchConcurrency, batchStatus, readBatch, runBatch } from './batch.mjs';
import { reportHeadless } from './headless-reports.mjs';
import { ALL_PROVIDER_KEY_ENVS, DEFAULT_AMR_LINK_BASE_URL, DEFAULT_PROVIDER_ID, PROVIDERS, buildHeadlessPatchYaml, buildHomePatchYaml, defaultStateRoot, isErrnoException, isProcessMatching, isProviderId, resolveCredentialValue, resolveDshHome, resolveProviderSpec, safeBaseEnv, } from './platform.mjs';
import { buildHandoffPacket, collectBatchEntries, collectProposedPlanEntries, collectTaskEntries, inspectLaneTick, materializeBatchDispatch, parseDispatchSpecText, propagateToAcpHub, writeHandoffPacket, } from './relay.mjs';
import { buildRetryContinuationBrief, classifyRetryDecision, parseRetryPolicy, retryBackoffMs, } from './retry.mjs';
import { defaultGptSpaceRoot, findSpaceCatalogEntry, inspectAllSpaces, inspectSpaceReadiness, inspectWorkspaceReadiness, renderReadinessBrief, renderSpaceReadinessMatrix, } from './space-readiness.mjs';
const runner = fileURLToPath(new URL('./run-headless.mjs', import.meta.url));
const kinds = ['implement', 'review', 'diagnose', 'intake', 'commit'];
const readOnlyKinds = ['review', 'diagnose', 'intake'];
const usage = `Usage: node dsd.mjs [-P PROJECT] COMMAND [NAME] [options]
  new NAME [--kind implement|review|diagnose|intake|commit] [--provider opencode-go|amr-link] [--model MODEL]
  run NAME [-C CHECKOUT] [--overlay PATCH_YML] [--require-clean] [--allow-path GLOB]... [--timeout SECONDS] [--max-retries N] [--retry-delay SECONDS]
  status [NAME]
  result NAME
  followup NAME --brief FILE [--timeout SECONDS] [--max-retries N] [--retry-delay SECONDS]
  cancel NAME
  usage
  pack (--batch ID | --tasks A,B) [--target neon|astra|user] [--title TEXT] [--output FILE] [--json]
  pack-plans --root DIR [--handoff-dir DIR] [--plan PLAN_ID] [--target astra|neon|user] [--title TEXT] [--output FILE] [--json]
  lane-tick --root DIR [--lane FILE] [--handoff-dir DIR] [--provider opencode-go|amr-link] [--model MODEL] [--timeout SECONDS] [--max-retries N] [--retry-delay SECONDS] [--dry-run]
  readiness (--root DIR [--source A,B] | --space ALIAS | --all-spaces) [--handoff-dir DIR] [--gpt-space-root DIR] [--run] [--target neon|astra|user] [--output FILE] [--dry-run] [--json]
  dispatch SPEC_FILE [--mode batch|acp] [--out-dir DIR] [--execute] [--dry-run] [--hub-url URL] [--token-file FILE]
  batch MANIFEST [--dry-run]
  batch-status ID`;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const executeFile = promisify(execFile);
const repositoryRoot = (path) => realpath(git(path, 'rev-parse', '--show-toplevel'));
const stateRoot = () => defaultStateRoot();
function isTaskKind(value) {
    return kinds.some(kind => kind === value);
}
function isReadOnlyKind(value) {
    return readOnlyKinds.some(kind => kind === value);
}
async function resolveOverlayPath(input) {
    const trimmed = input.trim();
    if (!trimmed)
        throw new Error('Overlay path must not be empty');
    let resolved;
    try {
        resolved = await realpath(trimmed);
    }
    catch (error) {
        if (isErrnoException(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
            throw new Error(`Overlay file not found: ${trimmed}`);
        }
        throw error;
    }
    const info = await stat(resolved);
    if (!info.isFile())
        throw new Error(`Overlay path is not a regular file: ${trimmed}`);
    return resolved;
}
function readJson(path) {
    return readFile(path, 'utf8').then((text) => JSON.parse(text)).catch((error) => {
        if (isErrnoException(error) && error.code === 'ENOENT')
            return undefined;
        throw error;
    });
}
async function save(path, value) {
    const temporary = `${path}.${process.pid}.tmp`;
    try {
        await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
        await rename(temporary, path);
    }
    finally {
        await rm(temporary, { force: true });
    }
}
async function openTask(project, name) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name ?? ''))
        throw new Error('Use a short lowercase task name');
    const commonDir = await realpath(git(project, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
    const key = createHash('sha256').update(commonDir).digest('hex').slice(0, 12);
    return join(stateRoot(), key, name);
}
async function initialize(task, project, kindArg, { provider, model } = {}) {
    if (!isTaskKind(kindArg))
        throw new Error(`Choose a kind from ${kinds.join(', ')}`);
    const route = resolveProviderSpec(provider, model);
    await mkdir(join(task, '..'), { recursive: true, mode: 0o700 });
    await mkdir(task, { mode: 0o700 });
    const brief = join(task, 'brief.md');
    try {
        await mkdir(join(task, 'home', 'profiles', 'headless'), { recursive: true, mode: 0o700 });
        await mkdir(join(task, 'agents'), { mode: 0o700 });
        const baseURL = process.env.DSD_AMR_LINK_BASE_URL?.trim() || DEFAULT_AMR_LINK_BASE_URL;
        await writeFile(join(task, 'home', 'cordis.patch.yml'), buildHomePatchYaml({ baseURL, extraAmrModels: route.id === 'amr-link' ? [route.model] : [] }), { mode: 0o600 });
        await writeFile(join(task, 'home', 'profiles', 'headless', 'cordis.patch.yml'), buildHeadlessPatchYaml({ provider: route.id, model: route.model }), { mode: 0o600 });
        const briefTemplate = kindArg === 'intake' ? '../references/brief-intake.md' : '../references/brief.md';
        await copyFile(new URL(briefTemplate, import.meta.url), brief);
        const metadata = {
            project,
            kind: kindArg,
            provider: route.id,
            model: `${route.id}/${route.model}`,
        };
        await save(join(task, 'task.json'), metadata);
    }
    catch (error) {
        await rm(task, { recursive: true, force: true });
        throw error;
    }
    return brief;
}
async function attempts(task) {
    return (await readdir(task)).filter(name => /^attempt-\d{6}$/.test(name)).sort();
}
function isActive(active) {
    if (!active || !Number.isSafeInteger(active.pid) || active.pid <= 0 || !active.runDir?.length)
        return false;
    return isProcessMatching(active.pid, [runner, active.runDir]);
}
async function readLiveProgress(eventsPath) {
    let mtimeIso;
    let raw;
    try {
        const info = await stat(eventsPath);
        mtimeIso = info.mtime.toISOString();
        raw = await readFile(eventsPath, 'utf8');
    }
    catch (error) {
        if (isErrnoException(error) && error.code === 'ENOENT')
            return undefined;
        throw error;
    }
    let turn;
    let step;
    let toolCount = 0;
    let lastTool;
    let lastEventAt = mtimeIso;
    for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed)
            continue;
        let event;
        try {
            event = JSON.parse(trimmed);
        }
        catch {
            continue;
        }
        if (!event || typeof event !== 'object')
            continue;
        if (typeof event.timestamp === 'string' && event.timestamp.length > 0)
            lastEventAt = event.timestamp;
        if (typeof event.turn === 'number' && Number.isInteger(event.turn))
            turn = event.turn;
        if (typeof event.step === 'number' && Number.isInteger(event.step))
            step = event.step;
        if (event.type === 'tool_call' && typeof event.tool === 'string') {
            toolCount++;
            lastTool = event.tool;
        }
    }
    return {
        ...(lastEventAt ? { lastEventAt } : {}),
        ...(turn !== undefined ? { turn } : {}),
        ...(step !== undefined ? { step } : {}),
        toolCount,
        ...(lastTool ? { lastTool } : {}),
    };
}
async function status(task, result = false) {
    const metadata = await readJson(join(task, 'task.json'));
    if (!metadata)
        throw new Error('Task does not exist. Run new first.');
    const last = (await attempts(task)).at(-1);
    const current = last ? join(task, last) : undefined;
    const active = await readJson(join(task, 'active.json'));
    const receipt = current ? await readJson(join(current, 'run', 'receipt.json')) : undefined;
    const outcome = current ? await readJson(join(current, 'outcome.json')) : undefined;
    const state = isActive(active) ? 'running' : receipt?.completed ? 'completed'
        : outcome ? 'requires review' : last ? 'interrupted' : 'ready';
    const details = {
        name: basename(task),
        kind: metadata.kind,
        provider: metadata.provider ?? metadata.model?.split('/')[0] ?? DEFAULT_PROVIDER_ID,
        model: metadata.model,
        state,
    };
    if (current)
        details.attempt = current;
    if (current && (state === 'running' || !receipt)) {
        const progress = await readLiveProgress(join(current, 'run', 'events.jsonl'));
        if (progress)
            details.progress = progress;
    }
    if (receipt) {
        Object.assign(details, {
            checkout: receipt.checkout, baseCommit: receipt.baseCommit, headAfter: receipt.headAfter,
            exitCode: receipt.exitCode, finalReason: receipt.finalReason, sessionId: receipt.sessionId,
            commitVerified: receipt.commitVerified, tools: receipt.tools,
            ...(receipt.changedFiles !== undefined ? { changedFiles: receipt.changedFiles } : {}),
            ...(receipt.scopeViolations !== undefined ? { scopeViolations: receipt.scopeViolations } : {}),
            ...(receipt.diffStat !== undefined ? { diffStat: receipt.diffStat } : {}),
        });
    }
    console.log(JSON.stringify(details, null, 2));
    if (result && receipt && current) {
        const answer = await readFile(join(current, 'run', 'answer.md'), 'utf8');
        console.log('\nWorker report\n' + answer.trim());
        const deltaPath = receipt.changedFiles && receipt.changedFiles.length > 0
            ? join(current, 'run', 'worker-delta.patch')
            : join(current, 'run', 'diff.patch');
        console.log('Review ' + deltaPath + ' and ' + join(current, 'run', 'status.txt'));
    }
}
async function list(project) {
    const parent = join(await openTask(project, 'placeholder'), '..');
    const entries = await readdir(parent, { withFileTypes: true }).catch((error) => {
        if (isErrnoException(error) && error.code === 'ENOENT')
            return [];
        throw error;
    });
    for (const entry of entries) {
        if (entry.isDirectory() && await readJson(join(parent, entry.name, 'task.json'))) {
            await status(join(parent, entry.name));
        }
    }
}
async function isolatedEnvironment(task, metadata) {
    const providerId = metadata.provider || metadata.model?.split('/')[0] || DEFAULT_PROVIDER_ID;
    if (!isProviderId(providerId))
        throw new Error(`Unsupported task provider "${providerId}"`);
    const spec = PROVIDERS[providerId];
    const sourceHome = resolveDshHome(process.env);
    const credential = await resolveCredentialValue(sourceHome, [spec.apiKeyEnv, ...spec.fallbackKeyEnvs], process.env);
    if (!credential) {
        const setupScript = join(dirname(runner), 'setup-dsh.mjs');
        const setupGuide = resolve(dirname(runner), '..', 'references', 'setup.md');
        throw new Error(`Set ${spec.apiKeyEnv} in ${join(sourceHome, '.credentials.yaml')}, ${join(sourceHome, '.env')}, or the launching environment. Setup: node ${setupScript} --mount-agy (guide: ${setupGuide})`);
    }
    return {
        ...safeBaseEnv(process.env),
        [spec.apiKeyEnv]: credential.key,
        DSH_HOME: join(task, 'home'),
        DSH_AGENTS_HOME: join(task, 'agents'),
        DSH_TELEMETRY_DISABLED: '1',
    };
}
async function launchWithRetry(task, values, followup, policy, options = {}) {
    const metadata = await readJson(join(task, 'task.json'));
    if (!metadata)
        throw new Error('Task does not exist. Run new first.');
    let currentValues = values;
    let currentFollowup = followup;
    let retries = 0;
    let lastRetryReason;
    for (;;) {
        const effectiveInspectChanges = Boolean(options.inspectChanges || (!currentFollowup && isReadOnlyKind(metadata.kind) && !currentValues.requireClean));
        const outcome = await launch(task, currentValues, currentFollowup, { ...options, inspectChanges: effectiveInspectChanges });
        const stderrText = await readFile(join(outcome.runDir, 'stderr.log'), 'utf8').catch((error) => {
            if (isErrnoException(error) && error.code === 'ENOENT')
                return '';
            throw error;
        });
        const decision = classifyRetryDecision({
            kind: metadata.kind,
            outcome,
            receipt: outcome.receipt,
            stderrText,
            inspectChanges: effectiveInspectChanges,
            aborted: options.signal?.aborted ?? false,
        });
        if (!decision.shouldRetry || retries >= policy.maxRetries) {
            return { ...outcome, attempts: retries + 1, retries, ...(lastRetryReason ? { lastRetryReason } : {}) };
        }
        retries++;
        lastRetryReason = decision.reason;
        const waitMs = retryBackoffMs(policy.retryDelaySeconds, retries);
        if (!options.onRun) {
            console.error(`Retrying task ${basename(task)} (retry ${retries}/${policy.maxRetries}, mode=${decision.mode}, reason=${decision.reason}`
                + `${waitMs > 0 ? `, wait=${Math.round(waitMs / 1000)}s` : ''})`);
        }
        if (waitMs > 0) {
            await delay(waitMs, undefined, { signal: options.signal });
        }
        if (decision.mode === 'resume') {
            const retryBriefPath = join(task, `retry-${String(retries).padStart(2, '0')}-${Date.now()}.md`);
            await writeFile(retryBriefPath, buildRetryContinuationBrief({
                retryNumber: retries,
                maxRetries: policy.maxRetries,
                decisionReason: decision.reason,
                outcome,
                receipt: outcome.receipt,
            }), { mode: 0o600 });
            currentValues = { ...values, brief: retryBriefPath };
            currentFollowup = true;
        }
        else {
            currentValues = values;
            currentFollowup = followup;
        }
    }
}
async function launch(task, values, followup, { signal, onRun, inspectChanges = false } = {}) {
    signal?.throwIfAborted();
    const metadata = await readJson(join(task, 'task.json'));
    if (!metadata)
        throw new Error('Task does not exist. Run new first.');
    const lockPath = join(task, 'run.lock');
    const lock = await open(lockPath, 'wx', 0o600).catch((error) => {
        if (isErrnoException(error) && error.code === 'EEXIST') {
            throw new Error('A run owns this task. Check status before starting another attempt.');
        }
        throw error;
    });
    try {
        const history = await attempts(task);
        let resume;
        for (const attempt of history.toReversed()) {
            const path = join(task, attempt, 'run', 'receipt.json');
            const previous = await readJson(path);
            if (previous?.sessionId) {
                resume = { path, previous };
                break;
            }
        }
        if (followup && (metadata.kind === 'commit' || !values.brief || !resume)) {
            throw new Error('Follow-up requires a brief file and a previously recorded implementation or read-only session');
        }
        if (!followup && (!values.checkout || resume)) {
            throw new Error('Specify -C CHECKOUT for a new run or use followup for an existing session');
        }
        const checkoutSource = followup ? resume.previous.checkout : values.checkout;
        const briefSource = followup ? values.brief : join(task, 'brief.md');
        const checkout = await realpath(checkoutSource);
        const brief = await realpath(briefSource);
        const text = await readFile(brief, 'utf8');
        if (!text.trim() || text.includes('<!-- Fill in '))
            throw new Error('Complete the task brief before launching');
        const env = await isolatedEnvironment(task, metadata);
        const attempt = join(task, `attempt-${String(history.length + 1).padStart(6, '0')}`);
        await mkdir(attempt, { mode: 0o700 });
        const runDir = join(attempt, 'run');
        const effectiveAllowDirty = !followup
            && !isReadOnlyKind(metadata.kind)
            && metadata.kind !== 'commit'
            && (values.allowDirty ?? !values.requireClean);
        const args = [runner, checkout, brief, runDir];
        if (metadata.kind === 'commit')
            args.push('--commit');
        if (isReadOnlyKind(metadata.kind))
            args.push('--read-only');
        if (inspectChanges)
            args.push('--inspect-changes');
        if (effectiveAllowDirty)
            args.push('--allow-dirty');
        for (const pattern of values.allowPaths ?? []) {
            const trimmed = pattern.trim();
            if (trimmed)
                args.push('--allow-path', trimmed);
        }
        if (values.cwd)
            args.push('--cwd', await realpath(values.cwd));
        if (followup && resume)
            args.push('--resume', resume.path);
        if (values.timeout !== undefined)
            args.push('--timeout', String(values.timeout));
        if (values.overlay)
            args.push('--overlay', values.overlay);
        signal?.throwIfAborted();
        onRun?.(runDir, history.length + 1, metadata);
        const child = spawn(process.execPath, args, { env, stdio: onRun ? 'ignore' : 'inherit' });
        const finished = new Promise(resolveChild => {
            let error;
            child.once('error', cause => {
                error = isErrnoException(cause) && cause.code ? cause.code : 'spawn-failed';
            });
            child.once('close', (exitCode, childSignal) => resolveChild({ exitCode, signal: childSignal, error }));
        });
        const forward = () => { child.kill('SIGTERM'); };
        signal?.addEventListener('abort', forward, { once: true });
        try {
            try {
                if (child.pid !== undefined) {
                    const activeRecord = { pid: child.pid, runDir };
                    await save(join(task, 'active.json'), activeRecord);
                }
            }
            catch (error) {
                child.kill('SIGTERM');
                await finished;
                throw error;
            }
            const outcome = await finished;
            await save(join(attempt, 'outcome.json'), outcome);
            return { ...outcome, runDir, receipt: await readJson(join(runDir, 'receipt.json')) };
        }
        finally {
            signal?.removeEventListener('abort', forward);
            await unlink(join(task, 'active.json')).catch((error) => {
                if (isErrnoException(error) && error.code === 'ENOENT')
                    return;
                throw error;
            });
        }
    }
    finally {
        await lock.close();
        await unlink(lockPath);
    }
}
async function cancellable(operation) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.once('SIGINT', cancel);
    process.once('SIGTERM', cancel);
    try {
        return await operation(controller.signal);
    }
    finally {
        process.off('SIGINT', cancel);
        process.off('SIGTERM', cancel);
    }
}
async function executeBatchStage(batch, spec, signal, { stage, retry, diagnosis, gateExitCode }) {
    const name = batch.id + '-' + spec.id;
    const implementation = await openTask(spec.project, name);
    const initial = stage === 'initial';
    const followup = stage === 'repair';
    const inspectChanges = !initial && !followup;
    const directory = join(implementation, 'recovery', String(retry));
    const task = inspectChanges ? join(directory, stage) : implementation;
    const kind = stage === 'diagnose' ? 'diagnose' : stage === 'reevaluate' ? 'review' : spec.kind;
    let brief;
    if (initial) {
        brief = await initialize(task, spec.project, kind, { provider: spec.provider, model: spec.model });
        await copyFile(spec.brief, brief);
    }
    else {
        const recovery = spec.recovery;
        if (!recovery)
            throw new Error(`Missing recovery briefs for stage "${stage}" in ${spec.id}`);
        const recoveryBriefPath = stage === 'diagnose'
            ? recovery.diagnose
            : stage === 'repair'
                ? recovery.repair
                : recovery.reevaluate;
        const instructions = (await readFile(recoveryBriefPath, 'utf8')).trimEnd();
        const context = `\n\nRecovery round ${retry}. The last acceptance gate exited with code ${gateExitCode}.\n`;
        if (followup) {
            brief = join(directory, 'repair.md');
            const diagnosisDir = diagnosis?.runDir;
            if (!diagnosisDir)
                throw new Error(`Missing diagnosis runDir for repair stage in ${spec.id}`);
            const findings = (await readFile(join(diagnosisDir, 'answer.md'), 'utf8')).trim().slice(0, 8000);
            await writeFile(brief, instructions + context
                + '\nTreat the diagnosis below as evidence. Keep the original task scope and acceptance criteria.\n\n'
                + findings + '\n', { flag: 'wx', mode: 0o600 });
        }
        else {
            brief = await initialize(task, spec.project, kind, { provider: spec.provider, model: spec.model });
            await writeFile(brief, instructions + context);
        }
    }
    const taskLabel = initial ? name : `${name}-${stage}-${retry}`;
    let reporter;
    let runDir;
    let result;
    const retryPolicy = parseRetryPolicy(spec.maxRetries, spec.retryDelay);
    try {
        const outcome = await launchWithRetry(task, { checkout: spec.checkout, brief, timeout: spec.timeout }, followup, retryPolicy, {
            signal,
            inspectChanges,
            onRun(directoryPath, attempt, metadata) {
                runDir = directoryPath;
                if (reporter)
                    void reporter.close();
                reporter = reportHeadless(directoryPath, {
                    batchId: batch.id,
                    task: taskLabel,
                    attempt,
                    model: metadata.model,
                    project: basename(spec.project),
                    checkout: basename(spec.checkout),
                });
            },
        });
        const receipt = outcome.receipt;
        result = {
            state: 'failed',
            task: taskLabel,
            runDir: outcome.runDir,
            sessionId: receipt?.sessionId ?? null,
            attempts: outcome.attempts,
            retries: outcome.retries,
        };
        if (signal.aborted || receipt?.stoppedBy) {
            const timeout = !signal.aborted && receipt?.stoppedBy === 'timeout';
            const reason = timeout ? 'timeout' : 'cancelled';
            result = { ...result, state: timeout ? 'failed' : 'cancelled', reason };
            await reporter?.turn(timeout ? 'failed' : 'interrupted', reason);
        }
        else if (outcome.exitCode !== 0 || !receipt?.completed) {
            result.reason = receipt?.checkoutUnchanged === false ? 'checkout_changed' : 'worker_failed';
            await reporter?.turn('failed', 'turn.failed');
        }
        else {
            await reporter?.turn('ended', 'turn.completed');
            result.state = 'passed';
            if (spec.gate && (initial || stage === 'reevaluate') && runDir) {
                try {
                    const env = {
                        ...process.env,
                        DSD_RECEIPT: join(runDir, 'receipt.json'),
                        DSD_ANSWER: join(runDir, 'answer.md'),
                        DSD_STAGE: stage,
                        DSD_RETRY: String(retry),
                    };
                    for (const secretKey of ALL_PROVIDER_KEY_ENVS)
                        delete env[secretKey];
                    await executeFile(spec.gate[0], spec.gate.slice(1), {
                        cwd: spec.checkout, env, signal, maxBuffer: 1024 * 1024,
                        ...(spec.timeout === undefined ? {} : { timeout: spec.timeout * 1000 }),
                    });
                    reporter?.verification('passed', 'gate_passed');
                }
                catch (error) {
                    result.state = signal.aborted ? 'cancelled' : 'failed';
                    const numericCode = isErrnoException(error) && typeof error.code === 'number' ? error.code : undefined;
                    const rejected = numericCode !== undefined && Number.isInteger(numericCode);
                    result.reason = signal.aborted ? 'cancelled' : rejected ? 'gate_failed' : 'gate_error';
                    if (rejected)
                        result.gateExitCode = numericCode;
                    reporter?.verification('failed', signal.aborted ? 'cancelled' : 'gate_failed');
                }
            }
        }
    }
    catch (error) {
        result = {
            state: signal.aborted ? 'cancelled' : 'failed',
            reason: signal.aborted ? 'cancelled' : 'worker_failed',
            detail: error instanceof Error ? error.message : String(error),
            task: taskLabel,
            runDir,
        };
        await reporter?.turn(signal.aborted ? 'interrupted' : 'failed', signal.aborted ? 'cancelled' : 'turn.failed');
    }
    finally {
        if (reporter && result)
            result.hubConnected = await reporter.close();
    }
    return result;
}
async function checkUsage() {
    const sourceHome = resolveDshHome(process.env);
    const amrCred = await resolveCredentialValue(sourceHome, ['AMR_LINK_API_KEY', 'OPENDESIGN_API_KEY'], process.env);
    const ocCred = await resolveCredentialValue(sourceHome, ['OPENCODE_API_KEY'], process.env);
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
    };
    if (ocCred) {
        try {
            const response = await fetch('https://opencode.ai/zen/go/v1/usage', {
                headers: { Authorization: `Bearer ${ocCred.key}`, Accept: 'application/json' },
                signal: AbortSignal.timeout(8000),
            });
            if (response.ok) {
                const data = await response.json();
                report['opencode-go'].usage = data.usage ?? data;
            }
            else {
                report['opencode-go'].error = `HTTP ${response.status}`;
            }
        }
        catch (error) {
            report['opencode-go'].error = error instanceof Error ? error.message : String(error);
        }
    }
    console.log(JSON.stringify(report, null, 2));
}
async function main() {
    const { positionals, values } = parseArgs({
        allowPositionals: true,
        options: {
            project: { type: 'string', short: 'P' },
            checkout: { type: 'string', short: 'C' },
            'require-clean': { type: 'boolean', default: false },
            'allow-path': { type: 'string', multiple: true },
            kind: { type: 'string', default: 'implement' },
            provider: { type: 'string' },
            model: { type: 'string' },
            brief: { type: 'string' },
            timeout: { type: 'string' },
            overlay: { type: 'string' },
            'max-retries': { type: 'string' },
            'retry-delay': { type: 'string' },
            batch: { type: 'string' },
            tasks: { type: 'string' },
            root: { type: 'string' },
            lane: { type: 'string' },
            'handoff-dir': { type: 'string' },
            plan: { type: 'string' },
            source: { type: 'string' },
            space: { type: 'string' },
            'gpt-space-root': { type: 'string' },
            'all-spaces': { type: 'boolean', default: false },
            all: { type: 'boolean', default: false },
            run: { type: 'boolean', default: false },
            target: { type: 'string' },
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
    });
    const [command, name, ...extra] = positionals;
    if (values.help)
        return console.log(usage);
    if (!command
        || !['new', 'run', 'status', 'result', 'followup', 'cancel', 'usage', 'pack', 'pack-plans', 'lane-tick', 'readiness', 'space-readiness', 'dispatch', 'batch', 'batch-status'].includes(command)
        || extra.length || (!name && !['status', 'usage', 'pack', 'pack-plans', 'lane-tick', 'readiness', 'space-readiness'].includes(command))
        || (name && ['usage', 'pack', 'pack-plans', 'lane-tick', 'readiness', 'space-readiness'].includes(command))
        || (values['dry-run'] && !['batch', 'dispatch', 'lane-tick', 'readiness', 'space-readiness'].includes(command))
        || (values['require-clean'] && command !== 'run')
        || (values.overlay !== undefined && command !== 'run')
        || ((values['allow-path']?.length ?? 0) > 0 && command !== 'run')) {
        throw new Error(usage);
    }
    const overlayPath = command === 'run' && values.overlay !== undefined
        ? await resolveOverlayPath(values.overlay)
        : undefined;
    if (command === 'usage')
        return checkUsage();
    if (command === 'readiness' || command === 'space-readiness') {
        const gptSpaceRoot = values['gpt-space-root']?.trim() || defaultGptSpaceRoot();
        const handoffDir = values['handoff-dir']?.trim() || 'worker_handoff';
        const allSpaces = Boolean(values['all-spaces'] || values.all);
        const spaceArg = values.space?.trim();
        const rootArg = values.root?.trim();
        const selectedModes = [allSpaces, Boolean(spaceArg), Boolean(rootArg)].filter(Boolean).length;
        if (selectedModes > 1) {
            throw new Error('Specify only one of --root DIR, --space ALIAS, or --all-spaces');
        }
        if (selectedModes === 0) {
            throw new Error('Specify --root DIR [--source A,B], --space ALIAS, or --all-spaces');
        }
        if (allSpaces) {
            const reports = await inspectAllSpaces(gptSpaceRoot, handoffDir);
            return console.log(values.json ? JSON.stringify(reports, null, 2) : renderSpaceReadinessMatrix(reports));
        }
        const sources = values.source?.trim()
            ? values.source.split(',').map(item => item.trim()).filter(Boolean)
            : [];
        const report = spaceArg
            ? await inspectSpaceReadiness(await findSpaceCatalogEntry(spaceArg, gptSpaceRoot), gptSpaceRoot, handoffDir)
            : await inspectWorkspaceReadiness({ root: rootArg, sources, handoffDirName: handoffDir });
        const briefText = renderReadinessBrief(report, { gptSpaceRoot });
        if (!values.run) {
            if (values.output) {
                const outPath = values.output;
                await mkdir(join(outPath, '..'), { recursive: true, mode: 0o700 });
                await writeFile(outPath, briefText, { mode: 0o600 });
                return console.log(JSON.stringify({ ...report, briefPath: outPath }, null, 2));
            }
            return console.log(JSON.stringify(values['dry-run'] ? { ...report, brief: briefText } : report, null, 2));
        }
        if (report.space && !report.space.exists) {
            throw new Error(`Space mirror missing at ${report.space.indexPath}. Run: pnpm --dir ~/workflow/chatgpt-hub space:mirror pull ${report.space.alias}`);
        }
        if (!report.repo.path || !report.repo.exists || !report.repo.isGitRepo) {
            throw new Error(`Target Git repository required before --run (repo=${report.repo.path ?? '(none)'}, isGitRepo=${String(report.repo.isGitRepo)})`);
        }
        const gitRoot = await repositoryRoot(report.repo.path);
        const route = resolveProviderSpec(values.provider, values.model);
        const slug = report.id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28) || 'target';
        const taskName = `readiness-${slug}-${Date.now().toString(36)}`;
        const task = await openTask(gitRoot, taskName);
        const briefPath = await initialize(task, gitRoot, 'intake', { provider: route.id, model: route.model });
        await writeFile(briefPath, briefText, { mode: 0o600 });
        const retryPolicy = parseRetryPolicy(values['max-retries'], values['retry-delay']);
        const outcome = await cancellable(signal => launchWithRetry(task, { checkout: gitRoot, cwd: report.repo.path, timeout: values.timeout }, false, retryPolicy, { signal, inspectChanges: true }));
        let handoffPacket;
        if (values.output && outcome.receipt?.completed) {
            const collected = await collectTaskEntries({
                openTask,
                listAttempts: attempts,
                project: gitRoot,
                taskNames: [taskName],
            });
            const { packet, markdown } = await buildHandoffPacket({
                ...collected,
                target: values.target ?? 'neon',
                title: values.title ?? `Orchestration Readiness Handoff (${report.id})`,
            });
            handoffPacket = await writeHandoffPacket(values.output, packet, markdown);
        }
        console.log(JSON.stringify({
            status: outcome.receipt?.completed ? 'completed' : 'requires review',
            id: report.id,
            channel: report.channel,
            taskName,
            repo: report.repo.path,
            attempts: outcome.attempts,
            retries: outcome.retries,
            runDir: outcome.runDir,
            sessionId: outcome.receipt?.sessionId ?? null,
            ...(handoffPacket ? { handoffPacket } : {}),
        }, null, 2));
        if (outcome.exitCode !== 0 || !outcome.receipt?.completed)
            process.exitCode = 1;
        return;
    }
    if (command === 'pack-plans') {
        const queueRoot = values.root ?? values.project ?? process.cwd();
        const collected = await collectProposedPlanEntries({
            root: queueRoot,
            handoffDir: values['handoff-dir'],
            planId: values.plan,
        });
        const { packet, markdown } = await buildHandoffPacket({
            ...collected,
            target: values.target ?? 'astra',
            title: values.title ?? `AGY Plan Approval Packet (${basename(queueRoot)})`,
        });
        if (values.output) {
            const written = await writeHandoffPacket(values.output, packet, markdown);
            return console.log(JSON.stringify({ ...written, summary: packet.summary, target: packet.target }, null, 2));
        }
        return console.log(values.json ? JSON.stringify(packet, null, 2) : markdown);
    }
    if (command === 'lane-tick') {
        const queueRoot = values.root ?? values.checkout ?? values.project ?? process.cwd();
        const gitRoot = await repositoryRoot(queueRoot);
        const inspection = await inspectLaneTick({
            root: queueRoot,
            gitRoot,
            handoffDir: values['handoff-dir'],
            lane: values.lane,
        });
        if (inspection.status === 'paused') {
            return console.log(JSON.stringify({
                status: 'paused',
                root: inspection.root,
                pauseFile: inspection.pauseFile,
                pauseReason: inspection.pauseReason,
            }, null, 2));
        }
        const route = resolveProviderSpec(values.provider, values.model);
        if (values['dry-run']) {
            return console.log(JSON.stringify({
                status: 'dry-run',
                root: inspection.root,
                gitRoot: inspection.gitRoot,
                laneFile: inspection.laneFile,
                laneName: inspection.laneName,
                shimPath: inspection.shimPath,
                provider: route.id,
                model: `${route.id}/${route.model}`,
                brief: inspection.brief,
            }, null, 2));
        }
        const slug = inspection.laneName.replace(/\.md$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28) || 'lane';
        const taskName = `lane-${slug}-${Date.now().toString(36)}`;
        const task = await openTask(gitRoot, taskName);
        const briefPath = await initialize(task, gitRoot, 'implement', { provider: route.id, model: route.model });
        await writeFile(briefPath, inspection.brief, { mode: 0o600 });
        const retryPolicy = parseRetryPolicy(values['max-retries'], values['retry-delay']);
        const outcome = await cancellable(signal => launchWithRetry(task, { checkout: gitRoot, cwd: inspection.root, allowDirty: true, timeout: values.timeout }, false, retryPolicy, { signal }));
        console.log(JSON.stringify({
            status: outcome.receipt?.completed ? 'completed' : 'requires review',
            taskName,
            root: inspection.root,
            laneFile: inspection.laneFile,
            attempts: outcome.attempts,
            retries: outcome.retries,
            runDir: outcome.runDir,
            sessionId: outcome.receipt?.sessionId ?? null,
        }, null, 2));
        if (outcome.exitCode !== 0 || !outcome.receipt?.completed)
            process.exitCode = 1;
        return;
    }
    if (command === 'pack') {
        const batchArg = values.batch?.trim();
        const tasksArg = values.tasks?.trim();
        if (Boolean(batchArg) === Boolean(tasksArg)) {
            throw new Error('Specify either --batch ID or --tasks NAME1,NAME2');
        }
        const collected = batchArg
            ? await collectBatchEntries(stateRoot(), batchArg)
            : await collectTaskEntries({
                openTask,
                listAttempts: attempts,
                project: await repositoryRoot(values.project ?? process.cwd()),
                taskNames: tasksArg.split(',').map(item => item.trim()).filter(Boolean),
            });
        const { packet, markdown } = await buildHandoffPacket({
            ...collected,
            target: values.target ?? 'neon',
            title: values.title,
        });
        if (values.output) {
            const written = await writeHandoffPacket(values.output, packet, markdown);
            return console.log(JSON.stringify({ ...written, summary: packet.summary, target: packet.target }, null, 2));
        }
        return console.log(values.json ? JSON.stringify(packet, null, 2) : markdown);
    }
    if (command === 'dispatch') {
        if (!['batch', 'acp'].includes(values.mode))
            throw new Error('Choose --mode batch or --mode acp');
        const specPath = await realpath(name);
        const spec = parseDispatchSpecText(await readFile(specPath, 'utf8'));
        const specDir = join(specPath, '..');
        if (values.mode === 'acp') {
            const result = await propagateToAcpHub({
                spec,
                specDir,
                hubUrl: values['hub-url'],
                tokenFile: values['token-file'],
                dryRun: Boolean(values['dry-run']),
            });
            return console.log(JSON.stringify(result, null, 2));
        }
        const outDir = values['out-dir']?.trim() || join(stateRoot(), 'dispatches', spec.id);
        const staged = await materializeBatchDispatch({
            spec,
            specDir,
            outDir,
            dryRun: Boolean(values['dry-run']),
        });
        if (!values.execute || values['dry-run']) {
            return console.log(JSON.stringify(staged, null, 2));
        }
        const batch = await readBatch(staged.manifestPath, repositoryRoot);
        const report = await cancellable(signal => runBatch(stateRoot(), batch, (specItem, phase) => executeBatchStage(batch, specItem, signal, phase), signal));
        console.log(JSON.stringify({ staged: { manifestPath: staged.manifestPath, specId: staged.specId }, report }, null, 2));
        if (report.state !== 'passed')
            process.exitCode = 1;
        return;
    }
    if (command === 'batch-status')
        return console.log(JSON.stringify(await batchStatus(stateRoot(), name), null, 2));
    if (command === 'batch') {
        const batch = await readBatch(name, repositoryRoot);
        if (values['dry-run']) {
            return console.log(JSON.stringify({ ...batch, capacity: batchCapacity, limit: batchConcurrency }, null, 2));
        }
        const report = await cancellable(signal => runBatch(stateRoot(), batch, (spec, phase) => executeBatchStage(batch, spec, signal, phase), signal));
        console.log(JSON.stringify(report, null, 2));
        if (report.state !== 'passed')
            process.exitCode = 1;
        return;
    }
    const project = await repositoryRoot(values.project ?? process.cwd());
    if (command === 'status' && !name)
        return list(project);
    const task = await openTask(project, name);
    if (command === 'new') {
        return console.log(await initialize(task, project, values.kind, { provider: values.provider, model: values.model }));
    }
    if (command === 'status' || command === 'result')
        return status(task, command === 'result');
    if (command === 'cancel') {
        const active = await readJson(join(task, 'active.json'));
        if (!active || !isActive(active))
            throw new Error('No current runner matches this task');
        process.kill(active.pid, 'SIGTERM');
        return console.log('Cancellation requested. Wait for the runner to exit before resuming.');
    }
    const retryPolicy = parseRetryPolicy(values['max-retries'], values['retry-delay']);
    const launchValues = command === 'run'
        ? {
            ...values,
            ...(overlayPath ? { overlay: overlayPath } : {}),
            checkout: values.checkout ?? project,
            requireClean: Boolean(values['require-clean']),
            allowPaths: values['allow-path'] ?? [],
        }
        : values;
    const outcome = await cancellable(signal => launchWithRetry(task, launchValues, command === 'followup', retryPolicy, { signal }));
    if (outcome.exitCode !== 0 || !outcome.receipt?.completed)
        process.exitCode = 1;
}
main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
});
