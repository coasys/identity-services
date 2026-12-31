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
  VOUCH_MAX_SENDS_PER_HOUR?: string; // codes mailed in total per hour, all addresses together (default 100)
  // Outgoing mail: see lib/email-sender.ts
  EMAIL_SENDER?: string; // 'http' | 'allowlist' | 'log'
  EMAIL_API_URL?: string;
  EMAIL_API_KEY?: string; // secret
  EMAIL_API_STYLE?: string; // 'json' (default) | 'mailgun'
  EMAIL_FROM?: string;
  EMAIL_ALLOWLIST?: string; // a closed test (EMAIL_SENDER=allowlist): comma-separated addresses and @domains, a Worker secret
  // Captcha before email/start: see captcha/provider.ts
  CAPTCHA?: string; // 'turnstile' | 'off' | 'local' (off and local: development with EMAIL_SENDER=log only); no default
  LOCAL_CAPTCHA_SECRET?: string; // secret, optional: HMAC key of CAPTCHA=local tokens (>= 32 chars); else VOUCH_SECRET
  TURNSTILE_SITE_KEY?: string; // public
  TURNSTILE_SECRET_KEY?: string; // secret
  CAPTCHA_PAGE_ORIGIN?: string; // the widget page's own origin, e.g. https://check.coasys.id
  CAPTCHA_SITE_ORIGINS?: string; // comma-separated origins that may frame it, e.g. https://coasys.id
  CORS_ORIGINS?: string; // comma-separated exact https origins that may read /api/vouch/* from a browser; unset: none
  // The Coasys membrane: see middleware/membrane.ts
  STORE_KEYS?: string; // comma-separated multikeys of the universe's identity store (seed `identityStore.keys`); empty: every membrane fails
  // Unyt joining: see README.md "Unyt joining"
  JOINING_SERVICE_URL?: string; // base URL of the Holo joining service (with or without /v1)
  JOINING_SERVICE_PARTNER_ID?: string; // our partner id at the joining service
  JOINING_SERVICE_API_KEY?: string; // secret: sent as X-Partner-Api-Key
  MAX_AGENTS_PER_IDENTITY?: string; // provisioned agent keys per identity (default 3)
  // Unyt joining by our own signer (dev; staging when it has one; never production): see README.md "Unyt joining" and src/unyt/self.ts
  JOINING_MODE?: string; // 'service' (default) | 'self'; 'self' is refused unless ENVIRONMENT is 'dev', 'staging' or 'development'
  UNYT_SIGNER_KEY?: string; // secret: 64 hex chars, the Ed25519 seed of the dev network's joining signer
  UNYT_SIGNER?: string; // public: the signer's agent key (uhCAk…), the one the ad4m dev seed trusts
  UNYT_DNA_HASH?: string; // public: the alliance DNA hash for the network seed, progenitor and signer below (uhC0k…)
  UNYT_NETWORK_SEED?: string; // public: the network seed of the dev network
  UNYT_PROGENITOR?: string; // public: the progenitor's agent key (uhCAk…)
}

/** The pass of a checked membrane: the identity a request is for, and its device key. */
export interface MembranePass {
  did: string;
  key: string;
  exp: number;
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    correlationId: string;
    /** Set by `requireMembrane()` on the routes behind it. */
    membranePass: MembranePass;
  };
};
