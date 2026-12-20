import { open } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PROVIDER_ID, PROVIDERS } from './platform.mjs';
const safeLabel = (value) => typeof value === 'string' && /^[a-z0-9_.:/#-]{1,128}$/i.test(value);
const nativeComplete = new Set(['completed', 'failed']);
const maxLine = 1024 * 1024;
export function headlessEvents(send) {
    const tools = new Map();
    let started = false;
    function turnStart() {
        if (!started) {
            started = true;
            send({ type: 'turn', phase: 'running' });
        }
    }
    return event => {
        if (event?.type === 'session' && safeLabel(event.sessionId)) {
            send({ type: 'session', sessionId: event.sessionId });
        }
        else if (event?.type === 'status' && event.phase === 'turn_start') {
            turnStart();
        }
        else if (event?.type === 'tool_call' && safeLabel(event.callId) && !tools.has(event.callId)) {
            turnStart();
            const name = safeLabel(event.tool) ? event.tool : 'tool';
            tools.set(event.callId, name);
            send({ type: 'tool', toolCallId: event.callId, name, status: 'in_progress', started: true });
        }
        else if (event?.type === 'tool_result' && typeof event.callId === 'string' && tools.has(event.callId)
            && typeof event.status === 'string' && nativeComplete.has(event.status)) {
            const toolName = tools.get(event.callId) ?? 'tool';
            send({ type: 'tool', toolCallId: event.callId, name: toolName, status: event.status });
            tools.delete(event.callId);
        }
    };
}
// Tail only the private native JSONL file. Transport failure never interferes with the worker.
const reportSocket = () => {
    if (process.env.ACPHUB_REPORT_SOCKET)
        return process.env.ACPHUB_REPORT_SOCKET;
    if (process.platform === 'win32')
        return '\\\\.\\pipe\\acp-hub-report';
    return join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'acp-hub', 'report.sock');
};
export function reportHeadless(directory, metadata, path = reportSocket()) {
    const socket = createConnection(path);
    let offset = 0;
    let buffered = '';
    let skipLine = false;
    let connected = false;
    let pending;
    const decoder = new TextDecoder();
    socket.on('error', () => socket.destroy());
    socket.once('connect', () => { connected = true; });
    function send(frame) {
        if (socket.destroyed)
            return;
        if (socket.writableLength > 64 * 1024) {
            socket.destroy();
            return;
        }
        socket.write(JSON.stringify(frame) + '\n');
    }
    send({ type: 'begin', agent: 'deepseek', model: metadata.model || `${DEFAULT_PROVIDER_ID}/${PROVIDERS[DEFAULT_PROVIDER_ID].defaultModel}`, ...metadata });
    const ingest = headlessEvents(send);
    async function drain() {
        const file = await open(join(directory, 'events.jsonl'), 'r').catch(() => null);
        if (!file)
            return;
        try {
            const chunk = Buffer.allocUnsafe(64 * 1024);
            while (!socket.destroyed) {
                const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
                if (!bytesRead)
                    break;
                offset += bytesRead;
                buffered += decoder.decode(chunk.subarray(0, bytesRead), { stream: true });
                let end;
                while ((end = buffered.indexOf('\n')) !== -1) {
                    const line = buffered.slice(0, end);
                    buffered = buffered.slice(end + 1);
                    if (!skipLine && line.length <= maxLine) {
                        try {
                            const parsed = JSON.parse(line);
                            ingest(parsed);
                        }
                        catch (error) {
                            // Ignore malformed native frames in partial tail reads.
                            void error;
                        }
                    }
                    skipLine = false;
                }
                if (buffered.length > maxLine) {
                    skipLine = true;
                    buffered = '';
                }
            }
        }
        finally {
            await file.close();
        }
    }
    function poll() {
        pending ??= drain().catch(() => { socket.destroy(); }).finally(() => { pending = undefined; });
        return pending;
    }
    const timer = setInterval(poll, 100);
    timer.unref();
    socket.once('close', () => clearInterval(timer));
    return {
        async turn(phase, reason) {
            clearInterval(timer);
            await pending;
            if (!socket.destroyed)
                await poll();
            send({ type: 'turn', phase, reason });
        },
        verification(status, reason) {
            send({ type: 'verification', status, reason });
        },
        async close() {
            clearInterval(timer);
            send({ type: 'end' });
            if (!socket.destroyed) {
                await new Promise(resolveClose => {
                    const closeTimer = setTimeout(() => socket.destroy(), 500);
                    socket.once('close', () => { clearTimeout(closeTimer); resolveClose(); });
                    socket.end();
                });
            }
            return connected;
        },
    };
}
