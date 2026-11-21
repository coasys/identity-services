export interface Env {
  DB: D1Database;
  ENVIRONMENT: string; // 'development' | 'staging' | 'production'
  // Vouching: see README.md "Vouching"
  VOUCH_SIGNING_KEY?: string; // secret: 64 hex chars, the Ed25519 seed of the vouching key
  VOUCH_SECRET?: string; // secret: HMAC key for addresses, codes and tokens (>= 32 chars)
  VOUCH_STORE_CREDENTIAL?: string; // secret: bearer the identity store sends to /api/vouch/redeem
  VOUCH_STORE_CREDENTIAL_PREVIOUS?: string; // secret, optional: the old store bearer, still accepted while a rotation is under way
  VOUCH_ADMIN_TOKEN?: string; // secret, optional: bearer an operator sends to DELETE /api/vouch/{did}
  VOUCH_START_DELAY_MS?: string; // fixed answer time of email/start (default 1500)
  // Hosting index: see README.md "Hosting index"
  INDEX_SIGNING_KEY?: string; // secret: base64url 32-byte Ed25519 seed; its did:key is the sign-in audience
  STORE_URL?: string; // shared store base URL, e.g. https://store.coasys.org
  STORE_HEAD_KEYS?: string; // comma-separated multikeys the store's heads are signed with
  INDEX_APP_ORIGINS?: string; // comma-separated origins allowed CORS on /v1/index/hosts
  CLOSED_BETA_FREE?: string; // 'false' turns off the free-access listing rule; anything else = on
  INDEX_ALLOWLIST?: string; // 'staging' selects allowlist.staging.ts (default: production list)
  CONNECT_REGISTRY?: string; // 'staging' selects connect/registry.staging.ts (default: production registry)
  // Outgoing mail: see lib/email-sender.ts
  EMAIL_SENDER?: string; // 'http' | 'allowlist' | 'log'
  EMAIL_API_URL?: string;
  EMAIL_API_KEY?: string; // secret
  EMAIL_FROM?: string;
  EMAIL_ALLOWLIST?: string; // staging: comma-separated addresses and @domains
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    correlationId: string;
  };
};
