# identity-services

The public HTTP services of the Coasys identity stack, as one Cloudflare Worker (Hono, D1, Drizzle).

| Environment | URL |
|---|---|
| Production | `https://api.coasys.app` |
| Staging | `https://api-staging.coasys.app` |

Contents: email check and vouching (`/api/vouch`) and the hosting index (`/v1/index`). Planned, added route by route: the Connect app registry, later account records.

Not in scope: user accounts on executors, billing, executor provisioning.

## Commands

```sh
pnpm install
pnpm dev                 # wrangler dev on http://localhost:8787
pnpm lint                # oxlint
pnpm typecheck           # tsc --noEmit
pnpm test                # vitest in workerd (Workers pool), local D1
pnpm db:generate         # drizzle-kit: SQL migration from src/db/schema.ts
pnpm db:migrate:local    # apply migrations to the local D1
pnpm deploy:staging      # wrangler deploy --env staging
pnpm deploy:production   # wrangler deploy --env production
```

The API description is at `/openapi.json`, the reference page at `/docs`, health at `/health`.

## Layout

```
src/index.ts              app: middleware, routes, OpenAPI document
src/openapi.ts            OpenAPIHono factory (validation errors in the error shape), shared schemas
src/env.ts                Worker bindings, vars and secrets
src/db/                   getDb and the Drizzle schema
src/vouch/                vouching: routes, service, signed notes, tests, Rust test vectors
src/hosting-index/        hosting index: sign-in, listings, health checks, allow list, tests, fixtures
src/lib/errors.ts         AppError and its subclasses
src/lib/email-sender.ts   mail senders (http, allowlist, log)
src/middleware/           error handler, request logger, rate limiter
src/test-setup.ts         applies migrations/ to the test D1
migrations/               D1 SQL migrations (drizzle-kit output)
wrangler.toml             one Worker, envs staging and production
.github/workflows/        ci.yml, deploy.yml (staging from main, production by v* tag)
infra/scripts/smoke.sh    post-deploy smoke test
docs/runbook.md           deploys, rollback, secrets, rotations
```

## Vouching

An email check that vouches one identity per address. The identity store admits a log that carries a vouching note. Routes under `/api/vouch` (the paths WE custody and ad4m call):

- `POST /email/start {email, did}` always answers `202 {}` after the same fixed delay (`VOUCH_START_DELAY_MS`, default 1500), for known and unknown addresses alike. It mails a 6-digit code, valid 30 minutes; a new start replaces the code and resets the tries. Each address gets 5 mails an hour (more answer 202 and send nothing). `/email/*` is limited to 20 requests a minute per IP.
- `POST /email/verify {email, did, code}` answers one of:
  - `200 {token}`: one-use, valid 30 minutes.
  - `400 {error:"code", triesLeft}`: a wrong code.
  - `429 {error:"tries"}`: the fifth wrong code; start again.
  - `410 {error:"expired"}`: no code in progress, or it expired.
  - `409 {error:"already-vouched"}`: the address vouches another DID (checked only after a right code).
- `GET /key` answers `{keyId: "did:key:" + publicKeyMultibase, publicKeyMultibase}`. The store lists that key in `VOUCH_KEYS`.
- `POST /redeem {token, did}` takes `Authorization: Bearer VOUCH_STORE_CREDENTIAL` (or `VOUCH_STORE_CREDENTIAL_PREVIOUS` during a rotation):
  - `200 VouchNote`. The same token and DID again answer the same note, even after expiry; so does a new token for the same address and DID.
  - `409 {error:"already-vouched"}`, `410 {error:"gone"}` (unknown, expired, spent, or issued for another DID), `401` (any other bearer).
- `DELETE /{did}` takes the store credential or `VOUCH_ADMIN_TOKEN` and answers `{removed}`. It frees the address to vouch again; notes the store already keeps are not revoked.
- **Notes** are byte-compatible with `ad4m_identity_core::sign_note`/`verify_note`: `{did, method:"email", time (unix s), voucher:"did:key:z6Mk…", sig}`, with `sig` = `z` + base58btc(Ed25519(JCS(note without sig + {"domain":"coasys:vouch"}))). `src/vouch/note.test.ts` checks this against notes printed by the Rust core (`src/vouch/test-vectors.ts`).
- **Tables** (`src/db/schema.ts`, `migrations/0000_vouching.sql`) hold no address, code or token: `vouches` (`email_hmac` → did, note), `vouch_checks` (code HMAC, tries, expiry), `vouch_tokens` (token HMAC, expiry, note), `vouch_sends` (hourly mail counter). `email_hmac` = HMAC-SHA256(`VOUCH_SECRET`, trim+lowercase(email)). An hourly cron trigger (`scheduled` in `src/index.ts`) purges expired rows.
- **Mail:** `EMAIL_SENDER` = `http` (`POST EMAIL_API_URL {from, to:[…], subject, text}`, Bearer `EMAIL_API_KEY`), `allowlist` (http, only to `EMAIL_ALLOWLIST` addresses or `@domains`; others are dropped silently) or `log` (dev and test: the mail, code included, goes to the log). With `EMAIL_SENDER` unset, `email/start` answers `503`.
- **Config:** secrets `VOUCH_SIGNING_KEY` (64-hex Ed25519 seed), `VOUCH_SECRET` (at least 32 characters, **never rotate**), `VOUCH_STORE_CREDENTIAL`, `EMAIL_API_KEY`; optional `VOUCH_STORE_CREDENTIAL_PREVIOUS`, `VOUCH_ADMIN_TOKEN`; var `VOUCH_START_DELAY_MS`. If a required vouch value is missing or bad, every vouch route answers `503 {error:"vouch-unavailable"}`. `wrangler.toml` `[vars]` holds dev values only; its `VOUCH_SIGNING_KEY` is the identity store's public TEST key, which the smoke test refuses. `.dev.vars.example` lists the local overrides.

## Hosting index

Operators of executors list a host here; apps read the host list. Routes under `/v1/index` (the paths ad4m's `hosting/index_client.rs` and WE's host list call):

- `GET /info` answers the index's did:key (the sign-in audience), its version and whether free access is on.
- `POST /challenge` issues a one-use challenge (5 minutes) for a device key. `POST /session` takes the challenge and a statement signed by that device key, checks it against the identity in the shared store (`STORE_URL`, heads signed by `STORE_HEAD_KEYS`) and the allow list, and answers a bearer token (1 hour; only its SHA-256 is stored). `DELETE /session` ends it. `GET /me` shows the session and listing.
- `PUT /listing` publishes or updates the operator's listing; `DELETE /listing` withdraws it. The index fetches the host's public facts before it lists it; only public HTTPS addresses are accepted.
- `GET /hosts`, `GET /hosts/{listingId}`, `GET /lookup` are the public host list. They send CORS headers only for `INDEX_APP_ORIGINS`. `GET /health` is the index's own status.
- **Allow list:** `src/hosting-index/allowlist.ts` (production) and `allowlist.staging.ts` (used when `INDEX_ALLOWLIST=staging`) name the operators that may list. Only a reviewed commit changes them: `.github/CODEOWNERS` needs a code owner's review, and CI runs `src/hosting-index/allowlist.test.ts` on its own. It starts empty.
- **Health:** the hourly cron trigger (`scheduled` in `src/index.ts`) checks each listed host. A host that fails 3 checks in a row becomes `unreachable`; after 7 days unreachable it is `delisted`; every state change is a row in `listing_events`.
- **Tables** (`src/db/schema.ts`, `migrations/0001_hosting_index.sql`): `index_challenges`, `index_sessions`, `listings` (one per executor device key), `listing_events`.
- **Config:** secret `INDEX_SIGNING_KEY` (base64url 32-byte Ed25519 seed; **changing it changes the audience of every sign-in**); vars `STORE_URL`, `STORE_HEAD_KEYS`, `INDEX_APP_ORIGINS` (`https://staging.coasys.app` on staging, `https://coasys.app` in production), `CLOSED_BETA_FREE` (default on), `INDEX_ALLOWLIST`. If `INDEX_SIGNING_KEY` is missing, the index answers `503 index-not-configured`. The dev seed in `wrangler.toml` is public (base64url of the bytes 0..31): never deploy it.

## Connect app registry

Tells the Connect frame and executors which origins may ask a person to connect (identity slice 4.A). Code: `src/connect/`.

- `GET /v1/connect/apps/{appId}` answers `{appId, name, origins, firstParty}` or `404`. It is public: CORS `*`, `Cache-Control: public, max-age=300`. The `404` is not cacheable.
- The content is a code-owned data file: `registry.ts` (production: `coasys-app` at `https://coasys.app`) and `registry.staging.ts` (`https://staging.coasys.app`), selected by `CONNECT_REGISTRY=staging`. Nothing writes to it at run time, so there is no table.
- `registry-check.ts` `validateRegistry` runs in CI as its own step: exact `https://host[:port]` origins, no wildcard, path or trailing slash, unique app ids, each origin in one app. `.github/CODEOWNERS` requires a code-owner review for `registry*.ts`.
- The phone shell is not listed: Capacitor serves it from `https://localhost`, which every Capacitor app shares, so it is never first party by origin.

## Deploying

Staging deploys on every push to `main`; production deploys on a pushed tag `v*`. Each deploy runs CI, applies D1 migrations, deploys and smoke-tests (`.github/workflows/deploy.yml`). The same workflow rolls back by hand. First setup, secrets, rollback and rotations are in `docs/runbook.md`.

Before the first deploy, create each D1 database (`wrangler d1 create ...`) and replace the `REPLACE_WITH_*` placeholders in `wrangler.toml` (the deploy refuses while any remain for its environment). Secrets are set with `wrangler secret put <NAME> --env <env>`; none are stored in the repo.
