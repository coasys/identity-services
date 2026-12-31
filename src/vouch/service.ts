/**
 * The vouching service (identity slice 3.C, decisions 23.1 and 23.2).
 *
 * An email check proves that a person reads an address; the platform then
 * vouches for one identity per address with a signed note the identity store
 * keeps beside the log:
 *
 *   start(email, did)        → a 6-digit code to the address, valid 30 minutes
 *   verify(email, did, code) → a one-use token, valid 30 minutes (5 tries per code, 20 wrong codes
 *                              per address in 24 hours)
 *   redeem(token, did)       → the signed VouchNote (the store calls this)
 *
 * Privacy: no row holds an address. An address is only ever stored as
 * `hex(HMAC-SHA256(VOUCH_SECRET, canonicalEmail(email)))`, so the aliases of one
 * mailbox share one row; codes and tokens only as keyed hashes under the same secret.
 */
import { canonicalEmail } from './canonical-email';
import { codeMessage } from './code-mail';
import { and, eq, gt, lt, isNull, sql } from 'drizzle-orm';
import { getDb } from '../db';
import { vouchChecks, vouchSends, vouchTokens, vouchWrongCodes, vouches } from '../db/schema';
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
/** Wrong codes allowed per address in 24 hours, across all its codes and identities: a new start resets
 * a code's tries, so without it the send cap alone allows 5 × 5 guesses an hour, every hour (about 20 % a
 * year for a 6-digit code). With it a guesser gets at most 20 × 365 / 10^6 ≈ 0.73 % a year (NIST SP 800-63B
 * §5.2.2 asks for at most 100 failed attempts). The last one, and every verify past it, answers `tries`;
 * `start` still sends. A person who mistypes a few times never comes near it. */
export const MAX_WRONG_CODES_PER_DAY = 20;
/** Codes sent to one address per hour; past it `start` still answers 202 and sends nothing. */
export const MAX_SENDS_PER_HOUR = 5;
/** Codes sent in total per hour unless `VOUCH_MAX_SENDS_PER_HOUR` sets another: it bounds what the
 * mail account pays for when many addresses are asked for. Past it `start` answers as above. */
export const DEFAULT_MAX_SENDS_TOTAL_PER_HOUR = 100;
/** The `vouch_sends` row that counts every send; an address's row key is a hex HMAC, never this. */
const ALL_SENDS = 'all';
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** `email/start` answers after this delay unless `VOUCH_START_DELAY_MS` sets another. */
export const DEFAULT_START_DELAY_MS = 1500;

/** The seed of the identity store's public TEST vouching key (src/vouch/test-vectors.ts). Never deployed. */
export const PUBLIC_TEST_SIGNING_SEED = '983db3eb86f708cc0c497c47fefa7e12ff3b0a3cebb63cda9f732884e55ae095';
/** The `ENVIRONMENT` values (wrangler.toml) where the test key and the log mail sender are allowed. */
const LOCAL_ENVIRONMENTS = ['development', 'dev'];

/** A number from an env var: unset, empty or blank is the default, never 0. */
export function envNumber(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  return Number(value);
}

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
  // Fail closed: a deployed environment never signs with the public test key or logs codes.
  const environment = env.ENVIRONMENT;
  if (env.VOUCH_SIGNING_KEY!.trim().toLowerCase() === PUBLIC_TEST_SIGNING_SEED && environment !== 'development') {
    throw new VouchUnavailableError('VOUCH_SIGNING_KEY is the public test key; it is allowed only in development');
  }
  if (env.EMAIL_SENDER === 'log' && !LOCAL_ENVIRONMENTS.includes(environment)) {
    throw new VouchUnavailableError('EMAIL_SENDER=log is not allowed on staging or production');
  }
  let key: VouchingKey;
  try {
    key = await cachedKey(env.VOUCH_SIGNING_KEY!);
  } catch (e) {
    throw new VouchUnavailableError((e as Error).message);
  }
  const delay = envNumber(env.VOUCH_START_DELAY_MS, DEFAULT_START_DELAY_MS);
  const total = envNumber(env.VOUCH_MAX_SENDS_PER_HOUR, DEFAULT_MAX_SENDS_TOTAL_PER_HOUR);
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

    // The total first: a send that the total cap refuses must not use up the address's own sends.
    const all = await this.countSend(ALL_SENDS, now);
    const total = all.count;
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
    if ((await this.countSend(addr, now)).count > MAX_SENDS_PER_HOUR) {
      // Refused by the address's cap: this send goes out no mail, so it gives its place in the total back.
      await this.db
        .update(vouchSends)
        .set({ count: sql`${vouchSends.count} - 1` })
        .where(
          and(
            eq(vouchSends.emailHmac, ALL_SENDS),
            eq(vouchSends.windowStart, all.windowStart),
            gt(vouchSends.count, 0),
          ),
        );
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
  private async countSend(key: string, now: number): Promise<{ count: number; windowStart: number }> {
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
      .returning({ count: vouchSends.count, windowStart: vouchSends.windowStart });
    return sends ?? { count: Number.POSITIVE_INFINITY, windowStart: now };
  }

  /** Counts one wrong code in the 24-hour window of the address `addr` and answers the count in the
   * window, this one included; in one statement, as `countSend`. */
  private async countWrongCode(addr: string, now: number): Promise<{ count: number; windowStart: number }> {
    const [wrong] = await this.db
      .insert(vouchWrongCodes)
      .values({ emailHmac: addr, windowStart: now, count: 1 })
      .onConflictDoUpdate({
        target: vouchWrongCodes.emailHmac,
        set: {
          count: sql`CASE WHEN ${vouchWrongCodes.windowStart} <= ${now - DAY_MS} THEN 1 ELSE ${vouchWrongCodes.count} + 1 END`,
          windowStart: sql`CASE WHEN ${vouchWrongCodes.windowStart} <= ${now - DAY_MS} THEN ${now} ELSE ${vouchWrongCodes.windowStart} END`,
        },
      })
      .returning({ count: vouchWrongCodes.count, windowStart: vouchWrongCodes.windowStart });
    return wrong ?? { count: Number.POSITIVE_INFINITY, windowStart: now };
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
    // A claim names the check that was read (its code hash and expiry), so a newer code that `start`
    // wrote since is never deleted, and only one of two parallel verifies can claim a check.
    const claim = () =>
      this.db
        .delete(vouchChecks)
        .where(
          and(where, eq(vouchChecks.codeHash, check.codeHash), eq(vouchChecks.expiresAt, check.expiresAt)),
        )
        .returning({ did: vouchChecks.did });
    if (check.expiresAt <= now) {
      await claim();
      return { kind: 'expired' };
    }

    // The address's cap across codes: count this code as wrong before comparing, in one statement, so
    // parallel guesses over several checks cannot pass it; a right code gives its place back below.
    const wrong = await this.countWrongCode(addr, now);
    if (wrong.count > MAX_WRONG_CODES_PER_DAY) return { kind: 'tries' };

    const hash = await codeHash(this.config.secret, addr, did, code.trim());
    if (!sameHex(hash, check.codeHash)) {
      const triesLeft = Math.min(MAX_TRIES - check.tries, MAX_WRONG_CODES_PER_DAY - wrong.count);
      return triesLeft > 0 ? { kind: 'code', triesLeft } : { kind: 'tries' };
    }
    await this.db
      .update(vouchWrongCodes)
      .set({ count: sql`${vouchWrongCodes.count} - 1` })
      .where(
        and(
          eq(vouchWrongCodes.emailHmac, addr),
          eq(vouchWrongCodes.windowStart, wrong.windowStart),
          gt(vouchWrongCodes.count, 0),
        ),
      );

    // The code is spent once right: only the verify that deletes the check gets a token.
    if ((await claim()).length === 0) return { kind: 'expired' };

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
    if (row.note) {
      const stored = JSON.parse(row.note) as VouchNote;
      if (stored.voucher === this.config.key.did) return { kind: 'note', note: stored };
      return this.resign(hash, row.emailHmac, did, stored);
    }
    if (row.expiresAt <= now) return { kind: 'gone' };

    const [existing] = await this.db
      .select()
      .from(vouches)
      .where(eq(vouches.emailHmac, row.emailHmac));
    let note: VouchNote;
    // The note of the vouch this call wrote, to undo it if the token is gone by the end.
    let insertedNote: string | null = null;
    if (existing) {
      if (existing.did !== did) return { kind: 'conflict' };
      note = JSON.parse(existing.note) as VouchNote;
      // After a key rotation the stored note names the old key: sign it again with the current one.
      if (note.voucher !== this.config.key.did) {
        note = await signNote(did, METHOD_EMAIL, note.time, this.config.key);
        await this.db
          .update(vouches)
          .set({ note: JSON.stringify(note) })
          .where(and(eq(vouches.emailHmac, row.emailHmac), eq(vouches.did, did)));
      }
    } else {
      const signed = await signNote(did, METHOD_EMAIL, Math.floor(now / 1000), this.config.key);
      insertedNote = JSON.stringify(signed);
      const inserted = await this.db
        .insert(vouches)
        .values({ emailHmac: row.emailHmac, did, note: insertedNote, createdAt: now })
        .onConflictDoNothing()
        .returning({ did: vouches.did });
      if (inserted.length === 0) insertedNote = null;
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
      if (!again) {
        // `remove` deleted the token after it was read: the identity must not own the address.
        if (insertedNote !== null) {
          await this.db
            .delete(vouches)
            .where(
              and(eq(vouches.emailHmac, row.emailHmac), eq(vouches.did, did), eq(vouches.note, insertedNote)),
            );
        }
        return { kind: 'gone' };
      }
    }
    return { kind: 'note', note };
  }

  /**
   * A repeated redeem after a key rotation: the stored note names the old key. Signs the same
   * claim again with the current key, stores it in the token row and in the vouch row, answers it.
   */
  private async resign(
    hash: string,
    addr: string,
    did: string,
    stored: VouchNote,
  ): Promise<RedeemResult> {
    const [vouch] = await this.db.select().from(vouches).where(eq(vouches.emailHmac, addr));
    if (!vouch || vouch.did !== did) return { kind: 'gone' };
    const current = JSON.parse(vouch.note) as VouchNote;
    let note = current;
    if (current.voucher !== this.config.key.did) {
      note = await signNote(did, METHOD_EMAIL, stored.time, this.config.key);
      await this.db
        .update(vouches)
        .set({ note: JSON.stringify(note) })
        .where(and(eq(vouches.emailHmac, addr), eq(vouches.did, did), eq(vouches.note, vouch.note)));
      // A parallel redeem may have signed first: answer what is stored now.
      const [latest] = await this.db.select().from(vouches).where(eq(vouches.emailHmac, addr));
      if (!latest || latest.did !== did) return { kind: 'gone' };
      note = JSON.parse(latest.note) as VouchNote;
    }
    await this.db
      .update(vouchTokens)
      .set({ note: JSON.stringify(note) })
      .where(eq(vouchTokens.tokenHash, hash));
    return { kind: 'note', note };
  }

  /**
   * Forgets `did`: its vouch (so the address may vouch another identity),
   * its tokens and its checks in progress. A note the store already keeps
   * stays there; this does not revoke it. Answers how many vouches it removed.
   */
  async remove(did: string): Promise<number> {
    // One batch: D1 runs it as one transaction, so a redeem never sees half of the removal.
    const [removed] = await this.db.batch([
      this.db.delete(vouches).where(eq(vouches.did, did)).returning({ emailHmac: vouches.emailHmac }),
      this.db.delete(vouchTokens).where(eq(vouchTokens.did, did)),
      this.db.delete(vouchChecks).where(eq(vouchChecks.did, did)),
    ]);
    return removed.length;
  }

  /** Deletes expired checks, expired unredeemed tokens and stale send and wrong-code counters. */
  async purgeExpired(): Promise<void> {
    const now = this.now();
    await this.db.delete(vouchChecks).where(lt(vouchChecks.expiresAt, now));
    await this.db
      .delete(vouchTokens)
      .where(and(lt(vouchTokens.expiresAt, now), isNull(vouchTokens.note)));
    await this.db.delete(vouchSends).where(lt(vouchSends.windowStart, now - HOUR_MS));
    await this.db.delete(vouchWrongCodes).where(lt(vouchWrongCodes.windowStart, now - DAY_MS));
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
