# identity-services

The public HTTP services of the Coasys identity stack: one Cloudflare Worker (Hono, D1, Drizzle) at the repository root, and the coasys.id static site in `apps/identity-site/` (a pnpm workspace, two packages). The site came from coasys/we `apps/identity-site` (WE PR #543, commit 1c43b7910).

| Environment | URL |
|---|---|
| Production | `https://coasys.id/api/` |
| Staging | `https://staging.coasys.id/api/` |
| Development | `https://dev.coasys.id/api/` |

The Worker serves only the path `/api/*` of each host, and the captcha widget page on a host of its own (`check.coasys.id`, `staging-check.coasys.id`, `dev-check.coasys.id`). The rest of each host is the identity site (Cloudflare Pages, project `coasys-id`: `/`, `/create`, `/restore`, `/connect`, `/o`), and the DID context (`/ns/…`), which stays free. The split is by route: the Worker never serves a site page, and the site has no `/api` page. The site deploys with the Worker from the same commit (`.github/workflows/deploy.yml`) and is described in `apps/identity-site/README.md`.

Contents: email check and vouching (`/api/vouch`), and the Unyt (HoloFuel) joining proof of a vouched identity's agent key (`/api/unyt/join`), which replaces the hosting index (coasys/adam-executor-index).

Not in scope: user accounts on executors, billing, provisioning executors.

## Commands

```sh
pnpm install
cp .dev.vars.example .dev.vars   # sets CAPTCHA=off, which has no default
pnpm dev                 # wrangler dev on http://localhost:8787
pnpm lint                # oxlint
pnpm typecheck           # tsc --noEmit
pnpm test                # vitest in workerd (Workers pool), local D1
pnpm db:generate         # drizzle-kit: SQL migration from src/db/schema.ts
pnpm db:migrate:local    # apply migrations to the local D1
pnpm deploy:dev          # wrangler deploy --env dev
pnpm deploy:staging      # wrangler deploy --env staging
pnpm deploy:production   # wrangler deploy --env production
```

The site (`apps/identity-site`) has its own scripts; the Worker's are unchanged. Run `unset NODE_ENV` before `pnpm install` so dev dependencies install.

```sh
pnpm site:dev            # vite dev server (development environment)
pnpm site:build          # one build, COASYS_ENV (default staging), into apps/identity-site/dist
pnpm site:build:all      # development, staging, production and e2e builds into dist-<env>
pnpm site:typecheck      # tsc --noEmit
pnpm site:test           # vitest + happy-dom, and the build checks
pnpm site:e2e            # Playwright against the e2e build
pnpm copy:check          # forbidden phrases in the site's UI strings (docs/ui-copy.md)
pnpm copy:test           # the tests of that check (node --test)
pnpm ad4m:pin [commit]   # print, or move, the ad4m pin of the site (below)
```

### The ad4m pin

The site uses `@coasys/ad4m`, `@coasys/connect` and `@coasys/identity-wasm` from ad4m. They are one pin, in the root `package.json` under `pnpm.overrides`: three `https://pkg.pr.new/coasys/ad4m/<package>@<commit>` snapshot URLs on the same commit (now ad4m `0c8725c59eab`). The Worker uses `@coasys/identity-wasm` too, for the membrane check (`verifyMembrane`), under the same pin. To move it, for example to the commit where ad4m PR #1870 landed on `dev`: `pnpm ad4m:pin <full 40-character commit>`. That rewrites the three URLs, runs `pnpm install`, and writes the tarballs' sha512 into `pnpm-lock.yaml`. Commit `package.json` and the lockfile together.

The API description is at `/api/openapi.json` (JSON only; no page on this host loads a script), health at `/api/health`.

## Layout

```
src/index.ts              app: middleware, routes, OpenAPI document
src/openapi.ts            OpenAPIHono factory (validation errors in the error shape), shared schemas
src/env.ts                Worker bindings, vars and secrets
src/db/                   getDb and the Drizzle schema
src/vouch/                vouching: routes, service, signed notes, tests, Rust test vectors
src/unyt/                 Unyt joining: the route, the joining-service client, the dev signer, tests
src/captcha/              the captcha before email/start: config, providers (Turnstile, local), single use, widget page
src/lib/errors.ts         AppError and its subclasses
src/lib/email-sender.ts   mail senders (http, allowlist, log)
src/middleware/           error handler, request logger, rate limiter, membrane check
src/test-setup.ts         applies migrations/ to the test D1
apps/identity-site/       the coasys.id static site: its own package (Vite, happy-dom, Playwright), README.md inside
scripts/ad4m-pin.mjs      moves the three ad4m snapshot pins together
pnpm-workspace.yaml       packages: apps/*; the Worker is the root package
migrations/               D1 SQL migrations (drizzle-kit output)
wrangler.toml             one Worker, envs dev, staging and production
.github/workflows/        ci.yml (Worker and site), deploy.yml (Worker and site: staging from `staging`, production from `main`)
infra/scripts/smoke.sh    post-deploy smoke test
docs/captcha.md           the captcha: contract with the site, isolation, limits
docs/canonical-email.md   which addresses count as one mailbox
(coasys/ops)              deploys, rollback, secrets, rotations: https://github.com/coasys/ops/blob/main/deploy/identity-services.md
```

## Vouching

An email check that vouches one identity per address. The identity store admits a log that carries a vouching note. Routes under `/api/vouch` (the paths WE custody and ad4m call):

- `POST /email/start {email, did, captcha: {token, nonce}}` first checks the captcha token on the server (`docs/captcha.md`): `400 {error:"captcha-required"}`, `403 {error:"captcha-invalid"}` or `503 {error:"captcha-unavailable"}`, and no mail. These answers do not depend on the address. With a good token it always answers `202 {}` after the same fixed delay (`VOUCH_START_DELAY_MS`, default 1500), for known and unknown addresses alike. It mails a 6-digit code, valid 30 minutes; a new start replaces the code and resets the tries. Each mailbox gets 5 mails an hour, and all addresses together get `VOUCH_MAX_SENDS_PER_HOUR` (default 100), so the mail account pays for a bounded number; more answer 202 and send nothing. The first send refused by the total cap in an hour logs one `warn` line. `/email/*` is limited to 20 requests a minute per IP (counted in memory, by `CF-Connecting-IP`, else the first `X-Forwarded-For` entry: a proxy in front must set that header itself).
- `POST /email/verify {email, did, code}` answers one of:
  - `200 {token}`: one-use, valid 30 minutes.
  - `400 {error:"code", triesLeft}`: a wrong code.
  - `429 {error:"tries"}`: the fifth wrong code; start again.
  - `410 {error:"expired"}`: no code in progress, or it expired, or another request already used this code. A right code gives a token only once, also for parallel requests; a new start is never cancelled by a verify of the old code.
  - `409 {error:"already-vouched"}`: the address vouches another DID (checked only after a right code).
- **Safe configuration.** `vouchConfig` fails closed (`503 vouch-unavailable`): outside `ENVIRONMENT=development` it refuses the public test signing key, and on any environment except `development` and `dev` it refuses `EMAIL_SENDER=log`. A numeric var that is empty counts as unset (the default).
- **Send caps.** The total hourly cap is counted first. A send that it refuses does not use up the address's own 5 sends; a send that the address cap refuses gives its place in the total back.
- `GET /key` answers `{keyId: "did:key:" + publicKeyMultibase, publicKeyMultibase}`. The store lists that key in `VOUCH_KEYS`.
- `POST /redeem {token, did}` takes `Authorization: Bearer VOUCH_STORE_CREDENTIAL` (or `VOUCH_STORE_CREDENTIAL_PREVIOUS` during a rotation):
  - `200 VouchNote`. The same token and DID again answer the same note, even after expiry; so does a new token for the same address and DID. After a key rotation the stored note names the old key: the next redeem signs the same claim again with the current key, stores it (token and vouch) and answers it.
  - `409 {error:"already-vouched"}`, `410 {error:"gone"}` (unknown, expired, spent, or issued for another DID, or removed by `DELETE /{did}` while the redeem was running; that redeem keeps no mapping), `401` (any other bearer).
- `DELETE /{did}` takes the store credential or `VOUCH_ADMIN_TOKEN` and answers `{removed}`. It frees the address to vouch again; notes the store already keeps are not revoked.
- **Notes** are byte-compatible with `ad4m_identity_core::sign_note`/`verify_note`: `{did, method:"email", time (unix s), voucher:"did:key:z6Mk…", sig}`, with `sig` = `z` + base58btc(Ed25519(JCS(note without sig + {"domain":"coasys:vouch"}))). `src/vouch/note.test.ts` checks this against notes printed by the Rust core (`src/vouch/test-vectors.ts`).
- **Tables** (`src/db/schema.ts`, `migrations/0000_vouching.sql`) hold no address, code or token: `vouches` (`email_hmac` → did, note), `vouch_checks` (code HMAC, tries, expiry), `vouch_tokens` (token HMAC, expiry, note), `vouch_sends` (hourly mail counters: one per address, and the row `all` for every send), `captcha_spent` (SHA-256 of used captcha tokens). `email_hmac` = HMAC-SHA256(`VOUCH_SECRET`, canonicalEmail(email)): the aliases of one mailbox (`a.b+x@gmail.com`, `ab@googlemail.com`) share one key at providers known to have them, every other address is only trimmed and lowercased (`src/vouch/canonical-email.ts`). An hourly cron trigger (`scheduled` in `src/index.ts`) purges expired rows.
- **Mail:** `EMAIL_SENDER` = `http` (`POST EMAIL_API_URL {from, to:[…], subject, text}`, Bearer `EMAIL_API_KEY`), `allowlist` (http, only to `EMAIL_ALLOWLIST` addresses or `@domains`; others are dropped silently) or `log` (dev and test: the mail, code included, goes to the log). With `EMAIL_SENDER` unset, `email/start` answers `503`.
- **Captcha:** `CAPTCHA` = `turnstile`, `off` or `local`, no default; `LOCAL_CAPTCHA_SECRET` (secret, optional, at least 32 characters; `CAPTCHA=local` falls back to `VOUCH_SECRET`); `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` (secret), `CAPTCHA_PAGE_ORIGIN`, `CAPTCHA_SITE_ORIGINS`. Without a complete setting `email/start` answers `503`. `off`, `local` (a captcha served by the Worker itself, with no network, see docs/captcha.md) and the public test keys work only in development with `EMAIL_SENDER=log`.
- **Config:** secrets `VOUCH_SIGNING_KEY` (64-hex Ed25519 seed), `VOUCH_SECRET` (at least 32 characters, **never rotate**), `VOUCH_STORE_CREDENTIAL`, `EMAIL_API_KEY`; optional `VOUCH_STORE_CREDENTIAL_PREVIOUS`, `VOUCH_ADMIN_TOKEN`; vars `VOUCH_START_DELAY_MS`, `VOUCH_MAX_SENDS_PER_HOUR`. If a required vouch value is missing or bad, every vouch route answers `503 {error:"vouch-unavailable"}`. `wrangler.toml` `[vars]` holds dev values only; its `VOUCH_SIGNING_KEY` is the identity store's public TEST key, which the smoke test refuses. `.dev.vars.example` lists the local overrides.

## Unyt joining

`POST /api/unyt/join` gets the Unyt (HoloFuel) joining proof of an executor's agent key from the Holo joining service (github.com/Holo-Host/joining-service, delegated verification), for an identity whose address vouches it. It replaces `POST /hosts/:id/request-membrane-proof` of the hosting index. The ad4m executor calls it, server to server (no CORS).

```
POST /api/unyt/join
X-Coasys-Membrane: <membrane header>
Content-Type: application/json
{ "agentKey": "uhCAk…", "email": "person@example.com" }

200 { "membrane_proofs": {...}, "roles": {...}, "network_config": {...}, "linker_urls": [...] }
```

The answer has the keys the provision has (`membrane_proofs` always). Steps:

1. **Size.** A body over 16 KB answers `413 body-too-large` before anything reads it.
2. **Membrane.** The header carries a pass the identity store signed (`{did, key, exp}`) and this request signed by the pass's key (ad4m `ad4m-identity-core/src/membrane.rs`, checked by `@coasys/identity-wasm`'s `verifyMembrane`, the check of the link server and the bootstrap store gateway). `aud` is the request URL's host (with its port, if any), the body hash is over the raw body bytes. The pass must be signed by one of `STORE_KEYS`.
3. **Rate limit.** 20 requests an hour per identity (the pass's `did`), cached answers included; counted per isolate.
4. **Vouch.** A `vouches` row must bind the address (`email_hmac`, as vouching computes it: `canonicalEmail`, `VOUCH_SECRET`) to the pass's `did`.
5. **Cache.** An agent key already provisioned for this identity answers the kept provision, with no call to the joining service; a key held by another identity (in any state) answers `409 agent-already-joined`.
6. **Reservation and cap.** A new key gets its `unyt_agents` row (agent key, did; no session, no provision, no address) before any call to the joining service, in one statement that inserts only while the identity has fewer than `MAX_AGENTS_PER_IDENTITY` rows (default 3), so parallel requests cannot pass the cap. Every row of the identity counts: reserved, joined and provisioned. No row inserted means the cap (`409 agent-limit`), or the key's row already exists: another identity's is `409 agent-already-joined`, this identity's carries on from where it stands.
7. **Join.** `POST {JOINING_SERVICE_URL}/v1/join` with `X-Partner-Api-Key` and `{agent_key, claims: {email}, delegated_verification: {partner_id, verified_at: now, verification_method: "coasys_id_vouch", reference_id: did, attested_claims: {email}}}`. On `{status: "ready", session}` the session is stored in the row at once. A failed join deletes the row (while it has no session), so it uses up nothing; if the joining service answers `409 agent_already_joined` and a parallel request of this identity has stored a session or provision meanwhile, that one is used.
8. **Provision.** `GET …/v1/join/{session}/provision`. The provision (legacy `membrane_proofs`, or `roles.<role>.{membrane_proof, dna_modifiers}`, `network_config`, `linker_urls`) is kept in the row and answered. A failed provision keeps the row with its session: the next request for the key goes straight to the provision call, with no second join.

Errors are the Worker's `{error: {code, message}, correlationId}`:

| Status | `code` | When |
|---|---|---|
| 400 | `VALIDATION` | the body is not `{agentKey, email}` (`agentKey` a `uhCAk…` agent key) |
| 401 | `membrane-required` | no `X-Coasys-Membrane` header |
| 401 | `membrane-invalid` | the header fails the check; the message starts with the failed check (`audience`, `body`, `pass-signature`, `pass-expired`, …); also when `STORE_KEYS` is empty |
| 403 | `email-not-vouched` | no vouch binds this address to the pass's `did` |
| 409 | `agent-limit` | the identity has `MAX_AGENTS_PER_IDENTITY` keys (reserved, joined or provisioned) |
| 409 | `agent-already-joined` | the key is held by another identity, or the joining service has it (`409 agent_already_joined`) and we keep no session for it |
| 413 | `body-too-large` | the body has more than 16 KB |
| 429 | `RATE_LIMITED` | the rate limit (`Retry-After` set) |
| 502 | `joining-failed` | the joining service refused or failed: its code and HTTP status are in the message (never its own message text) |
| 503 | `joining-unconfigured` | `JOINING_SERVICE_URL`, `JOINING_SERVICE_PARTNER_ID` or `JOINING_SERVICE_API_KEY` is missing (the message names which), `VOUCH_SECRET` is unusable, or `MAX_AGENTS_PER_IDENTITY` is not a whole number |

The address goes to the joining service and nowhere else: it is never stored, logged or put in an error.

- **Config:** vars per env `STORE_KEYS` (comma-separated multikeys, the universe seed's `identityStore.keys` in ad4m `seeds/`: dev and staging are set; production's seed has no key yet, so production refuses every membrane until it is filled), `JOINING_SERVICE_URL` (base URL, with or without `/v1`), `JOINING_SERVICE_PARTNER_ID`, `MAX_AGENTS_PER_IDENTITY`; secret `JOINING_SERVICE_API_KEY` (`wrangler secret put JOINING_SERVICE_API_KEY --env <env>`). `JOINING_SERVICE_URL` and `JOINING_SERVICE_PARTNER_ID` are empty in every env of `wrangler.toml` until the partner account exists: the route answers `503` until then.
- **A universe's own signer (`JOINING_MODE=self`; set in `[env.dev]` only, allowed in dev and staging):** the ad4m development seed trusts the key of a private Unyt network (`unytTrustedSigners`), not Unyt's joining service, so dev signs the proof itself (`src/unyt/self.ts`): the membrane proof of `rust-executor/src/unyt_join.rs` (`make_proof`), `roles.alliance` with the network seed, the progenitor and the signer as DNA modifiers, and no `network_config` (the seed has the URLs). The membrane, the vouch and the agent cap are the same as with the joining service; only the upstream step differs, and nothing is sent to a third party. The row of an agent key only holds its place under the cap and keeps no proof: the proof is signed again at each request, so a new `UNYT_DNA_HASH` or a change of the mode never brings an old proof back (a proof kept from the joining service is not answered in this mode, and a row that only held a place is joined through the service when the mode is off). Vars (public): `JOINING_MODE = "self"`, `UNYT_SIGNER` (the agent key the seed trusts), `UNYT_DNA_HASH`, `UNYT_NETWORK_SEED`, `UNYT_PROGENITOR`; secret `UNYT_SIGNER_KEY` (64 hex characters, the Ed25519 seed of `UNYT_SIGNER`; the dev Worker runs on the dev host (`wrangler dev --env dev --local`, coasys/ops `deploy/dev-services-dev-host.md`), so there the key is one line `UNYT_SIGNER_KEY=<64 hex>` in its `dev.vars`, written by a root command that reads the key file inside the script; a Worker deployed to Cloudflare takes `wrangler secret put UNYT_SIGNER_KEY --env <env>`; it is never in git). A key that does not belong to `UNYT_SIGNER` is refused at the first join (`503 joining-unconfigured`, no value in the message). Production answers `503 joining-mode-refused` to `JOINING_MODE=self` before any row is read (production joins Unyt's MainNet through the joining service). Staging may use the mode, but `[env.staging]` sets nothing for it: staging runs on Unyt's network today, and its own signer needs steps that only a person can do (a new signer key made by a person and set with `wrangler secret put UNYT_SIGNER_KEY --env staging`; a network seed and a progenitor of its own; `UNYT_DNA_HASH` for them from `ad4m unyt testnet-provision`; bootstrap, relay and auth URLs; and a staging seed in ad4m that trusts the new signer in `unytTrustedSigners`). `UNYT_DNA_HASH` cannot be computed in the Worker: it is `dnaHash` of `ad4m unyt testnet-provision --key-file <signer key file> --seed <network seed> --progenitor <progenitor> --agent-key <any agent key> --out <file>`, taken again when the DNA that ad4m bundles changes (a proof for another DNA hash is refused by the executor). `self.test.ts` holds a proof of that Rust command that the Worker reproduces byte for byte.

## Deploying

Each environment follows one branch: `dev`, `staging`, `main` (production). Pull requests target `dev`. The dev host fetches `dev` itself; a push to `staging` or `main` starts the deploy workflow. Each run of it runs CI, applies D1 migrations, deploys and smoke-tests (`.github/workflows/deploy.yml`). The same workflow rolls back by hand. First setup, secrets and rollback are in https://github.com/coasys/ops/blob/main/deploy/identity-services.md. Key and credential rotations are in https://github.com/coasys/ops/blob/main/runbooks/identity-services-keys.md.

Before the first deploy, create each D1 database (`wrangler d1 create ...`) and replace the `REPLACE_WITH_*` placeholders in `wrangler.toml` (the deploy refuses while any remain for its environment). Secrets are set with `wrangler secret put <NAME> --env <env>`; none are stored in the repo.
