import type { HeadlessReportFrame, HeadlessReportMetadata, HeadlessReporter } from './contracts.mjs';
interface NativeHeadlessEvent {
    type?: unknown;
    sessionId?: unknown;
    phase?: unknown;
    callId?: unknown;
    tool?: unknown;
    status?: unknown;
}
export declare function headlessEvents(send: (frame: HeadlessReportFrame) => void): (event: NativeHeadlessEvent | null | undefined) => void;
export declare function reportHeadless(directory: string, metadata: HeadlessReportMetadata, path?: string): HeadlessReporter;
export {};
