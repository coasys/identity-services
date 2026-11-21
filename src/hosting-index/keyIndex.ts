import type { Env } from '../env';
import { AppError } from '../lib/errors';
import { didKeyToMultikey, verifyEd25519 } from './encoding';
import { signingBytes } from '../vouch/note';
import type { IndexDeps } from './deps';

/** AR-01 KeyIndexEntry / SignedHead, as the store serialises them (serde snake_case). */
interface SignedHead {
  scid: string;
  seq: number;
  hash: string;
  time: number;
  store: string; // did:key of the store
  sig: string; // coasys:head
}

interface KeyIndexEntry {
  did: string;
  key_id: string;
  added: number;
  revoked: number | null;
  bot: unknown | null;
  expires: number | null;
  paused: boolean;
  head: SignedHead;
}

export type KeyVerdict =
  | { found: true; scid: string; valid: true }
  | { found: true; scid: string; valid: false; why: 'revoked' | 'expired' | 'bot' | 'paused' }
  | { found: false };

/** The store did not answer, or answered with a head it cannot trust. Fail closed. */
export class StoreUnavailableError extends AppError {
  constructor(detail: string) {
    super(503, 'store-unavailable', `Key index unavailable: ${detail}`);
    this.name = 'StoreUnavailableError';
  }
}

/** True when the verdict says the key is valid and belongs to identity `scid`. */
export function keyHolds(verdict: KeyVerdict, scid: string): boolean {
  return verdict.found && verdict.valid && verdict.scid === scid;
}

function headKeys(env: Env): Set<string> {
  return new Set(
    (env.STORE_HEAD_KEYS ?? '')
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean),
  );
}

async function headIsSigned(env: Env, entry: KeyIndexEntry): Promise<boolean> {
  const head = entry.head;
  if (!head || head.scid !== entry.did) return false;
  const storeKey = didKeyToMultikey(head.store);
  if (!storeKey || !headKeys(env).has(storeKey)) return false;
  const { sig, ...unsigned } = head;
  return verifyEd25519(storeKey, sig, signingBytes('coasys:head', unsigned));
}

/**
 * Ask the shared store's key index about `multikey` (GET /v1/keys/{multikey}),
 * check the head's `coasys:head` signature against STORE_HEAD_KEYS, and turn
 * the entry into a verdict. Never cached: each call is a fresh answer, so the
 * "at most 5 minutes old" rule of AR-07 4.5 check 6 holds by construction.
 */
export async function resolveKey(
  env: Env,
  deps: IndexDeps,
  multikey: string,
): Promise<KeyVerdict> {
  if (!env.STORE_URL) throw new StoreUnavailableError('STORE_URL is not configured');
  let res: Response;
  try {
    res = await deps.fetch(`${env.STORE_URL.replace(/\/$/, '')}/v1/keys/${encodeURIComponent(multikey)}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    throw new StoreUnavailableError(err instanceof Error ? err.message : 'request failed');
  }
  if (res.status === 404) return { found: false };
  if (!res.ok) throw new StoreUnavailableError(`store answered ${res.status}`);

  let entry: KeyIndexEntry;
  try {
    entry = (await res.json()) as KeyIndexEntry;
  } catch {
    throw new StoreUnavailableError('store answered with invalid JSON');
  }
  if (!entry || typeof entry.did !== 'string' || !(await headIsSigned(env, entry))) {
    throw new StoreUnavailableError('store head is missing or not signed by a trusted store key');
  }

  const now = deps.now();
  if (entry.revoked !== null && entry.revoked !== undefined) return { found: true, scid: entry.did, valid: false, why: 'revoked' };
  if (entry.expires !== null && entry.expires !== undefined && entry.expires <= now && (entry.bot === null || entry.bot === undefined)) {
    return { found: true, scid: entry.did, valid: false, why: 'expired' };
  }
  if (entry.bot !== null && entry.bot !== undefined) return { found: true, scid: entry.did, valid: false, why: 'bot' };
  if (entry.paused) return { found: true, scid: entry.did, valid: false, why: 'paused' };
  return { found: true, scid: entry.did, valid: true };
}
