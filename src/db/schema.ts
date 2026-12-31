import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// Tables are added by the feature that owns them (see migrations/).

// ── Vouching ────────────────────────────────────────────────────────
//
// No table holds an email address. An address appears only as
// `email_hmac = hex(HMAC-SHA256(VOUCH_SECRET, canonicalEmail(email)))`; codes and
// tokens appear only as keyed hashes. Times are unix milliseconds.

/** An email check in progress: the code sent to an address for an identity. */
export const vouchChecks = sqliteTable(
  'vouch_checks',
  {
    emailHmac: text('email_hmac').notNull(),
    did: text('did').notNull(),
    codeHash: text('code_hash').notNull(),
    tries: integer('tries').notNull().default(0),
    expiresAt: integer('expires_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.emailHmac, t.did] })],
);

/** How many codes an address was sent in the current hour (mail-bombing cap). */
export const vouchSends = sqliteTable('vouch_sends', {
  emailHmac: text('email_hmac').primaryKey(),
  windowStart: integer('window_start').notNull(),
  count: integer('count').notNull().default(0),
});

/** How many wrong codes an address got in the current 24 hours, across all its codes (guessing cap). */
export const vouchWrongCodes = sqliteTable('vouch_wrong_codes', {
  emailHmac: text('email_hmac').primaryKey(),
  windowStart: integer('window_start').notNull(),
  count: integer('count').notNull().default(0),
});

/** A one-use token issued for a right code; `note` is set once redeemed. */
export const vouchTokens = sqliteTable(
  'vouch_tokens',
  {
    tokenHash: text('token_hash').primaryKey(),
    emailHmac: text('email_hmac').notNull(),
    did: text('did').notNull(),
    expiresAt: integer('expires_at').notNull(),
    note: text('note'), // JSON VouchNote, once redeemed
    redeemedAt: integer('redeemed_at'),
  },
  (t) => [index('vouch_tokens_did_idx').on(t.did)],
);

/** Which identity an address vouches: at most one per address. */
export const vouches = sqliteTable(
  'vouches',
  {
    emailHmac: text('email_hmac').primaryKey(),
    did: text('did').notNull(),
    note: text('note').notNull(), // JSON VouchNote
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('vouches_did_idx').on(t.did)],
);

// ── Captcha ─────────────────────────────────────────────────────────

/** Captcha tokens already used, by SHA-256: each one sends at most one mail. */
export const captchaSpent = sqliteTable('captcha_spent', {
  tokenHash: text('token_hash').primaryKey(),
  expiresAt: integer('expires_at').notNull(),
});

// ── Unyt joining ────────────────────────────────────────────────────

/**
 * An agent key of an identity (no address): reserved before the join, then its session, then its
 * provision. Every row of a `did` counts toward MAX_AGENTS_PER_IDENTITY.
 */
export const unytAgents = sqliteTable(
  'unyt_agents',
  {
    agentKey: text('agent_key').primaryKey(),
    did: text('did').notNull(),
    session: text('session'), // the joining service's session, once its join answered
    provision: text('provision'), // JSON JoiningProof, the route's answer, once provisioned
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('unyt_agents_did_idx').on(t.did)],
);
