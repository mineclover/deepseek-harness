import { DISPATCH_SCHEMA, HANDOFF_SCHEMA, type AcpDispatchResult, type BatchDispatchResult, type DispatchSpecV1, type DispatchTaskSpec, type HandoffEntry, type HandoffPacketV1, type HandoffSource, type LaneTickInspection } from './contracts.mjs';
export { DISPATCH_SCHEMA, HANDOFF_SCHEMA };
export declare function collectBatchEntries(stateRoot: string, id: string): Promise<{
    source: HandoffSource;
    entries: HandoffEntry[];
}>;
export declare function collectTaskEntries({ openTask, listAttempts, project, taskNames, }: {
    openTask: (project: string, name: string) => Promise<string>;
    listAttempts: (taskDir: string) => Promise<string[]>;
    project: string;
    taskNames: readonly string[];
}): Promise<{
    source: HandoffSource;
    entries: HandoffEntry[];
}>;
export declare function renderHandoffMarkdown(packet: HandoffPacketV1): string;
export declare function buildHandoffPacket({ source, entries, target, title, }: {
    source: HandoffSource;
    entries: readonly HandoffEntry[];
    target?: string;
    title?: string;
}): Promise<{
    packet: HandoffPacketV1;
    markdown: string;
}>;
export declare function writeHandoffPacket(outputPath: string, packet: HandoffPacketV1, markdown: string): Promise<{
    markdownPath: string;
    jsonPath: string;
}>;
/**
 * Parse a `dsd-dispatch-spec/v1` object from either a raw JSON file or a Markdown file containing a fenced `json` block.
 */
export declare function parseDispatchSpecText(rawText: string): DispatchSpecV1;
export declare function validateDispatchSpec(spec: unknown): DispatchSpecV1;
export declare function renderTaskBrief(spec: DispatchSpecV1, task: DispatchTaskSpec): string;
export declare function materializeBatchDispatch({ spec, specDir, outDir, dryRun, }: {
    spec: DispatchSpecV1;
    specDir: string;
    outDir: string;
    dryRun?: boolean;
}): Promise<BatchDispatchResult>;
export declare function propagateToAcpHub({ spec, specDir, hubUrl, token, tokenFile, dryRun, readyTimeoutMs, }: {
    spec: DispatchSpecV1;
    specDir: string;
    hubUrl?: string;
    token?: string;
    tokenFile?: string;
    dryRun?: boolean;
    readyTimeoutMs?: number;
}): Promise<AcpDispatchResult>;
/**
 * Inspect a File-as-Queue workspace for a 1-tick lane run (`PAUSE` kill-switch first, 0 tokens if paused).
 */
export declare function inspectLaneTick({ root, gitRoot, handoffDir, lane, }: {
    root: string;
    gitRoot: string;
    handoffDir?: string;
    lane?: string;
}): Promise<LaneTickInspection>;
/**
 * Collect Fail-Closed `worker_handoff/plans/*.proposed.json` files into AGY handoff entries.
 */
export declare function collectProposedPlanEntries({ root, handoffDir, planId, }: {
    root: string;
    handoffDir?: string;
    planId?: string;
}): Promise<{
    source: HandoffSource;
    entries: HandoffEntry[];
}>;
