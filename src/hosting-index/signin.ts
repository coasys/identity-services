import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { getDb } from '../db';
import { indexChallenges, indexSessions } from '../db/schema';
import type { Env } from '../env';
import { AppError, RateLimitError } from '../lib/errors';
import { admittedEntry } from './allowlist-check';
import type { IndexDeps } from './deps';
import { getIndexDid } from './deps';
import {
  b64urlDecode,
  b64urlEncode,
  multikeyToDidKey,
  randomBytes,
  sha256Hex,
  verifyEd25519,
} from './encoding';
import { decodeEd25519Multikey, signingBytes } from '../vouch/note';
import type { JsonValue } from '../vouch/note';
import { keyHolds, resolveKey } from './keyIndex';
import type { IndexSession } from './types';

export const CHALLENGE_TTL_S = 300;
export const STATEMENT_WINDOW_S = 120;
export const SESSION_TTL_S = 3600;
export const KEY_RECHECK_S = 300;
const CHALLENGES_PER_KEY_PER_MINUTE = 10;

/** The statement a device key signs (AR-04 4.2.2), for the index audience. */
export interface KeyStatement {
  v: 1;
  purpose: 'login';
  scid: string;
  key: string;
  executor: string;
  challenge: string;
  client: { kind: 'native' };
  issuedAt: number;
}

export interface SignedKeyStatement {
  statement: KeyStatement;
  sig: string;
}

const malformed = (why: string) => new AppError(400, 'malformed', `Malformed statement: ${why}`);
const refused = (status: 401 | 403, code: string, message: string) => new AppError(status, code, message);

/** POST /challenge: a one-use challenge for a device key, valid 5 minutes. */
export async function issueChallenge(
  env: Env,
  deps: IndexDeps,
  multikey: string,
): Promise<{ challenge: string; indexDid: string; expiresAt: number }> {
  if (!decodeEd25519Multikey(multikey)) throw new AppError(400, 'malformed', 'key is not an Ed25519 multikey');
  const db = getDb(env.DB);
  const now = deps.now();
  const deviceKey = multikeyToDidKey(multikey);

  // Challenges issued in the last minute expire after now + 240s.
  const recent = await db
    .select({ n: sql<number>`count(*)` })
    .from(indexChallenges)
    .where(and(eq(indexChallenges.deviceKey, deviceKey), gt(indexChallenges.expiresAt, now + CHALLENGE_TTL_S - 60)));
  if ((recent[0]?.n ?? 0) >= CHALLENGES_PER_KEY_PER_MINUTE) throw new RateLimitError(60);

  const challenge = b64urlEncode(randomBytes(32));
  const expiresAt = now + CHALLENGE_TTL_S;
  await db.insert(indexChallenges).values({ challenge, deviceKey, expiresAt });
  return { challenge, indexDid: await getIndexDid(env), expiresAt };
}

function parseStatement(proof: unknown): SignedKeyStatement {
  if (!proof || typeof proof !== 'object') throw malformed('proof is not an object');
  const { statement: s, sig } = proof as Partial<SignedKeyStatement>;
  if (typeof sig !== 'string' || !s || typeof s !== 'object') throw malformed('statement or sig missing');
  const st = s as unknown as Record<string, unknown>;
  const allowed = new Set(['v', 'purpose', 'scid', 'key', 'executor', 'challenge', 'client', 'issuedAt']);
  if (Object.keys(st).some((k) => !allowed.has(k))) {
    throw malformed('unexpected field (codeChallenge and grant are not allowed here)');
  }
  if (st.v !== 1) throw malformed('v must be 1');
  if (st.purpose !== 'login') throw malformed('purpose must be login');
  const client = st.client as { kind?: unknown } | undefined;
  if (!client || client.kind !== 'native' || Object.keys(client).length !== 1) {
    throw malformed('client.kind must be native');
  }
  for (const f of ['scid', 'key', 'executor', 'challenge'] as const) {
    if (typeof st[f] !== 'string' || !st[f]) throw malformed(`${f} must be a string`);
  }
  if (!Number.isInteger(st.issuedAt)) throw malformed('issuedAt must be an integer');
  if (!decodeEd25519Multikey(st.key as string)) throw malformed('key is not an Ed25519 multikey');
  return { statement: st as unknown as KeyStatement, sig };
}

/**
 * POST /session: the checks of AR-07 4.5, in order. Nothing is stored on a
 * failure except that a challenge, once looked up for its key, is spent.
 */
export async function openSession(
  env: Env,
  deps: IndexDeps,
  proof: unknown,
): Promise<{ token: string; expiresAt: number; scid: string; runByCoasys: boolean }> {
  // 1. shape
  const { statement, sig } = parseStatement(proof);
  const deviceKey = multikeyToDidKey(statement.key);

  // 2. audience
  if (statement.executor !== (await getIndexDid(env))) {
    throw refused(401, 'wrong-audience', 'Statement names another audience');
  }

  // 3. challenge: exists, issued for this key, unused, not expired; spent atomically
  const db = getDb(env.DB);
  const now = deps.now();
  const spent = await db
    .update(indexChallenges)
    .set({ usedAt: now })
    .where(
      and(
        eq(indexChallenges.challenge, statement.challenge),
        eq(indexChallenges.deviceKey, deviceKey),
        isNull(indexChallenges.usedAt),
        gt(indexChallenges.expiresAt, now),
      ),
    )
    .returning({ challenge: indexChallenges.challenge });
  if (spent.length === 0) throw refused(401, 'challenge', 'Challenge unknown, used or expired');

  // 4. freshness
  if (Math.abs(now - statement.issuedAt) > STATEMENT_WINDOW_S) {
    throw refused(401, 'stale', 'issuedAt is outside the 120 second window');
  }

  // 5. signature over signing_bytes("coasys:session", statement)
  const bytes = signingBytes('coasys:session', statement as unknown as Record<string, JsonValue>);
  if (!(await verifyEd25519(statement.key, sig, bytes))) {
    throw refused(401, 'bad-signature', 'Signature does not verify');
  }

  // 6. key index: same scid, Valid, no bot mark. Store down: 503 (fail closed).
  const verdict = await resolveKey(env, deps, statement.key);
  if (!verdict.found) throw refused(401, 'key-refused', 'Key is in no log');
  if (!verdict.valid) throw refused(401, 'key-refused', `Key is ${verdict.why}`);
  if (verdict.scid !== statement.scid) throw refused(401, 'key-refused', 'Key belongs to another identity');

  // 7. allow list
  const entry = admittedEntry(deps.allowList, statement.scid, deviceKey);
  if (!entry) {
    throw refused(403, 'not-allowed', 'This identity cannot offer devices yet');
  }

  const tokenBytes = randomBytes(32);
  const token = b64urlEncode(tokenBytes);
  const expiresAt = now + SESSION_TTL_S;
  await db.insert(indexSessions).values({
    tokenHash: await sha256Hex(tokenBytes),
    scid: statement.scid,
    deviceKey,
    createdAt: now,
    expiresAt,
    keyCheckedAt: now,
  });
  return { token, expiresAt, scid: statement.scid, runByCoasys: entry.runByCoasys };
}

async function hashToken(token: string): Promise<string | null> {
  const bytes = b64urlDecode(token);
  return bytes && bytes.length === 32 ? sha256Hex(bytes) : null;
}

/** DELETE /session. */
export async function closeSession(env: Env, token: string): Promise<void> {
  const hash = await hashToken(token);
  if (hash) await getDb(env.DB).delete(indexSessions).where(eq(indexSessions.tokenHash, hash));
}

/**
 * Resolve a bearer token to its session (AR-07-R11, R12). Re-resolves the key
 * when the last check is older than 5 minutes and ends the session when the key
 * is no longer Valid or the operator left the allow list.
 */
export async function authenticate(
  env: Env,
  deps: IndexDeps,
  authorization: string | undefined,
): Promise<IndexSession> {
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  const hash = token ? await hashToken(token) : null;
  if (!hash) throw refused(401, 'unauthorized', 'Missing or malformed bearer token');

  const db = getDb(env.DB);
  const now = deps.now();
  const row = await db.query.indexSessions.findFirst({ where: eq(indexSessions.tokenHash, hash) });
  if (!row || row.expiresAt <= now) {
    if (row) await db.delete(indexSessions).where(eq(indexSessions.tokenHash, hash));
    throw refused(401, 'unauthorized', 'Session unknown or expired');
  }

  const end = async (code: string, message: string, status: 401 | 403 = 401) => {
    await db.delete(indexSessions).where(eq(indexSessions.tokenHash, hash));
    return refused(status, code, message);
  };

  if (!admittedEntry(deps.allowList, row.scid, row.deviceKey)) {
    throw await end('not-allowed', 'This identity cannot offer devices any more', 403);
  }

  if (now - row.keyCheckedAt > KEY_RECHECK_S) {
    const multikey = row.deviceKey.slice('did:key:'.length);
    const verdict = await resolveKey(env, deps, multikey); // 503 store-unavailable leaves the session as is
    if (!keyHolds(verdict, row.scid)) {
      throw await end('key-refused', 'Key is no longer valid');
    }
    await db.update(indexSessions).set({ keyCheckedAt: now }).where(eq(indexSessions.tokenHash, hash));
  }
  return { scid: row.scid, deviceKey: row.deviceKey };
}
