/**
 * Canonical TypeScript interfaces and schema constants for the DeepSeek Delegate
 * skill, parallel batch scheduler, ACP Hub wire relay, and AGY human-in-the-loop
 * handoff pipeline.
 *
 * @module deepseek-delegate/contracts
 */
/** Schema identifier for AGY handoff packets emitted by `dsd.mjs pack`. */
export declare const HANDOFF_SCHEMA: 'dsd-handoff-packet/v1';
/** Schema identifier for approved dispatch specs consumed by `dsd.mjs dispatch`. */
export declare const DISPATCH_SCHEMA: 'dsd-dispatch-spec/v1';
/** Default AMR Link OpenAI-compatible gateway root. */
export declare const DEFAULT_AMR_LINK_BASE_URL: 'https://amr-link.open-design.ai/v1';
/** Supported DeepSeek Harness model provider identifiers. */
export type ProviderId = 'amr-link' | 'opencode-go';
/** Default DeepSeek Harness model provider identifier when none is explicitly requested. */
export declare const DEFAULT_PROVIDER_ID: ProviderId;
/** Supported credential environment variable names for provider routes. */
export type ProviderKeyEnv = 'AMR_LINK_API_KEY' | 'OPENDESIGN_API_KEY' | 'OPENCODE_API_KEY';
/** Static metadata describing one supported provider route. */
export interface ProviderSpec {
    readonly id: ProviderId;
    readonly displayName: string;
    readonly apiKeyEnv: ProviderKeyEnv;
    readonly fallbackKeyEnvs: readonly ProviderKeyEnv[];
    readonly defaultModel: string;
    readonly baseURL?: string;
}
/** Resolved provider and concrete model identifier selected for a task or host setup. */
export interface ResolvedProviderRoute extends ProviderSpec {
    readonly model: string;
}
/** Source layer where a credential value was resolved. */
export type CredentialSource = 'credentials.yaml' | 'env' | '.env';
/** Resolved credential secret and metadata (never serialize `key` to disk or logs). */
export interface CredentialResolution {
    readonly key: string;
    readonly source: CredentialSource;
    readonly ref: string;
}
/** Resolved executable and argument list for launching `dsh` cross-platform. */
export interface ResolvedCommand {
    readonly command: string;
    readonly args: string[];
}
/** Supported single-task kinds for `dsd.mjs new`. */
export type TaskKind = 'implement' | 'review' | 'diagnose' | 'intake' | 'commit';
/** Task kinds allowed inside parallel batch manifests. */
export type BatchTaskKind = 'implement' | 'review' | 'diagnose' | 'intake';
/** Read-only task kinds that run under `--read-only`. */
export type ReadOnlyTaskKind = 'review' | 'diagnose' | 'intake';
/** Permission modes accepted by `dsh headless --permission-mode`. */
export type PermissionMode = 'read-only' | 'workspace-write';
/** Persisted task metadata stored in `<task>/task.json`. */
export interface TaskMetadata {
    readonly project: string;
    readonly kind: TaskKind;
    readonly provider?: ProviderId;
    readonly model: string;
}
/** Active runner lock metadata stored in `<task>/active.json`. */
export interface ActiveRunRecord {
    readonly pid: number;
    readonly runDir: string;
}
/** Process exit summary stored in `<attempt>/outcome.json`. */
export interface AttemptOutcome {
    readonly exitCode: number | null;
    readonly signal: NodeJS.Signals | null;
    readonly error?: string;
}
/** Low-level worker execution result captured by `run-headless.mjs`. */
export interface WorkerExecutionResult {
    readonly exitCode: number | null;
    readonly signal: NodeJS.Signals | null;
    readonly stoppedBy?: string;
    readonly launchError?: string;
}
/** Summary extracted from `events.jsonl` after a headless attempt finishes. */
export interface EventSummary {
    readonly sessionId?: string;
    readonly finalSessionId?: string;
    readonly finalReason?: string | null;
    readonly finalErrorCode?: string | null;
    readonly finalCount: number;
    readonly malformedLines: number;
    readonly tools: Record<string, number>;
    readonly answer: string;
}
/** Persisted attempt receipt stored in `<runDir>/receipt.json`. */
export interface HeadlessReceipt {
    readonly profile: 'headless';
    readonly version: string;
    readonly checkout: string;
    readonly workingDir?: string;
    readonly dshHome: string;
    readonly permissionMode: PermissionMode;
    readonly baseCommit: string | null;
    readonly headAfter: string | null;
    readonly resumePath?: string;
    readonly overlay?: string;
    readonly stagedTree?: string;
    readonly commitVerified?: boolean;
    readonly checkoutUnchanged?: boolean;
    readonly exitCode: number | null;
    readonly signal: NodeJS.Signals | null;
    readonly stoppedBy?: string;
    readonly launchError?: string;
    readonly sessionId?: string;
    readonly finalSessionId?: string;
    readonly finalReason?: string | null;
    readonly finalErrorCode?: string | null;
    readonly finalCount: number;
    readonly malformedLines: number;
    readonly tools: Record<string, number>;
    readonly changedFiles?: readonly string[];
    readonly scopeViolations?: readonly string[];
    readonly diffStat?: string;
    readonly completed: boolean;
}
/** Live progress summary extracted from an in-flight `events.jsonl`. */
export interface LiveProgress {
    readonly lastEventAt?: string;
    readonly turn?: number;
    readonly step?: number;
    readonly toolCount: number;
    readonly lastTool?: string;
}
/** Automatic retry configuration for agent execution failures and premature session exits. */
export interface RetryPolicy {
    readonly maxRetries: number;
    readonly retryDelaySeconds: number;
}
/** Decision produced after inspecting a failed or incomplete attempt. */
export interface RetryDecision {
    readonly shouldRetry: boolean;
    readonly mode: 'resume' | 'fresh' | 'stop';
    readonly reason: string;
}
/** Lifecycle states reported by `dsd.mjs status`. */
export type TaskLifecycleState = 'ready' | 'running' | 'completed' | 'requires review' | 'interrupted';
/** JSON output emitted by `dsd.mjs status` and `dsd.mjs result`. */
export interface TaskStatusReport {
    readonly name: string;
    readonly kind: TaskKind;
    readonly provider: string;
    readonly model: string;
    readonly state: TaskLifecycleState;
    attempt?: string;
    checkout?: string;
    baseCommit?: string | null;
    headAfter?: string | null;
    exitCode?: number | null;
    finalReason?: string | null;
    sessionId?: string;
    commitVerified?: boolean;
    tools?: Record<string, number>;
    changedFiles?: readonly string[];
    scopeViolations?: readonly string[];
    diffStat?: string;
    progress?: LiveProgress;
}
/** Optional recovery briefs for failed implementation gates in a batch. */
export interface BatchRecoveryPolicy {
    maxRetries: number;
    diagnose: string;
    repair: string;
    reevaluate: string;
}
/** Validated task entry inside a batch manifest. */
export interface BatchTaskSpec {
    id: string;
    project: string;
    checkout: string;
    brief: string;
    kind: BatchTaskKind;
    provider?: ProviderId;
    model?: string;
    dependsOn: string[];
    timeout?: number;
    overlay?: string;
    maxRetries?: number;
    retryDelay?: number;
    gate?: string[];
    allowPaths?: string[];
    recovery?: BatchRecoveryPolicy;
}
/** Validated batch manifest accepted by `scheduleBatch` and `runBatch`. */
export interface BatchManifest {
    id: string;
    tasks: BatchTaskSpec[];
}
/** Recovery stage kinds executed for a gated implementation task. */
export type BatchStageKind = 'initial' | 'diagnose' | 'repair' | 'reevaluate';
/** Terminal or active states of a batch task or stage. */
export type BatchExecutionState = 'queued' | 'running' | 'passed' | 'failed' | 'skipped' | 'cancelled';
/** Context passed by the batch scheduler to the stage executor. */
export interface BatchStagePhase {
    readonly stage: BatchStageKind;
    readonly retry: number;
    readonly diagnosis?: BatchStageOutcome;
    readonly gateExitCode?: number;
}
/** Result returned by executing one batch stage. */
export interface BatchStageOutcome {
    state: 'passed' | 'failed' | 'cancelled';
    reason?: string;
    detail?: string;
    task?: string;
    runDir?: string;
    sessionId?: string | null;
    gateExitCode?: number;
    attempts?: number;
    retries?: number;
    hubConnected?: boolean;
    recoveryExhausted?: boolean;
}
/** Persisted stage record inside a batch task report. */
export interface BatchStageRecord extends Partial<Omit<BatchStageOutcome, 'state'>> {
    stage: BatchStageKind;
    retry: number;
    state: BatchExecutionState;
    startedAt: string;
    finishedAt?: string;
}
/** Persisted task record inside `batches/<id>/report.json`. */
export interface BatchTaskReport extends Partial<Omit<BatchStageOutcome, 'state'>> {
    id: string;
    kind?: BatchTaskKind;
    dependsOn: string[];
    state: BatchExecutionState;
    dependency?: string;
    startedAt?: string;
    finishedAt?: string;
    maxRetries?: number;
    stages?: BatchStageRecord[];
}
/** Persisted batch report stored in `batches/<id>/report.json`. */
export interface BatchReport {
    id: string;
    capacity: number;
    limit: number;
    peakActive: number;
    state: 'running' | 'passed' | 'failed' | 'cancelled';
    startedAt: string;
    finishedAt?: string;
    tasks: BatchTaskReport[];
}
/** Human-in-the-loop AGY handoff targets. */
export type RelayTarget = 'neon' | 'astra' | 'user';
/** Source descriptor recorded in a handoff packet. */
export type HandoffSource = {
    readonly type: 'batch';
    readonly batchId: string;
    readonly batchState: string;
} | {
    readonly type: 'tasks';
    readonly project: string;
    readonly tasks: readonly string[];
} | {
    readonly type: 'plans';
    readonly root: string;
    readonly handoffDir: string;
    readonly planIds: readonly string[];
};
/** Compact summary of one proposed packet inside a File-as-Queue `*.proposed.json` file. */
export interface ProposedPlanPacketSummary {
    readonly contextId: string;
    readonly nodeKind?: string;
    readonly priority?: string;
    readonly workstream?: string;
    readonly dependsOn?: readonly string[];
    readonly titleKo?: string;
    readonly title?: string;
    readonly goalKo?: string;
    readonly goal?: string;
    readonly exclusiveWritePaths?: readonly string[];
    readonly deliverables?: readonly string[];
    readonly verificationCommands?: readonly string[];
    readonly rejectionGates?: readonly string[];
    readonly budget?: {
        readonly tier?: string;
        readonly maxContextTokens?: number;
        readonly maxOutputFiles?: number;
    };
}
/** Parsed File-as-Queue Fail-Closed `planning_gate` proposal (`worker_handoff/plans/*.proposed.json`). */
export interface ProposedPlanFile {
    readonly format?: string;
    readonly planId: string;
    readonly plannerWorkerId?: string;
    readonly emittedAt?: string;
    readonly rationaleKo?: string;
    readonly rationale?: string;
    readonly proposedPackets: readonly ProposedPlanPacketSummary[];
}
/** Inspection result for a single File-as-Queue lane tick (`dsd.mjs lane-tick`). */
export interface LaneTickInspection {
    readonly status: 'paused' | 'ready';
    readonly root: string;
    readonly gitRoot: string;
    readonly handoffDir: string;
    readonly pauseFile: string;
    readonly pauseReason?: string;
    readonly laneFile: string;
    readonly laneName: string;
    readonly shimPath: string | null;
    readonly brief: string;
}
/** One parsed row from `gpt_space/CATALOG.md`. */
export interface SpaceCatalogEntry {
    readonly alias: string;
    readonly name: string;
    readonly spaceId: string;
    readonly pages: number;
    readonly verified: number;
    readonly extRefs: number;
    readonly attachments: number;
    readonly hashAlgorithm: string;
    readonly syncedAt: string;
    readonly lastChecked: string;
    readonly chatGptUrl: string | null;
    readonly localIndexPath: string;
    readonly linkedRepo: string | null;
}
/** Deterministic pre-orchestration readiness stage for a ChatGPT Space project. */
export type SpaceReadinessStage = 'unlinked_or_missing' | 'mirror_drift' | 'needs_intake' | 'queue_paused' | 'queue_pending_plan_approval' | 'queue_ready';
/** Input channel feeding into the source-agnostic 5-Gate Readiness check. */
export type ReadinessInputChannel = 'local' | 'chatgpt-space' | 'external-docs';
/** Zero-token structural readiness scorecard for any workspace or input channel (`dsd.mjs readiness`). */
export interface WorkspaceReadinessReport {
    readonly id: string;
    readonly title: string;
    readonly channel: ReadinessInputChannel;
    readonly stage: SpaceReadinessStage;
    readonly sources: readonly string[];
    readonly space?: {
        readonly alias: string;
        readonly spaceId: string;
        readonly dir: string;
        readonly indexPath: string;
        readonly exists: boolean;
        readonly hasMirrorMeta: boolean;
        readonly hasIdMap: boolean;
        readonly pages: number;
        readonly verified: number;
        readonly syncedAt: string;
    };
    readonly repo: {
        readonly path: string | null;
        readonly exists: boolean;
        readonly isGitRepo: boolean;
        readonly hasPackageJson: boolean;
        readonly hasAgentsMd: boolean;
    };
    readonly issues: {
        readonly path: string | null;
        readonly openItems: number;
        readonly doneItems: number;
    };
    readonly queue: {
        readonly handoffDir: string | null;
        readonly hasBlueprint: boolean;
        readonly hasManifest: boolean;
        readonly hasLanes: boolean;
        readonly hasShim: boolean;
        readonly paused: boolean;
        readonly pendingPlans: readonly string[];
    };
    readonly gates: {
        readonly g1SourceAndTargetPinned: 'pass' | 'fail';
        readonly g2OpenDecisionsCheck: 'pending_intake' | 'blocked_by_plan' | 'clear';
        readonly g3AtomicPacketsCheck: 'pending_intake' | 'ready';
        readonly g4VerifyRulesCheck: 'pending_intake' | 'ready';
        readonly g5BoundaryCheck: 'pending_intake' | 'ready';
    };
    readonly nextCommand: string;
    readonly warnings: readonly string[];
}
/** Zero-token structural readiness scorecard for one ChatGPT Space adapter entry. */
export interface SpaceReadinessReport extends WorkspaceReadinessReport {
    readonly alias: string;
    readonly name: string;
    readonly spaceId: string;
    readonly mirror: {
        readonly dir: string;
        readonly indexPath: string;
        readonly exists: boolean;
        readonly hasMirrorMeta: boolean;
        readonly hasIdMap: boolean;
        readonly pages: number;
        readonly verified: number;
        readonly syncedAt: string;
    };
}
/** Normalized per-task record embedded inside an AGY handoff packet. */
export interface HandoffEntry {
    readonly id: string;
    readonly kind: string;
    readonly provider: string;
    readonly model: string;
    readonly state: string;
    readonly reason?: string;
    readonly checkout: string | null;
    readonly baseCommit: string | null;
    readonly sessionId: string | null;
    readonly exitCode: number | null;
    readonly finalReason: string | null;
    readonly tools: Record<string, number>;
    readonly receiptPath: string | null;
    readonly answerPath: string | null;
    readonly answer: string;
}
/** Machine-readable AGY handoff packet (`dsd-handoff-packet/v1`). */
export interface HandoffPacketV1 {
    readonly schema: typeof HANDOFF_SCHEMA;
    readonly createdAt: string;
    readonly target: RelayTarget;
    readonly title: string;
    readonly source: HandoffSource;
    readonly summary: {
        readonly total: number;
        readonly completed: number;
        readonly incomplete: number;
    };
    readonly entries: readonly HandoffEntry[];
}
/** Supported propagation targets in an approved dispatch spec. */
export type DispatchTarget = 'deepseek' | 'acp';
/** Supported ACP Hub agent identifiers. */
export type AcpAgentName = 'deepseek' | 'opencode' | 'codex';
/** Common fields shared by DeepSeek batch and ACP dispatch tasks. */
export interface DispatchTaskBase {
    readonly id: string;
    readonly target: DispatchTarget;
    readonly goal: string;
    readonly brief: string;
    readonly allowedChanges: readonly string[];
    readonly checks: readonly string[];
    readonly resultToReport?: string;
}
/** Approved task targeting `dsd.mjs batch` (DeepSeek V4.1 Flash Headless). */
export interface DeepSeekDispatchTask extends DispatchTaskBase {
    readonly target: 'deepseek';
    readonly project: string;
    readonly checkout: string;
    readonly kind: BatchTaskKind;
    readonly provider: ProviderId;
    readonly model: string;
    readonly dependsOn: readonly string[];
    readonly timeout?: number;
    readonly maxRetries?: number;
    readonly retryDelay?: number;
    readonly gate?: readonly string[];
    readonly recovery?: BatchRecoveryPolicy;
}
/** Approved task targeting a running ACP Hub (`POST /v1/runs` + `turns`). */
export interface AcpDispatchTask extends DispatchTaskBase {
    readonly target: 'acp';
    readonly agent: AcpAgentName;
    readonly projectId: string;
    readonly checkoutId: string;
}
/** Discriminated union of dispatchable task definitions. */
export type DispatchTaskSpec = DeepSeekDispatchTask | AcpDispatchTask;
/** Human/AGY-approved dispatch specification (`dsd-dispatch-spec/v1`). */
export interface DispatchSpecV1 {
    readonly schema: typeof DISPATCH_SCHEMA;
    readonly id: string;
    readonly decisionSummary: string;
    readonly sourcePacket: string;
    readonly tasks: readonly DispatchTaskSpec[];
}
/** Result returned by `materializeBatchDispatch`. */
export interface BatchDispatchResult {
    readonly mode: 'batch';
    readonly dryRun: boolean;
    readonly specId: string;
    readonly manifestPath: string;
    readonly briefCount: number;
    readonly manifest: {
        readonly id: string;
        readonly tasks: readonly Record<string, unknown>[];
    };
}
/** Planned idempotent ACP Hub request pair (dry-run preview). */
export interface AcpDispatchPlanItem {
    readonly taskId: string;
    readonly agent: AcpAgentName;
    readonly projectId: string;
    readonly checkoutId: string;
    readonly runRequestId: string;
    readonly turnRequestId: string;
}
/** Dispatched ACP Hub run + turn receipt. */
export interface AcpDispatchedRun {
    readonly taskId: string;
    readonly agent: AcpAgentName;
    readonly projectId: string;
    readonly checkoutId: string;
    readonly runId: string;
    readonly turnId: string;
    readonly connection: string;
    readonly model: string | null;
}
/** Result returned by `propagateToAcpHub`. */
export type AcpDispatchResult = {
    readonly mode: 'acp';
    readonly dryRun: true;
    readonly specId: string;
    readonly hubUrl: string;
    readonly planned: readonly AcpDispatchPlanItem[];
} | {
    readonly mode: 'acp';
    readonly dryRun: false;
    readonly specId: string;
    readonly hubUrl: string;
    readonly dispatched: readonly AcpDispatchedRun[];
};
/** Request body for ACP Hub `POST /v1/runs`. */
export interface AcpHubCreateRunRequest {
    readonly projectId: string;
    readonly checkoutId: string;
    readonly agent: AcpAgentName;
    readonly clientRequestId: string;
}
/** Response body for ACP Hub `POST /v1/runs`. */
export interface AcpHubCreateRunResponse {
    readonly runId: string;
    readonly connection: string;
}
/** Snapshot body returned by ACP Hub `GET /v1/runs/{runId}`. */
export interface AcpHubRunSnapshot {
    readonly runId: string;
    readonly connection: string;
    readonly model?: string | null;
}
/** Request body for ACP Hub `POST /v1/runs/{runId}/turns`. */
export interface AcpHubCreateTurnRequest {
    readonly clientRequestId: string;
    readonly text: string;
}
/** Response body for ACP Hub `POST /v1/runs/{runId}/turns`. */
export interface AcpHubCreateTurnResponse {
    readonly turnId: string;
    readonly phase: string;
}
/** Metadata sent when opening a delegate report stream to ACP Hub. */
export interface HeadlessReportMetadata {
    readonly batchId?: string;
    readonly task?: string;
    readonly attempt?: number;
    readonly model?: string;
    readonly project?: string;
    readonly checkout?: string;
}
/** NDJSON frames written to the local ACP Hub delegate report socket. */
export type HeadlessReportFrame = ({
    readonly type: 'begin';
    readonly agent: 'deepseek';
    readonly model: string;
} & HeadlessReportMetadata) | {
    readonly type: 'session';
    readonly sessionId: string;
} | {
    readonly type: 'turn';
    readonly phase: string;
    readonly reason?: string;
} | {
    readonly type: 'tool';
    readonly toolCallId: string;
    readonly name: string;
    readonly status: string;
    readonly started?: boolean;
} | {
    readonly type: 'verification';
    readonly status: string;
    readonly reason: string;
} | {
    readonly type: 'end';
};
/** Handle returned by `reportHeadless`. */
export interface HeadlessReporter {
    turn(phase: string, reason: string): Promise<void>;
    verification(status: string, reason: string): void;
    close(): Promise<boolean>;
}
/** One rolling/weekly/monthly quota window reported by OpenCode Go. */
export interface OpenCodeUsageWindow {
    readonly status: string;
    readonly percent: number;
    readonly resetsAt: string;
}
/** Quota windows returned by `GET https://opencode.ai/zen/go/v1/usage`. */
export interface OpenCodeUsagePayload {
    readonly rolling?: OpenCodeUsageWindow;
    readonly weekly?: OpenCodeUsageWindow;
    readonly monthly?: OpenCodeUsageWindow;
}
/** Structured report emitted by `dsd.mjs usage`. */
export interface ProviderUsageReport {
    readonly 'amr-link': {
        readonly configured: boolean;
        readonly quotaApiAvailable: false;
        readonly dashboard: string;
    };
    readonly 'opencode-go': {
        readonly configured: boolean;
        readonly quotaApiAvailable: true;
        usage?: OpenCodeUsagePayload;
        error?: string;
    };
}
/** Per-file status entry emitted by `setup-dsh.mjs`. */
export interface SetupFileStatus {
    readonly path: string;
    readonly status: 'unchanged' | 'would-create' | 'would-update' | 'created' | 'updated';
}
/** Per-mount status entry emitted by `setup-dsh.mjs --mount-agy`. */
export interface SetupMountStatus {
    readonly path: string;
    readonly target: string;
    readonly status: 'would-relink' | 'would-link' | 'skipped-non-symlink' | 'relinked' | 'linked';
}
/** JSON summary returned by `runSetup` in `setup-dsh.mjs`. */
export interface DshSetupSummary {
    readonly help?: boolean;
    readonly platform: NodeJS.Platform;
    readonly dshHome: string;
    readonly defaultRoute: string;
    readonly amrLinkBaseURL: string;
    readonly dryRun: boolean;
    readonly dshVersion: string | null;
    readonly verified: boolean | null;
    readonly credentialsConfigured: Record<ProviderId, boolean>;
    readonly files: readonly SetupFileStatus[];
    readonly mounts?: readonly SetupMountStatus[];
}
