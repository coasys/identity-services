import { and, eq, ne, sql } from 'drizzle-orm';
import { getDb } from '../db';
import { listingEvents, listings } from '../db/schema';
import type { Env } from '../env';
import { AppError, NotFoundError } from '../lib/errors';
import { admittedEntry, findEntry } from './allowlist-check';
import type { AllowListEntry } from './allowlist';
import { closedBetaFree, type IndexDeps } from './deps';
import { didKeyToMultikey, toHex, randomBytes } from './encoding';
import type {
  DelistReason,
  HostFacts,
  HostListing,
  IndexSession,
  ListingDraft,
  ListingState,
  OwnListing,
} from './types';

type ListingRow = typeof listings.$inferSelect;

// ── host.info ──────────────────────────────────────────────────────

/** host.info could not be read, or the host is not a host. */
export class HostInfoError extends Error {
  constructor(
    public code: 'unreachable' | 'not-a-host',
    message: string,
  ) {
    super(message);
  }
}

const SIGNUPS = new Set(['anyone', 'by_invite', 'no_one']);

/**
 * Read host.info (AR-05 4.13.1) from the host at `url`, the way a browser does:
 * no credentials. Transport is a JSON-RPC style POST to `{url}/api/v1/rpc`
 * answering `{ result }` (AR-05 names the method and its type but not the HTTP
 * shape; see the slice report). A single-user executor answers `multiUser:
 * false`, which counts as not a host. A null `operatorDid` or `executorDid`
 * is kept as null and fails the comparison with the listing. Only the
 * HostFacts subset is kept, so an extra field (an old `allowlistOn`) is
 * ignored (R56).
 */
export async function fetchHostFacts(deps: IndexDeps, url: string): Promise<HostFacts> {
  let res: Response;
  try {
    res = await deps.fetch(`${url.replace(/\/$/, '')}/api/v1/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ method: 'host.info' }),
      credentials: 'omit' as RequestCredentials,
      signal: AbortSignal.timeout(5000),
    } as RequestInit);
  } catch (err) {
    throw new HostInfoError('unreachable', err instanceof Error ? err.message : 'request failed');
  }
  let body: any;
  try {
    body = await res.json();
  } catch {
    if (!res.ok) throw new HostInfoError('unreachable', `host answered ${res.status}`);
    throw new HostInfoError('not-a-host', 'host.info answered with invalid JSON');
  }
  if (!res.ok) throw new HostInfoError('unreachable', `host answered ${res.status}`);
  const r = body?.result;
  if (
    !r ||
    (r.executorDid !== null && typeof r.executorDid !== 'string') ||
    (r.operatorDid !== null && typeof r.operatorDid !== 'string') ||
    typeof r.multiUser !== 'boolean' ||
    !SIGNUPS.has(r.signup) ||
    typeof r.freeAccess !== 'boolean' ||
    typeof r.full !== 'boolean' ||
    typeof r.version !== 'string'
  ) {
    throw new HostInfoError('not-a-host', 'host.info answer has the wrong shape');
  }
  // A single-user executor answers 200 with multiUser false: it is not a host.
  if (!r.multiUser) throw new HostInfoError('not-a-host', 'multi-user mode is off');
  return {
    executorDid: r.executorDid,
    operatorDid: r.operatorDid,
    signup: r.signup,
    admitsGuests: r.signup === 'anyone', // R50: derived, never taken from the draft
    freeAccess: r.freeAccess,
    full: r.full,
    version: r.version,
  };
}

// ── URL and text checks ────────────────────────────────────────────

/**
 * The address must be https with a public host. Workers cannot resolve DNS, so
 * the check is on the literal host: localhost, single-label names, IP literals
 * in private/loopback/link-local ranges and internal suffixes are refused.
 * Cloudflare's own fetch does not reach private ranges either.
 */
export function isPublicHttpsUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host.includes('.') && !host.includes(':')) return false;
  if (/\.(local|localhost|internal|lan|home|corp|test|invalid)$/.test(host)) return false;
  const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
  }
  if (host.includes(':')) {
    // IPv6 literal: refuse loopback, unspecified, unique-local, link-local and v4-mapped.
    if (host === '::1' || host === '::' || /^f[cd]/.test(host) || /^fe[89ab]/.test(host) || host.startsWith('::ffff:')) {
      return false;
    }
  }
  return true;
}

/** Strip control characters (listing text is rendered as text by every client). */
export function cleanText(s: string): string {
  // oxlint-disable-next-line no-control-regex -- stripping control characters is the point
  return s.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
}

export function normaliseDraft(draft: ListingDraft): ListingDraft {
  return {
    name: cleanText(draft.name),
    description: cleanText(draft.description),
    location: cleanText(draft.location),
    url: draft.url.trim().replace(/\/$/, ''),
    aiModels: draft.aiModels.map((m) => ({ name: cleanText(m.name), kind: m.kind })),
    rates: draft.rates.map((r) => ({
      description: cleanText(r.description),
      priceInHOT: r.priceInHOT,
      unit: r.unit,
    })),
  };
}

// ── State changes ──────────────────────────────────────────────────

/** Move a listing to `to`, writing the listing_events row (AR-07-R22). No-op when unchanged. */
export async function setState(
  env: Env,
  deps: IndexDeps,
  row: Pick<ListingRow, 'id' | 'state'>,
  to: ListingState,
  reason: DelistReason | null,
  extra: Partial<typeof listings.$inferInsert> = {},
): Promise<void> {
  const db = getDb(env.DB);
  const now = deps.now();
  await db
    .update(listings)
    .set({ ...extra, state: to, reason, updatedAt: now })
    .where(eq(listings.id, row.id));
  if (row.state !== to) {
    await db.insert(listingEvents).values({
      listingId: row.id,
      at: now,
      fromState: row.state,
      toState: to,
      reason,
    });
  }
}

// ── Views ──────────────────────────────────────────────────────────

export function toHostListing(row: ListingRow, entry: AllowListEntry): HostListing | null {
  if (!row.facts) return null;
  const draft = JSON.parse(row.draft) as ListingDraft;
  const facts = JSON.parse(row.facts) as HostFacts;
  return {
    listingId: row.id,
    name: draft.name,
    description: draft.description,
    location: draft.location,
    url: draft.url,
    executorDid: row.deviceKey, // equal to facts.executorDid: the check delists a listing that differs
    operatorDid: row.operatorDid,
    runByCoasys: entry.runByCoasys, // R6: the allow list only
    aiModels: draft.aiModels,
    rates: draft.rates,
    signup: facts.signup,
    admitsGuests: facts.signup === 'anyone',
    freeAccess: facts.freeAccess,
    full: facts.full,
    approval: { kind: 'allow-list', since: entry.approvedOn },
    lastSeenAt: new Date((row.lastOkAt ?? row.updatedAt) * 1000).toISOString(),
    version: facts.version,
  };
}

function toOwnListing(row: ListingRow, entry: AllowListEntry): OwnListing | null {
  const view = toHostListing(row, entry);
  if (!view) return null;
  return { ...view, state: row.state as ListingState, ...(row.reason ? { reason: row.reason } : {}) };
}

// ── Operator operations ────────────────────────────────────────────

const unprocessable = (code: string, message: string) => new AppError(422, code, message);

/** PUT /listing. */
export async function publishListing(
  env: Env,
  deps: IndexDeps,
  session: IndexSession,
  rawDraft: ListingDraft,
): Promise<OwnListing> {
  const entry = admittedEntry(deps.allowList, session.scid, session.deviceKey);
  if (!entry) {
    throw new AppError(403, 'not-allowed', 'This identity cannot offer devices');
  }
  const draft = normaliseDraft(rawDraft);
  if (!draft.name || !draft.location) throw unprocessable('bad-field', 'name and location must not be empty');
  if (!isPublicHttpsUrl(draft.url)) throw unprocessable('bad-url', 'url must be https with a public host');

  const db = getDb(env.DB);
  const existing = await db.query.listings.findFirst({ where: eq(listings.deviceKey, session.deviceKey) });

  // R18: at most maxListings that are not withdrawn, per operator. A republish of this key never counts against itself.
  const others = await db
    .select({ n: sql<number>`count(*)` })
    .from(listings)
    .where(
      and(
        eq(listings.operatorDid, session.scid),
        ne(listings.state, 'withdrawn'),
        ne(listings.deviceKey, session.deviceKey),
      ),
    );
  const wouldCount = existing && existing.state !== 'withdrawn' ? 0 : 1;
  if ((others[0]?.n ?? 0) + wouldCount > entry.maxListings) {
    throw new AppError(403, 'max-listings', `This identity may have ${entry.maxListings} listing(s)`);
  }

  let facts: HostFacts;
  try {
    facts = await fetchHostFacts(deps, draft.url);
  } catch (err) {
    if (err instanceof HostInfoError) throw unprocessable(err.code, err.message);
    throw err;
  }
  if (facts.executorDid !== session.deviceKey) {
    throw unprocessable('executor-mismatch', 'host.info names another executor');
  }
  if (facts.operatorDid !== session.scid) {
    throw unprocessable('operator-mismatch', 'host.info names another operator');
  }
  if (closedBetaFree(env) && !facts.freeAccess) {
    throw unprocessable('charging', 'Hosts must offer free access during the closed beta');
  }

  const now = deps.now();
  const values = {
    operatorDid: session.scid,
    draft: JSON.stringify(draft),
    facts: JSON.stringify(facts),
    failCount: 0,
    updatedAt: now,
    lastOkAt: now,
    lastCheckAt: now,
    keyCheckedAt: now, // the session just proved the key valid
  };
  let row: ListingRow;
  if (existing) {
    await setState(env, deps, existing, 'listed', null, values);
    row = { ...existing, ...values, state: 'listed', reason: null };
  } else {
    row = {
      id: `l_${toHex(randomBytes(16))}`,
      deviceKey: session.deviceKey,
      ...values,
      state: 'listed',
      reason: null,
      createdAt: now,
    };
    await db.insert(listings).values(row);
    await db.insert(listingEvents).values({ listingId: row.id, at: now, fromState: null, toState: 'listed', reason: null });
  }
  return toOwnListing(row, entry)!;
}

/** DELETE /listing: hidden at once. Withdrawing twice is a no-op. */
export async function withdrawListing(env: Env, deps: IndexDeps, session: IndexSession): Promise<void> {
  const row = await getDb(env.DB).query.listings.findFirst({ where: eq(listings.deviceKey, session.deviceKey) });
  if (!row) throw new NotFoundError('Listing');
  await setState(env, deps, row, 'withdrawn', null);
}

/** GET /me's listing. */
export async function ownListing(env: Env, deps: IndexDeps, session: IndexSession): Promise<OwnListing | null> {
  const row = await getDb(env.DB).query.listings.findFirst({ where: eq(listings.deviceKey, session.deviceKey) });
  const entry = findEntry(deps.allowList, session.scid);
  return row && entry ? toOwnListing(row, entry) : null;
}

// ── Public reads ───────────────────────────────────────────────────

/** Visible = state listed, operator on the compiled list, key admitted (AR-07-R5). */
function visible(row: ListingRow, deps: IndexDeps): HostListing | null {
  if (row.state !== 'listed') return null;
  const entry = admittedEntry(deps.allowList, row.operatorDid, row.deviceKey);
  return entry ? toHostListing(row, entry) : null;
}

/**
 * GET /hosts. Order: Coasys cloud first (`runByCoasys`), then by name
 * (case-insensitive), then by listing id, so the order is the same on every call.
 */
export async function listHosts(
  env: Env,
  deps: IndexDeps,
  filter: { admitsGuests?: boolean } = {},
): Promise<HostListing[]> {
  const rows = await getDb(env.DB).select().from(listings).where(eq(listings.state, 'listed'));
  const out = rows
    .map((r) => visible(r, deps))
    .filter((h): h is HostListing => h !== null)
    .filter((h) => filter.admitsGuests === undefined || h.admitsGuests === filter.admitsGuests);
  return out.sort(
    (a, b) =>
      Number(b.runByCoasys) - Number(a.runByCoasys) ||
      a.name.toLowerCase().localeCompare(b.name.toLowerCase()) ||
      a.listingId.localeCompare(b.listingId),
  );
}

export async function getHost(env: Env, deps: IndexDeps, id: string): Promise<HostListing> {
  const row = await getDb(env.DB).query.listings.findFirst({ where: eq(listings.id, id) });
  const view = row ? visible(row, deps) : null;
  if (!view) throw new NotFoundError('Listing');
  return view;
}

export async function lookupHost(
  env: Env,
  deps: IndexDeps,
  executorDid: string,
): Promise<{ listed: boolean; listingId?: string }> {
  if (!didKeyToMultikey(executorDid)) throw new AppError(400, 'malformed', 'executorDid must be a did:key');
  const row = await getDb(env.DB).query.listings.findFirst({ where: eq(listings.deviceKey, executorDid) });
  const view = row ? visible(row, deps) : null;
  return view ? { listed: true, listingId: view.listingId } : { listed: false };
}
