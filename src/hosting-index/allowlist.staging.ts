import type { AllowListEntry } from './allowlist';

/**
 * Staging's own allow list (AR-07 4.2). Same rules and the same review as
 * `allowlist.ts`; `allowlist.test.ts` checks both.
 */
export const STAGING_ALLOW_LIST: readonly AllowListEntry[] = [];
