import { lstat, mkdir, open, readFile, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { isErrnoException, isWindows, pathsEqual, resolveProviderSpec } from './platform.mjs';
import { MAX_ALLOWED_RETRIES, MAX_RETRY_DELAY_SECONDS } from './retry.mjs';
export const batchCapacity = 128;
export const batchConcurrency = 8;
const identifier = /^[a-z0-9][a-z0-9-]{0,31}$/;
const fields = new Set(['id', 'project', 'checkout', 'brief', 'kind', 'provider', 'model', 'dependsOn', 'timeout', 'overlay', 'maxRetries', 'retryDelay', 'gate', 'allowPaths', 'recovery']);
const recoveryBriefs = ['diagnose', 'repair', 'reevaluate'];
const recoveryLimit = 3;
const batchTaskKinds = ['review', 'diagnose', 'intake', 'implement'];
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isBatchTaskKind(value) {
    return typeof value === 'string' && batchTaskKinds.some(kind => kind === value);
}
export function batchId(value) {
    if (typeof value !== 'string' || !identifier.test(value)) {
        throw new Error('Use a lowercase batch or task ID of 1–32 characters');
    }
    return value;
}
export function validateBatch(manifest) {
    if (!isRecord(manifest) || !Array.isArray(manifest.tasks) || manifest.tasks.length < 1 || manifest.tasks.length > batchCapacity) {
        throw new Error('A batch must contain 1–128 tasks');
    }
    const id = batchId(manifest.id);
    if (Object.keys(manifest).some(key => !['id', 'tasks'].includes(key)))
        throw new Error('Unknown batch setting');
    const tasks = new Map();
    for (const input of manifest.tasks) {
        if (!isRecord(input))
            throw new Error('Each batch task must be an object');
        const name = batchId(input.id);
        if (tasks.has(name))
            throw new Error('Duplicate task: ' + name);
        if (id.length + name.length > 63)
            throw new Error('Batch and task IDs are too long together: ' + name);
        if (Object.keys(input).some(key => !fields.has(key)))
            throw new Error('Unknown setting for ' + name);
        const project = input.project;
        const checkout = input.checkout;
        const brief = input.brief;
        if (typeof project !== 'string' || !project.trim())
            throw new Error(name + ' requires project');
        if (typeof checkout !== 'string' || !checkout.trim())
            throw new Error(name + ' requires checkout');
        if (typeof brief !== 'string' || !brief.trim())
            throw new Error(name + ' requires brief');
        const kindRaw = input.kind ?? 'review';
        if (!isBatchTaskKind(kindRaw))
            throw new Error('Unsupported batch task kind for ' + name);
        const kind = kindRaw;
        const providerRaw = input.provider;
        const modelRaw = input.model;
        if (providerRaw !== undefined && typeof providerRaw !== 'string')
            throw new Error('Invalid provider for ' + name);
        if (modelRaw !== undefined && typeof modelRaw !== 'string')
            throw new Error('Invalid model for ' + name);
        const resolvedRoute = providerRaw !== undefined || modelRaw !== undefined
            ? resolveProviderSpec(providerRaw, modelRaw)
            : undefined;
        const dependsOnRaw = input.dependsOn ?? [];
        if (!Array.isArray(dependsOnRaw) || !dependsOnRaw.every((dependency) => typeof dependency === 'string')) {
            throw new Error('Invalid dependencies for ' + name);
        }
        const timeout = input.timeout;
        if (timeout !== undefined
            && (typeof timeout !== 'number' || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 86400)) {
            throw new Error('Invalid timeout for ' + name);
        }
        const overlayRaw = input.overlay;
        let overlay;
        if (overlayRaw !== undefined) {
            if (typeof overlayRaw !== 'string' || !overlayRaw.trim()) {
                throw new Error('Invalid overlay for ' + name);
            }
            overlay = overlayRaw.trim();
        }
        const maxRetries = input.maxRetries;
        if (maxRetries !== undefined
            && (typeof maxRetries !== 'number' || !Number.isSafeInteger(maxRetries) || maxRetries < 0 || maxRetries > MAX_ALLOWED_RETRIES)) {
            throw new Error('Invalid maxRetries for ' + name);
        }
        const retryDelay = input.retryDelay;
        if (retryDelay !== undefined
            && (typeof retryDelay !== 'number' || !Number.isSafeInteger(retryDelay) || retryDelay < 0 || retryDelay > MAX_RETRY_DELAY_SECONDS)) {
            throw new Error('Invalid retryDelay for ' + name);
        }
        const gateRaw = input.gate;
        let gate;
        if (gateRaw !== undefined) {
            if (!Array.isArray(gateRaw) || !gateRaw.length || !gateRaw.every((arg) => typeof arg === 'string') || !gateRaw[0].trim()) {
                throw new Error('Use an argv array for the gate in ' + name);
            }
            gate = gateRaw;
        }
        const allowPathsRaw = input.allowPaths;
        let allowPaths;
        if (allowPathsRaw !== undefined) {
            if (!Array.isArray(allowPathsRaw) || !allowPathsRaw.every((item) => typeof item === 'string' && Boolean(item.trim()))) {
                throw new Error('Invalid allowPaths for ' + name);
            }
            allowPaths = allowPathsRaw.map(item => item.trim());
        }
        let policy;
        if (input.recovery !== undefined) {
            const recovery = input.recovery;
            if (kind !== 'implement' || !gate || !isRecord(recovery)) {
                throw new Error('Recovery requires an implementation task and a gate in ' + name);
            }
            const maxRetries = recovery.maxRetries ?? 1;
            if (typeof maxRetries !== 'number' || !Number.isSafeInteger(maxRetries) || maxRetries < 1 || maxRetries > recoveryLimit) {
                throw new Error('Recovery maxRetries must be an integer from 1 to ' + recoveryLimit + ' in ' + name);
            }
            const diagnose = recovery.diagnose;
            const repair = recovery.repair;
            const reevaluate = recovery.reevaluate;
            if (Object.keys(recovery).some(key => key !== 'maxRetries' && !recoveryBriefs.some(item => item === key))
                || typeof diagnose !== 'string' || !diagnose.trim()
                || typeof repair !== 'string' || !repair.trim()
                || typeof reevaluate !== 'string' || !reevaluate.trim()) {
                throw new Error('Recovery requires diagnose, repair, and reevaluate brief paths in ' + name);
            }
            policy = { maxRetries, diagnose, repair, reevaluate };
        }
        tasks.set(name, {
            id: name,
            project,
            checkout,
            brief,
            kind,
            dependsOn: [...new Set(dependsOnRaw)],
            ...(timeout !== undefined ? { timeout } : {}),
            ...(overlay !== undefined ? { overlay } : {}),
            ...(maxRetries !== undefined ? { maxRetries } : {}),
            ...(retryDelay !== undefined ? { retryDelay } : {}),
            ...(gate ? { gate } : {}),
            ...(allowPaths?.length ? { allowPaths } : {}),
            ...(providerRaw !== undefined && resolvedRoute ? { provider: resolvedRoute.id } : {}),
            ...(modelRaw !== undefined && resolvedRoute ? { model: resolvedRoute.model } : {}),
            ...(policy ? { recovery: policy } : {}),
        });
    }
    const ordered = [];
    const visited = new Set();
    const visiting = new Set();
    function visit(name) {
        if (visiting.has(name))
            throw new Error('Dependency cycle at ' + name);
        if (visited.has(name))
            return;
        const task = tasks.get(name);
        if (!task)
            throw new Error('Unknown dependency: ' + name);
        visiting.add(name);
        for (const dependency of task.dependsOn)
            visit(dependency);
        visiting.delete(name);
        visited.add(name);
        ordered.push(task);
    }
    for (const name of tasks.keys())
        visit(name);
    return { id, tasks: ordered };
}
export async function resolveOverlayPath(input, baseDir) {
    const trimmed = input.trim();
    if (!trimmed)
        throw new Error('Overlay path must not be empty');
    const target = baseDir ? resolve(baseDir, trimmed) : trimmed;
    let resolved;
    try {
        resolved = await realpath(target);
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
export async function readBatch(path, repositoryRoot) {
    const manifest = await realpath(path);
    const batch = validateBatch(JSON.parse(await readFile(manifest, 'utf8')));
    for (const task of batch.tasks) {
        const folder = dirname(manifest);
        task.project = await repositoryRoot(resolve(folder, task.project));
        task.checkout = await realpath(resolve(folder, task.checkout));
        if (!pathsEqual(task.checkout, await repositoryRoot(task.checkout))) {
            throw new Error('Each batch task needs a Git checkout root: ' + task.id);
        }
        const resolveBrief = async (briefPath) => {
            const brief = await realpath(resolve(folder, briefPath));
            if (!(await readFile(brief, 'utf8')).trim())
                throw new Error('Empty brief for ' + task.id);
            return brief;
        };
        task.brief = await resolveBrief(task.brief);
        if (task.overlay !== undefined) {
            task.overlay = await resolveOverlayPath(task.overlay, folder);
        }
        if (task.recovery) {
            for (const stage of recoveryBriefs)
                task.recovery[stage] = await resolveBrief(task.recovery[stage]);
        }
    }
    return batch;
}
export async function batchStatus(root, id) {
    const parsed = JSON.parse(await readFile(join(root, 'batches', batchId(id), 'report.json'), 'utf8'));
    return parsed;
}
async function executeTask(task, execute, signal, recordStage) {
    const run = async (stage, retry, context = {}) => {
        if (signal?.aborted)
            return { state: 'cancelled', reason: 'batch_cancelled' };
        const started = { stage, retry, state: 'running', startedAt: new Date().toISOString() };
        const update = await recordStage(started);
        let outcome;
        try {
            outcome = await execute(task, { stage, retry, ...context });
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            outcome = { state: signal?.aborted ? 'cancelled' : 'failed', reason: message };
        }
        await update({ ...outcome, finishedAt: new Date().toISOString() });
        return outcome;
    };
    if (!task.recovery)
        return execute(task, { stage: 'initial', retry: 0 });
    let outcome = await run('initial', 0);
    for (let retry = 1; outcome.reason === 'gate_failed' && Number.isInteger(outcome.gateExitCode); retry++) {
        if (signal?.aborted)
            return { state: 'cancelled', reason: 'batch_cancelled' };
        if (retry > task.recovery.maxRetries)
            return { ...outcome, recoveryExhausted: true };
        const gateExitCode = outcome.gateExitCode;
        const diagnosis = await run('diagnose', retry, { gateExitCode });
        if (diagnosis.state !== 'passed')
            return diagnosis;
        const repair = await run('repair', retry, { diagnosis, gateExitCode });
        if (repair.state !== 'passed')
            return repair;
        outcome = await run('reevaluate', retry, { gateExitCode });
    }
    return outcome;
}
// Only ready tasks consume a slot. A failed branch does not prevent independent work.
export async function scheduleBatch(batch, execute, { signal, save = async () => { }, } = {}) {
    const report = {
        id: batch.id,
        capacity: batchCapacity,
        limit: batchConcurrency,
        peakActive: 0,
        state: 'running',
        startedAt: new Date().toISOString(),
        tasks: batch.tasks.map((task) => ({
            id: task.id,
            kind: task.kind,
            dependsOn: task.dependsOn,
            state: 'queued',
            ...(task.recovery ? { maxRetries: task.recovery.maxRetries, stages: [] } : {}),
        })),
    };
    const records = new Map(report.tasks.map(task => [task.id, task]));
    const pending = new Map(batch.tasks.map(task => [task.id, task]));
    const active = new Map();
    const activeCheckouts = new Set();
    const taskById = new Map(batch.tasks.map(task => [task.id, task]));
    const checkoutKeyFor = (checkout) => (isWindows ? checkout.toLowerCase() : checkout);
    let saving = Promise.resolve();
    const persist = () => {
        saving = saving.then(() => save(report));
        return saving;
    };
    await persist();
    try {
        while (pending.size || active.size) {
            const ready = [];
            const readyCheckouts = new Set();
            for (const task of pending.values()) {
                const record = records.get(task.id);
                if (!record)
                    continue;
                const dependencies = task.dependsOn
                    .map(depId => records.get(depId))
                    .filter((dep) => dep !== undefined);
                const rejected = dependencies.find(dep => ['failed', 'skipped', 'cancelled'].includes(dep.state));
                if (signal?.aborted || rejected) {
                    record.state = signal?.aborted ? 'cancelled' : 'skipped';
                    record.reason = signal?.aborted ? 'batch_cancelled' : 'dependency_' + (rejected?.state ?? 'failed');
                    if (rejected)
                        record.dependency = rejected.id;
                    pending.delete(task.id);
                    continue;
                }
                const checkoutKey = checkoutKeyFor(task.checkout);
                if (active.size + ready.length >= batchConcurrency
                    || dependencies.some(dep => dep.state !== 'passed')
                    || activeCheckouts.has(checkoutKey)
                    || readyCheckouts.has(checkoutKey))
                    continue;
                record.state = 'running';
                record.startedAt = new Date().toISOString();
                pending.delete(task.id);
                readyCheckouts.add(checkoutKey);
                ready.push(task);
            }
            report.peakActive = Math.max(report.peakActive, active.size + ready.length);
            await persist();
            for (const task of ready) {
                activeCheckouts.add(checkoutKeyFor(task.checkout));
                const recordStage = async (stage) => {
                    const targetRecord = records.get(task.id);
                    if (targetRecord) {
                        targetRecord.stages ??= [];
                        targetRecord.stages.push(stage);
                    }
                    await persist();
                    return async (outcome) => {
                        Object.assign(stage, outcome);
                        await persist();
                    };
                };
                active.set(task.id, Promise.resolve().then(() => executeTask(task, execute, signal, recordStage)).then(outcome => ({ id: task.id, ...outcome }), (error) => ({
                    id: task.id,
                    state: signal?.aborted ? 'cancelled' : 'failed',
                    reason: error instanceof Error ? error.message : String(error),
                })));
            }
            if (!active.size) {
                if (pending.size)
                    throw new Error('No batch task can be released');
                break;
            }
            const { id, ...outcome } = await Promise.race(active.values());
            const finishedTask = taskById.get(id);
            if (finishedTask)
                activeCheckouts.delete(checkoutKeyFor(finishedTask.checkout));
            const completedRecord = records.get(id);
            if (completedRecord)
                Object.assign(completedRecord, outcome, { finishedAt: new Date().toISOString() });
            active.delete(id);
        }
    }
    finally {
        await Promise.allSettled(active.values());
    }
    report.finishedAt = new Date().toISOString();
    report.state = signal?.aborted ? 'cancelled' : report.tasks.every(item => item.state === 'passed') ? 'passed' : 'failed';
    await persist();
    return report;
}
export async function runBatch(root, batch, execute, signal) {
    const directory = join(root, 'batches');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const permissions = await lstat(directory);
    const getuid = process.getuid;
    if (!permissions.isDirectory()
        || (typeof getuid === 'function' && (permissions.uid !== getuid() || Boolean(permissions.mode & 0o077)))) {
        throw new Error('The batch state directory must be private and owned by the launching user');
    }
    const lockPath = join(directory, 'active.lock');
    const lock = await open(lockPath, 'wx', 0o600).catch((error) => {
        if (isErrnoException(error) && error.code === 'EEXIST') {
            throw new Error('Another batch owns the queue or left an active.lock. Inspect it before retrying.');
        }
        throw error;
    });
    try {
        await lock.writeFile(String(process.pid) + '\n');
        const run = join(directory, batch.id);
        await mkdir(run, { mode: 0o700 });
        const next = join(run, 'report.tmp');
        return await scheduleBatch(batch, execute, {
            signal,
            async save(report) {
                // The latest complete snapshot survives a partial write or a cancelled CLI.
                await writeFile(next, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
                try {
                    await rename(next, join(run, 'report.json'));
                }
                finally {
                    await rm(next, { force: true });
                }
            },
        });
    }
    finally {
        await lock.close();
        await unlink(lockPath);
    }
}
