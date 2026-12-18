import type { AttemptOutcome, HeadlessReceipt, RetryDecision, RetryPolicy, TaskKind } from './contracts.mjs';
export declare const DEFAULT_MAX_RETRIES = 2;
export declare const MAX_ALLOWED_RETRIES = 5;
export declare const DEFAULT_RETRY_DELAY_SECONDS = 3;
export declare const MAX_RETRY_DELAY_SECONDS = 300;
export declare function parseRetryPolicy(maxRetriesArg?: string | number, retryDelayArg?: string | number): RetryPolicy;
/**
 * Determine whether a failed or prematurely terminated agent attempt should be retried,
 * and whether to resume the interrupted session or start a fresh attempt.
 */
export declare function classifyRetryDecision({ kind, outcome, receipt, stderrText, inspectChanges, aborted, }: {
    kind: TaskKind;
    outcome: AttemptOutcome;
    receipt: HeadlessReceipt | undefined;
    stderrText?: string;
    inspectChanges?: boolean;
    aborted?: boolean;
}): RetryDecision;
export declare function buildRetryContinuationBrief({ retryNumber, maxRetries, decisionReason, outcome, receipt, }: {
    retryNumber: number;
    maxRetries: number;
    decisionReason: string;
    outcome: AttemptOutcome;
    receipt: HeadlessReceipt | undefined;
}): string;
export declare function retryBackoffMs(retryDelaySeconds: number, retryNumber: number): number;
