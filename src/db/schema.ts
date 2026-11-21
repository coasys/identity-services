import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// Tables are added by the feature that owns them (see migrations/).

// ── Vouching ────────────────────────────────────────────────────────
//
// No table holds an email address. An address appears only as
// `email_hmac = hex(HMAC-SHA256(VOUCH_SECRET, lowercase(email)))`; codes and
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

// ── Hosting index ───────────────────────────────────────────────────
//
// Times are unix seconds.

/** One-use sign-in challenges, issued per device key (5-minute life). */
export const indexChallenges = sqliteTable('index_challenges', {
  challenge: text('challenge').primaryKey(), // b64url of 32 random bytes
  deviceKey: text('device_key').notNull(), // did:key the challenge was issued for
  expiresAt: integer('expires_at').notNull(),
  usedAt: integer('used_at'),
});

/** Operator sessions. Only the SHA-256 (hex) of the bearer token is stored. */
export const indexSessions = sqliteTable('index_sessions', {
  tokenHash: text('token_hash').primaryKey(),
  scid: text('scid').notNull(),
  deviceKey: text('device_key').notNull(),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  keyCheckedAt: integer('key_checked_at').notNull(),
});

/** Listings: one per executor device key. */
export const listings = sqliteTable(
  'listings',
  {
    id: text('id').primaryKey(), // "l_" + 16 random bytes hex
    deviceKey: text('device_key').notNull().unique(),
    operatorDid: text('operator_did').notNull(),
    draft: text('draft').notNull(), // JSON ListingDraft
    facts: text('facts'), // JSON HostFacts from the last good check
    state: text('state', {
      enum: ['listed', 'unreachable', 'delisted', 'withdrawn'],
    }).notNull(),
    reason: text('reason'),
    failCount: integer('fail_count').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastOkAt: integer('last_ok_at'),
    lastCheckAt: integer('last_check_at'),
    keyCheckedAt: integer('key_checked_at'),
  },
  (t) => [
    index('listings_state').on(t.state),
    index('listings_operator').on(t.operatorDid),
  ],
);

/** Audit trail: every listing state change. */
export const listingEvents = sqliteTable('listing_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  listingId: text('listing_id').notNull(),
  at: integer('at').notNull(),
  fromState: text('from_state'),
  toState: text('to_state').notNull(),
  reason: text('reason'),
});
