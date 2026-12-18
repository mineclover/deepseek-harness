import type { DshSetupSummary } from './contracts.mjs';
export declare function runSetup(argv?: string[]): Promise<DshSetupSummary | {
    help: true;
}>;
