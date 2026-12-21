import type { BatchManifest, BatchReport, BatchStageOutcome, BatchStagePhase, BatchTaskSpec } from './contracts.mjs';
export declare const batchCapacity = 128;
export declare const batchConcurrency = 8;
export declare function batchId(value: unknown): string;
export declare function validateBatch(manifest: unknown): BatchManifest;
export declare function resolveOverlayPath(input: string, baseDir?: string): Promise<string>;
export declare function readBatch(path: string, repositoryRoot: (dir: string) => Promise<string>): Promise<BatchManifest>;
export declare function batchStatus(root: string, id: string): Promise<BatchReport>;
export type BatchStageExecutor = (task: BatchTaskSpec, phase: BatchStagePhase) => Promise<BatchStageOutcome>;
export declare function scheduleBatch(batch: BatchManifest, execute: BatchStageExecutor, { signal, save, }?: {
    signal?: AbortSignal;
    save?: (report: BatchReport) => Promise<void> | void;
}): Promise<BatchReport>;
export declare function runBatch(root: string, batch: BatchManifest, execute: BatchStageExecutor, signal?: AbortSignal): Promise<BatchReport>;
