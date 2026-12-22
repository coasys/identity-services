/**
 * The vouching service (identity slice 3.C, decisions 23.1 and 23.2).
 *
 * An email check proves that a person reads an address; the platform then
 * vouches for one identity per address with a signed note the identity store
 * keeps beside the log:
 *
 *   start(email, did)        → a 6-digit code to the address, valid 30 minutes
 *   verify(email, did, code) → a one-use token, valid 30 minutes (5 tries per code)
 *   redeem(token, did)       → the signed VouchNote (the store calls this)
 *
 * Privacy: no row holds an address. An address is only ever stored as
 * `hex(HMAC-SHA256(VOUCH_SECRET, canonicalEmail(email)))`, so the aliases of one
 * mailbox share one row; codes and tokens only as keyed hashes under the same secret.
 */
import { canonicalEmail } from './canonical-email';
import { codeMessage } from './code-mail';
import { and, eq, lt, isNull, sql } from 'drizzle-orm';
import { getDb } from '../db';
import { vouchChecks, vouchSends, vouchTokens, vouches } from '../db/schema';
import type { Env } from '../env';
import type { EmailSender } from '../lib/email-sender';
import {
  METHOD_EMAIL,
  signNote,
  vouchingKeyFromSeed,
  type VouchingKey,
  type VouchNote,
} from './note';

/** How long a code is valid. */
export const CODE_TTL_MS = 30 * 60 * 1000;
/** How long a token is valid. */
export const TOKEN_TTL_MS = 30 * 60 * 1000;
/** Wrong codes allowed per code; the fifth wrong one spends it. */
export const MAX_TRIES = 5;
/** Codes sent to one address per hour; past it `start` still answers 202 and sends nothing. */
export const MAX_SENDS_PER_HOUR = 5;
/** Codes sent in total per hour unless `VOUCH_MAX_SENDS_PER_HOUR` sets another: it bounds what the
 * mail account pays for when many addresses are asked for. Past it `start` answers as above. */
export const DEFAULT_MAX_SENDS_TOTAL_PER_HOUR = 100;
/** The `vouch_sends` row that counts every send; an address's row key is a hex HMAC, never this. */
const ALL_SENDS = 'all';
const HOUR_MS = 60 * 60 * 1000;
/** `email/start` answers after this delay unless `VOUCH_START_DELAY_MS` sets another. */
export const DEFAULT_START_DELAY_MS = 1500;

export class VouchUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VouchUnavailableError';
  }
}

export interface VouchConfig {
  secret: string;
  key: VouchingKey;
  /** The store's bearer: `VOUCH_STORE_CREDENTIAL`, then `VOUCH_STORE_CREDENTIAL_PREVIOUS` while a rotation is under way. */
  storeCredentials: string[];
  adminToken: string | null;
  startDelayMs: number;
  /** Codes mailed in total per hour. */
  maxSendsPerHour: number;
}

const keyCache = new Map<string, Promise<VouchingKey>>();

function cachedKey(seedHex: string): Promise<VouchingKey> {
  let key = keyCache.get(seedHex);
  if (!key) {
    key = vouchingKeyFromSeed(seedHex);
    keyCache.set(seedHex, key);
    key.catch(() => keyCache.delete(seedHex));
  }
  return key;
}

/** The vouching configuration; `VouchUnavailableError` names what is missing. */
export async function vouchConfig(env: Env): Promise<VouchConfig> {
  const missing = (['VOUCH_SIGNING_KEY', 'VOUCH_SECRET', 'VOUCH_STORE_CREDENTIAL'] as const).filter(
    (name) => !env[name],
  );
  if (missing.length > 0) {
    throw new VouchUnavailableError(`vouching is not configured: ${missing.join(', ')} unset`);
  }
  if (env.VOUCH_SECRET!.length < 32) {
    throw new VouchUnavailableError('VOUCH_SECRET must be at least 32 characters');
  }
  let key: VouchingKey;
  try {
    key = await cachedKey(env.VOUCH_SIGNING_KEY!);
  } catch (e) {
    throw new VouchUnavailableError((e as Error).message);
  }
  const delay = Number(env.VOUCH_START_DELAY_MS ?? DEFAULT_START_DELAY_MS);
  const total = Number(env.VOUCH_MAX_SENDS_PER_HOUR ?? DEFAULT_MAX_SENDS_TOTAL_PER_HOUR);
  return {
    secret: env.VOUCH_SECRET!,
    key,
    storeCredentials: [env.VOUCH_STORE_CREDENTIAL!, env.VOUCH_STORE_CREDENTIAL_PREVIOUS].filter(
      (credential): credential is string => !!credential,
    ),
    adminToken: env.VOUCH_ADMIN_TOKEN || null,
    startDelayMs: Number.isFinite(delay) && delay >= 0 ? delay : DEFAULT_START_DELAY_MS,
    maxSendsPerHour: Number.isInteger(total) && total >= 0 ? total : DEFAULT_MAX_SENDS_TOTAL_PER_HOUR,
  };
}

// ── Hashing helpers ─────────────────────────────────────────────────

const encoder = new TextEncoder();

function toHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
}

/** The only form in which an address is stored. */
export function emailHmac(secret: string, email: string): Promise<string> {
  return hmacHex(secret, canonicalEmail(email));
}

function codeHash(secret: string, addr: string, did: string, code: string): Promise<string> {
  return hmacHex(secret, `vouch-code\u0000${addr}\u0000${did}\u0000${code}`);
}

function tokenHash(secret: string, token: string): Promise<string> {
  return hmacHex(secret, `vouch-token\u0000${token}`);
}

/** Constant-time equality of two strings of hex. */
export function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** A uniform 6-digit code. */
export function newCode(): string {
  const limit = Math.floor(0x1_0000_0000 / 1_000_000) * 1_000_000;
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    const value = buf[0] as number;
    if (value < limit) return String(value % 1_000_000).padStart(6, '0');
  }
}

/** A token: 32 random bytes, base64url. */
export function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

// ── Results ─────────────────────────────────────────────────────────

export type VerifyResult =
  | { kind: 'token'; token: string }
  | { kind: 'code'; triesLeft: number }
  | { kind: 'tries' }
  | { kind: 'expired' }
  | { kind: 'already-vouched' };

export type RedeemResult =
  | { kind: 'note'; note: VouchNote }
  | { kind: 'gone' }
  | { kind: 'conflict' };

// ── The service ─────────────────────────────────────────────────────

export class VouchService {
  private readonly db;

  constructor(
    private readonly env: Env,
    private readonly config: VouchConfig,
    private readonly now: () => number = Date.now,
  ) {
    this.db = getDb(env.DB);
  }

  /**
   * Prepares a code for `email` and `did` and answers the mail to send, or
   * null when the address reached its hourly cap. The same steps run for
   * every address, whether it vouches an identity or not: nothing here reads
   * `vouches`, so neither the answer nor its timing tells them apart.
   */
  async start(email: string, did: string): Promise<{ to: string; code: string } | null> {
    const now = this.now();
    const addr = await emailHmac(this.config.secret, email);

    // The address's own cap first, so an address past it does not count against the total.
    if ((await this.countSend(addr, now)) > MAX_SENDS_PER_HOUR) return null;
    const total = await this.countSend(ALL_SENDS, now);
    if (total > this.config.maxSendsPerHour) {
      // One line for the first refused send of the hour, so an operator notices the cap.
      if (total === this.config.maxSendsPerHour + 1) {
        console.warn(
          JSON.stringify({
            level: 'warn',
            msg: 'vouch: the hourly cap on code mails is reached; no code mail goes out until the hour ends',
            maxSendsPerHour: this.config.maxSendsPerHour,
          }),
        );
      }
      return null;
    }

    const code = newCode();
    const hash = await codeHash(this.config.secret, addr, did, code);
    // A new code replaces the last one for this address and identity, and its tries.
    await this.db
      .insert(vouchChecks)
      .values({ emailHmac: addr, did, codeHash: hash, tries: 0, expiresAt: now + CODE_TTL_MS })
      .onConflictDoUpdate({
        target: [vouchChecks.emailHmac, vouchChecks.did],
        set: { codeHash: hash, tries: 0, expiresAt: now + CODE_TTL_MS },
      });
    return { to: email.trim(), code };
  }

  /** Counts one send in the hourly window of `key` (an address's HMAC, or every send) and answers
   * the count in the window, this one included; in one statement, so parallel sends cannot pass. */
  private async countSend(key: string, now: number): Promise<number> {
    const [sends] = await this.db
      .insert(vouchSends)
      .values({ emailHmac: key, windowStart: now, count: 1 })
      .onConflictDoUpdate({
        target: vouchSends.emailHmac,
        set: {
          count: sql`CASE WHEN ${vouchSends.windowStart} <= ${now - HOUR_MS} THEN 1 ELSE ${vouchSends.count} + 1 END`,
          windowStart: sql`CASE WHEN ${vouchSends.windowStart} <= ${now - HOUR_MS} THEN ${now} ELSE ${vouchSends.windowStart} END`,
        },
      })
      .returning({ count: vouchSends.count });
    return sends?.count ?? Number.POSITIVE_INFINITY;
  }

  /** Checks `code`; a right one gives a one-use token for `did`. */
  async verify(email: string, did: string, code: string): Promise<VerifyResult> {
    const now = this.now();
    const addr = await emailHmac(this.config.secret, email);
    const where = and(eq(vouchChecks.emailHmac, addr), eq(vouchChecks.did, did));

    // Count the try before comparing, in one statement, so parallel guesses
    // cannot pass the limit.
    const [check] = await this.db
      .update(vouchChecks)
      .set({ tries: sql`${vouchChecks.tries} + 1` })
      .where(and(where, lt(vouchChecks.tries, MAX_TRIES)))
      .returning();

    if (!check) {
      const [left] = await this.db.select().from(vouchChecks).where(where);
      if (!left || left.expiresAt <= now) return { kind: 'expired' };
      return { kind: 'tries' };
    }
    if (check.expiresAt <= now) {
      await this.db.delete(vouchChecks).where(where);
      return { kind: 'expired' };
    }

    const hash = await codeHash(this.config.secret, addr, did, code.trim());
    if (!sameHex(hash, check.codeHash)) {
      const triesLeft = MAX_TRIES - check.tries;
      return triesLeft > 0 ? { kind: 'code', triesLeft } : { kind: 'tries' };
    }

    // The code is spent once right.
    await this.db.delete(vouchChecks).where(where);

    const [vouch] = await this.db.select().from(vouches).where(eq(vouches.emailHmac, addr));
    if (vouch && vouch.did !== did) {
      return { kind: 'already-vouched' };
    }

    const token = newToken();
    await this.db.insert(vouchTokens).values({
      tokenHash: await tokenHash(this.config.secret, token),
      emailHmac: addr,
      did,
      expiresAt: now + TOKEN_TTL_MS,
    });
    return { kind: 'token', token };
  }

  /**
   * Redeems `token` for `did`: the signed note. The same token for the same
   * `did` again answers the same note; a token for another `did`, unknown,
   * or expired before its first redeem is `gone`; an address that already
   * vouches another identity is `conflict`.
   */
  async redeem(token: string, did: string): Promise<RedeemResult> {
    const now = this.now();
    const hash = await tokenHash(this.config.secret, token);
    const [row] = await this.db.select().from(vouchTokens).where(eq(vouchTokens.tokenHash, hash));
    if (!row || row.did !== did) return { kind: 'gone' };
    if (row.note) return { kind: 'note', note: JSON.parse(row.note) as VouchNote };
    if (row.expiresAt <= now) return { kind: 'gone' };

    const [existing] = await this.db
      .select()
      .from(vouches)
      .where(eq(vouches.emailHmac, row.emailHmac));
    let note: VouchNote;
    if (existing) {
      if (existing.did !== did) return { kind: 'conflict' };
      note = JSON.parse(existing.note) as VouchNote;
    } else {
      const signed = await signNote(did, METHOD_EMAIL, Math.floor(now / 1000), this.config.key);
      await this.db
        .insert(vouches)
        .values({ emailHmac: row.emailHmac, did, note: JSON.stringify(signed), createdAt: now })
        .onConflictDoNothing();
      // Another redeem for the same address may have won the insert.
      const [winner] = await this.db
        .select()
        .from(vouches)
        .where(eq(vouches.emailHmac, row.emailHmac));
      if (!winner || winner.did !== did) return { kind: 'conflict' };
      note = JSON.parse(winner.note) as VouchNote;
    }

    const updated = await this.db
      .update(vouchTokens)
      .set({ note: JSON.stringify(note), redeemedAt: now })
      .where(and(eq(vouchTokens.tokenHash, hash), isNull(vouchTokens.note)))
      .returning({ note: vouchTokens.note });
    if (updated.length === 0) {
      // A parallel redeem of the same token stored its note first.
      const [again] = await this.db
        .select({ note: vouchTokens.note })
        .from(vouchTokens)
        .where(eq(vouchTokens.tokenHash, hash));
      if (again?.note) return { kind: 'note', note: JSON.parse(again.note) as VouchNote };
    }
    return { kind: 'note', note };
  }

  /**
   * Forgets `did`: its vouch (so the address may vouch another identity),
   * its tokens and its checks in progress. A note the store already keeps
   * stays there; this does not revoke it. Answers how many vouches it removed.
   */
  async remove(did: string): Promise<number> {
    const removed = await this.db
      .delete(vouches)
      .where(eq(vouches.did, did))
      .returning({ emailHmac: vouches.emailHmac });
    await this.db.delete(vouchTokens).where(eq(vouchTokens.did, did));
    await this.db.delete(vouchChecks).where(eq(vouchChecks.did, did));
    return removed.length;
  }

  /** Deletes expired checks, expired unredeemed tokens and stale send counters. */
  async purgeExpired(): Promise<void> {
    const now = this.now();
    await this.db.delete(vouchChecks).where(lt(vouchChecks.expiresAt, now));
    await this.db
      .delete(vouchTokens)
      .where(and(lt(vouchTokens.expiresAt, now), isNull(vouchTokens.note)));
    await this.db.delete(vouchSends).where(lt(vouchSends.windowStart, now - HOUR_MS));
  }
}

/** Purges expired vouching rows (cron); skipped when vouching is not configured. */
export async function purgeVouching(env: Env): Promise<void> {
  let config: VouchConfig;
  try {
    config = await vouchConfig(env);
  } catch {
    return;
  }
  await new VouchService(env, config).purgeExpired();
}

/** Sends the code mail; a failure is logged without the address and never thrown. */
export async function sendCode(sender: EmailSender, to: string, code: string): Promise<void> {
  try {
    await sender.send(codeMessage(to, code));
  } catch (e) {
    console.error(
      JSON.stringify({ level: 'error', msg: 'vouch: sending the code failed', error: (e as Error).message }),
    );
  }
}
