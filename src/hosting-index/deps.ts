import type { Env } from '../env';
import { OPERATOR_ALLOW_LIST, type AllowListEntry } from './allowlist';
import { STAGING_ALLOW_LIST } from './allowlist.staging';
import { didKeyFromSeed } from './encoding';
import { AppError } from '../lib/errors';

/** What the index needs from outside D1. Tests pass their own. */
export interface IndexDeps {
  fetch: typeof fetch;
  /** Unix seconds. */
  now: () => number;
  /** The allow list compiled into the running Worker. */
  allowList: readonly AllowListEntry[];
}

export function defaultIndexDeps(env: Env): IndexDeps {
  return {
    // Resolved at call time so the global can be swapped (tests) and never captured unbound.
    fetch: (input, init) => fetch(input, init),
    now: () => Math.floor(Date.now() / 1000),
    allowList: env.INDEX_ALLOWLIST === 'staging' ? STAGING_ALLOW_LIST : OPERATOR_ALLOW_LIST,
  };
}

/** The index's own did:key, the audience every sign-in statement names. */
export async function getIndexDid(env: Env): Promise<string> {
  const did = env.INDEX_SIGNING_KEY ? await didKeyFromSeed(env.INDEX_SIGNING_KEY) : null;
  if (!did) {
    throw new AppError(503, 'index-not-configured', 'INDEX_SIGNING_KEY is missing or not a 32-byte seed');
  }
  return did;
}

export function closedBetaFree(env: Env): boolean {
  return env.CLOSED_BETA_FREE !== 'false';
}

export function appOrigins(env: Env): string[] {
  return (env.INDEX_APP_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
}
