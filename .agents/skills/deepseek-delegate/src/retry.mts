import type { AttemptOutcome, HeadlessReceipt, RetryDecision, RetryPolicy, TaskKind } from './contracts.mjs'

export const DEFAULT_MAX_RETRIES = 2
export const MAX_ALLOWED_RETRIES = 5
export const DEFAULT_RETRY_DELAY_SECONDS = 3
export const MAX_RETRY_DELAY_SECONDS = 300

const PERMANENT_ERROR_CODES = new Set([
  'AUTH',
  'MISSING_CREDENTIAL',
  'INVALID_CREDENTIAL',
  'QUOTA',
  'UNKNOWN_MODEL',
  'UNSUPPORTED_OPTION',
  'UNSUPPORTED_REASONING_EFFORT',
])

const PERMANENT_STDERR_PATTERN = /\b(?:AUTH|MISSING_CREDENTIAL|INVALID_CREDENTIAL|QUOTA|UNKNOWN_MODEL|UNSUPPORTED_OPTION|UNSUPPORTED_REASONING_EFFORT)\b/

export function parseRetryPolicy(
  maxRetriesArg?: string | number,
  retryDelayArg?: string | number,
): RetryPolicy {
  const maxRetries = maxRetriesArg === undefined ? DEFAULT_MAX_RETRIES : Number(maxRetriesArg)
  if (!Number.isSafeInteger(maxRetries) || maxRetries < 0 || maxRetries > MAX_ALLOWED_RETRIES) {
    throw new Error(`--max-retries must be an integer between 0 and ${MAX_ALLOWED_RETRIES}`)
  }
  const retryDelaySeconds = retryDelayArg === undefined ? DEFAULT_RETRY_DELAY_SECONDS : Number(retryDelayArg)
  if (!Number.isSafeInteger(retryDelaySeconds) || retryDelaySeconds < 0 || retryDelaySeconds > MAX_RETRY_DELAY_SECONDS) {
    throw new Error(`--retry-delay must be an integer between 0 and ${MAX_RETRY_DELAY_SECONDS}`)
  }
  return { maxRetries, retryDelaySeconds }
}

/**
 * Determine whether a failed or prematurely terminated agent attempt should be retried,
 * and whether to resume the interrupted session or start a fresh attempt.
 */
export function classifyRetryDecision({
  kind,
  outcome,
  receipt,
  stderrText = '',
  inspectChanges = false,
  aborted = false,
}: {
  kind: TaskKind
  outcome: AttemptOutcome
  receipt: HeadlessReceipt | undefined
  stderrText?: string
  inspectChanges?: boolean
  aborted?: boolean
}): RetryDecision {
  if (outcome.exitCode === 0 && receipt?.completed) {
    return { shouldRetry: false, mode: 'stop', reason: 'completed' }
  }
  if (aborted || receipt?.stoppedBy === 'SIGINT' || receipt?.stoppedBy === 'SIGTERM') {
    return { shouldRetry: false, mode: 'stop', reason: 'cancelled' }
  }
  if (receipt?.stoppedBy === 'timeout') {
    return { shouldRetry: false, mode: 'stop', reason: 'timeout' }
  }
  if (kind === 'commit') {
    return { shouldRetry: false, mode: 'stop', reason: 'commit_no_retry' }
  }
  if (receipt?.checkoutUnchanged === false) {
    return { shouldRetry: false, mode: 'stop', reason: 'checkout_changed' }
  }
  if (receipt?.finalErrorCode && PERMANENT_ERROR_CODES.has(receipt.finalErrorCode)) {
    return { shouldRetry: false, mode: 'stop', reason: `permanent_${receipt.finalErrorCode.toLowerCase()}` }
  }
  if (stderrText && PERMANENT_STDERR_PATTERN.test(stderrText)) {
    return { shouldRetry: false, mode: 'stop', reason: 'permanent_error' }
  }
  if (receipt?.sessionId && !inspectChanges) {
    const why = receipt.finalCount === 0
      ? 'session_ended_before_final'
      : receipt.finalReason && receipt.finalReason !== 'completed'
        ? `session_ended_${receipt.finalReason}`
        : 'incomplete_session'
    return { shouldRetry: true, mode: 'resume', reason: why }
  }
  return {
    shouldRetry: true,
    mode: 'fresh',
    reason: outcome.error ? `launch_${outcome.error}` : 'worker_failed_before_session',
  }
}

export function buildRetryContinuationBrief({
  retryNumber,
  maxRetries,
  decisionReason,
  outcome,
  receipt,
}: {
  retryNumber: number
  maxRetries: number
  decisionReason: string
  outcome: AttemptOutcome
  receipt: HeadlessReceipt | undefined
}): string {
  const details = [
    `Automatic continuation retry ${retryNumber}/${maxRetries} (${decisionReason}).`,
    `Previous attempt exited with code=${String(outcome.exitCode)}, finalCount=${String(receipt?.finalCount ?? 0)}, finalReason=${String(receipt?.finalReason ?? 'none')}.`,
  ]
  return [
    '# Automatic Continuation Brief',
    '',
    ...details,
    '',
    'Inspect the current workspace and prior session progress, finish any remaining work strictly within the original task brief and acceptance criteria, re-run the required checks, and emit a complete final report.',
    '',
  ].join('\n')
}

export function retryBackoffMs(retryDelaySeconds: number, retryNumber: number): number {
  if (retryDelaySeconds <= 0) return 0
  return Math.min(retryDelaySeconds * 1000 * (2 ** Math.max(0, retryNumber - 1)), MAX_RETRY_DELAY_SECONDS * 1000)
}
