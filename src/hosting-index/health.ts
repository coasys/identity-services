import { and, asc, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { getDb } from '../db';
import { indexChallenges, indexSessions, listings } from '../db/schema';
import type { Env } from '../env';
import { admittedEntry } from './allowlist-check';
import { closedBetaFree, type IndexDeps } from './deps';
import { fetchHostFacts, HostInfoError, setState } from './listings';
import { StoreUnavailableError, keyHolds, resolveKey } from './keyIndex';
import type { DelistReason, ListingDraft } from './types';

/** AR-07 4.7 / R23-R28 constants. */
export const CHECK_EVERY_S = 600; // each listing is checked at least this often (R23 allows 15 min)
export const FAILS_TO_UNREACHABLE = 3;
export const DELIST_AFTER_S = 7 * 24 * 3600;
export const KEY_CHECK_EVERY_S = 24 * 3600 - 3600; // key step runs inside R27's 24 hours
const MAX_CHECKS_PER_RUN = 40; // keeps a run under the Worker's subrequest limit

export interface HealthRunResult {
  checked: number;
  delisted: number;
  unreachable: number;
  recovered: number;
}

/**
 * The scheduled job: check each `listed` or `unreachable` listing that is
 * due, and move its state (AR-07-R23..R28, R41). It depends on nothing but the
 * listing, the allow list, the key index and host.info (R58). Safe to run every minute: only due listings are touched.
 */
export async function runHealthChecks(env: Env, deps: IndexDeps): Promise<HealthRunResult> {
  const db = getDb(env.DB);
  const now = deps.now();
  const result: HealthRunResult = { checked: 0, delisted: 0, unreachable: 0, recovered: 0 };

  // Housekeeping: spent and expired challenges, ended sessions.
  await db.delete(indexChallenges).where(lt(indexChallenges.expiresAt, now - 3600));
  await db.delete(indexSessions).where(lt(indexSessions.expiresAt, now));

  const due = await db
    .select()
    .from(listings)
    .where(
      and(
        inArray(listings.state, ['listed', 'unreachable']),
        or(isNull(listings.lastCheckAt), lt(listings.lastCheckAt, now - CHECK_EVERY_S)),
      ),
    )
    .orderBy(asc(listings.lastCheckAt))
    .limit(MAX_CHECKS_PER_RUN);

  for (const row of due) {
    result.checked++;
    const delist = async (reason: DelistReason, extra = {}) => {
      await setState(env, deps, row, 'delisted', reason, { lastCheckAt: now, ...extra });
      result.delisted++;
    };

    // Allow list: the operator left, or the device key is no longer admitted.
    if (!admittedEntry(deps.allowList, row.operatorDid, row.deviceKey)) {
      await delist('not-allowed');
      continue;
    }

    // Key step (R27): at most once a day per listing. A store outage skips the step, never delists.
    let keyCheckedAt = row.keyCheckedAt;
    if (!row.keyCheckedAt || now - row.keyCheckedAt >= KEY_CHECK_EVERY_S) {
      try {
        const verdict = await resolveKey(env, deps, row.deviceKey.slice('did:key:'.length));
        if (!keyHolds(verdict, row.operatorDid)) {
          await delist('key-refused');
          continue;
        }
        keyCheckedAt = now;
      } catch (err) {
        if (!(err instanceof StoreUnavailableError)) throw err;
      }
    }

    // host.info.
    try {
      const facts = await fetchHostFacts(deps, (JSON.parse(row.draft) as ListingDraft).url);
      if (facts.executorDid !== row.deviceKey) {
        await delist('executor-mismatch');
        continue;
      }
      if (facts.operatorDid !== row.operatorDid) {
        await delist('operator-mismatch');
        continue;
      }
      if (closedBetaFree(env) && !facts.freeAccess) {
        await delist('charging');
        continue;
      }
      if (row.state === 'unreachable') result.recovered++;
      await setState(env, deps, row, 'listed', null, {
        facts: JSON.stringify(facts),
        failCount: 0,
        lastOkAt: now,
        lastCheckAt: now,
        keyCheckedAt,
      });
    } catch (err) {
      if (!(err instanceof HostInfoError)) throw err;
      const failCount = row.failCount + 1;
      const lastGood = row.lastOkAt ?? row.createdAt;
      const base = { failCount, lastCheckAt: now, keyCheckedAt };
      if (now - lastGood >= DELIST_AFTER_S) {
        await delist('unreachable-7-days', base);
      } else if (failCount >= FAILS_TO_UNREACHABLE && row.state === 'listed') {
        await setState(env, deps, row, 'unreachable', null, base);
        result.unreachable++;
      } else {
        await setState(env, deps, row, row.state as 'listed' | 'unreachable', null, base);
      }
    }
  }
  return result;
}

/** GET /health: answers without a session (AR-07-R52). */
export async function indexHealth(env: Env): Promise<{ ok: true; listed: number; lastCronAt: string | null }> {
  const db = getDb(env.DB);
  const [counts] = await db
    .select({
      listed: sql<number>`coalesce(sum(case when ${listings.state} = 'listed' then 1 else 0 end), 0)`,
      lastCheck: sql<number | null>`max(${listings.lastCheckAt})`,
    })
    .from(listings);
  return {
    ok: true,
    listed: counts?.listed ?? 0,
    lastCronAt: counts?.lastCheck !== null && counts?.lastCheck !== undefined ? new Date(counts.lastCheck * 1000).toISOString() : null,
  };
}
