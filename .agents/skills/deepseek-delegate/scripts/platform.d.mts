import { type ChildProcess, type SpawnOptions, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from 'node:child_process';
import { DEFAULT_AMR_LINK_BASE_URL, DEFAULT_PROVIDER_ID, type CredentialResolution, type ProviderId, type ProviderKeyEnv, type ProviderSpec, type ResolvedCommand, type ResolvedProviderRoute } from './contracts.mjs';
export { DEFAULT_AMR_LINK_BASE_URL, DEFAULT_PROVIDER_ID };
export declare const isWindows: boolean;
export declare const PROVIDERS: Readonly<Record<ProviderId, ProviderSpec>>;
export declare const ALL_PROVIDER_KEY_ENVS: readonly ProviderKeyEnv[];
export declare function isErrnoException(error: unknown): error is NodeJS.ErrnoException;
export declare function isProviderId(value: string): value is ProviderId;
export declare function resolveProviderSpec(providerName?: string, modelName?: string): ResolvedProviderRoute;
export declare function defaultStateRoot(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, home?: string): string;
export declare function resolveDshHome(env?: NodeJS.ProcessEnv, home?: string): string;
export declare function isPathWithin(parent: string, candidate: string, platform?: NodeJS.Platform): boolean;
export declare function pathsEqual(left: string, right: string, platform?: NodeJS.Platform): boolean;
export declare function normalizeGitObjectDir(objectDir: string, platform?: NodeJS.Platform): string;
export declare function safeBaseEnv(sourceEnv?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): Record<string, string>;
/**
 * Parse the top-level `refs:` mapping from DSH's `.credentials.yaml` without external dependencies.
 */
export declare function parseCredentialsYamlRefs(text: string): Record<string, string>;
/**
 * Resolve a credential reference using DSH's precedence:
 * `$DSH_HOME/.credentials.yaml` (`refs`) > launch environment > `$DSH_HOME/.env`.
 */
export declare function resolveCredentialValue(sourceHome: string, keyNames: string | readonly string[], launchEnv?: NodeJS.ProcessEnv): Promise<CredentialResolution | null>;
/**
 * Extract the Node entrypoint from an npm/pnpm Windows `.cmd` shim when present,
 * so Node can invoke it directly without `cmd.exe` quoting hazards.
 */
export declare function parseNpmCmdShimTarget(shimPath: string, shimContent: string): string | null;
/**
 * Resolve how to execute `dsh` on the current platform without shell injection.
 * On Windows, unwraps npm/pnpm `.cmd` shims to `[process.execPath, target.js, ...args]` when possible.
 */
export declare function resolveDshCommand(args: readonly string[], env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): ResolvedCommand;
export declare function spawnDsh(args: readonly string[], options?: SpawnOptions): ChildProcess;
export declare function spawnDshSync(args: readonly string[], options: SpawnSyncOptionsWithStringEncoding): SpawnSyncReturns<string>;
/**
 * Check whether an active runner PID is still alive and matches the expected script and run directory.
 */
export declare function isProcessMatching(pid: number, expectedFragments: readonly string[], platform?: NodeJS.Platform): boolean;
export declare function buildHomePatchYaml({ baseURL, extraAmrModels, }?: {
    baseURL?: string;
    extraAmrModels?: readonly string[];
}): string;
export declare function buildHeadlessPatchYaml({ provider, model }: {
    provider: ProviderId;
    model: string;
}): string;
