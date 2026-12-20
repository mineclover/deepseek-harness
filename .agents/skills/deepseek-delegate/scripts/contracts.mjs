/**
 * Canonical TypeScript interfaces and schema constants for the DeepSeek Delegate
 * skill, parallel batch scheduler, ACP Hub wire relay, and AGY human-in-the-loop
 * handoff pipeline.
 *
 * @module deepseek-delegate/contracts
 */
/** Schema identifier for AGY handoff packets emitted by `dsd.mjs pack`. */
export const HANDOFF_SCHEMA = 'dsd-handoff-packet/v1';
/** Schema identifier for approved dispatch specs consumed by `dsd.mjs dispatch`. */
export const DISPATCH_SCHEMA = 'dsd-dispatch-spec/v1';
/** Default AMR Link OpenAI-compatible gateway root. */
export const DEFAULT_AMR_LINK_BASE_URL = 'https://amr-link.open-design.ai/v1';
/** Default DeepSeek Harness model provider identifier when none is explicitly requested. */
export const DEFAULT_PROVIDER_ID = 'opencode-go';
