# AGENTS.md

## What this is
A pnpm workspace of two packages: one Cloudflare Worker at the root serving the identity stack's public services (today the email check, vouching and the Unyt joining proof), and the coasys.id static site in `apps/identity-site/` (Cloudflare Pages), which has its own AGENTS.md and README.md. The Worker answers only under `/api/*` of `coasys.id` (production), `staging.coasys.id` (staging) and `dev.coasys.id` (dev), and serves the captcha widget page on a host of its own (`check.coasys.id`, `staging-check.`, `dev-check.`); the rest of each host is the identity site (its pages, among them the offer page `/o`) and the DID context (`/ns`). The Worker issues the Unyt (HoloFuel) joining proof of an executor's agent key for vouched identities (`/api/unyt/join`): that was the last job of the hosting index (coasys/adam-executor-index), which it replaces.

It is not a user-account service for executors, not billing, and does not provision executors (the joining proof is for an agent key the executor already has).

## Commands
`pnpm lint`, `pnpm typecheck`, `pnpm test` must all pass before a change is done; for a change in `apps/identity-site/` also `pnpm site:typecheck` and `pnpm site:test`. `pnpm test` runs only the Worker's tests (workerd); the site's run through `pnpm site:test`. Run `unset NODE_ENV` before `pnpm install`. See README.md for the rest.

## Layout
See README.md. A feature owns its own folder under `src/` (routes, service logic, tests) and mounts its routes in `src/index.ts`. Shared pieces stay small: `src/lib/errors.ts`, `src/openapi.ts`, `src/middleware/`.

## The site
`apps/identity-site/` is standalone: it imports nothing from WE and nothing from the Worker. Its look is its own CSS (`src/look/`, `src/site/`). Keep that path (changes from the site's former home are ported by path). The Worker and the site split each host by route: `/api/*` and the captcha hosts are the Worker's, everything else the site's; do not serve a site page from the Worker or an `/api` page from the site. The three ad4m packages (`@coasys/ad4m`, `connect`, `identity-wasm`) are one pin in the root `pnpm.overrides`: move them only with `pnpm ad4m:pin <commit>`, never one at a time. The site deploys with the Worker in `.github/workflows/deploy.yml`, from the same commit: staging from `staging`, production from `main`. Do not add a second path to production (a tag or a manual run from another ref).

## Conventions
- UI strings of the site follow docs/ui-copy.md; `pnpm copy:check` enforces the term list.
- Create routers with `createOpenAPIApp()` and `createRoute`, so every route is in `/api/openapi.json`.
- Throw `AppError` subclasses; `errorHandler` turns them into `{ error: { code, message }, correlationId }`.
- Rate limiters are built with `rateLimit({ max, windowSeconds, keyFn })` and live next to the route that uses them. Use `getClientIp` for IP keys.
- A feature adds its own tables to `src/db/schema.ts`, runs `pnpm db:generate`, and commits the SQL in `migrations/`.
- Tests run in workerd through `@cloudflare/vitest-pool-workers`; import `cloudflare:test` for `env`, `SELF`, `createExecutionContext`.

## Vouching
Routes, tables, mail and config are in README.md ("Vouching"); operations in https://github.com/coasys/ops/blob/main/deploy/identity-services.md and https://github.com/coasys/ops/blob/main/runbooks/identity-services-keys.md. Code is in `src/vouch/`. The `/api/vouch/...` paths are a contract with WE custody and ad4m: do not rename them. Notes must stay byte-compatible with the Rust core; `src/vouch/test-vectors.ts` holds its output. `VOUCH_SECRET` must never be rotated.

## Unyt joining
Route, config, secrets and errors are in README.md ("Unyt joining"); code in `src/unyt/`, the membrane check in `src/middleware/membrane.ts`. `POST /api/unyt/join` is a contract with the ad4m executor: do not rename it or change its answer's shape. The membrane is checked by `@coasys/identity-wasm`'s `verifyMembrane` (the Rust rule of ad4m `ad4m-identity-core/src/membrane.rs`), never by a TypeScript copy, and never skipped: empty `STORE_KEYS` refuses every request. The route sends an address to the joining service but stores only its `email_hmac`; never log the address or `JOINING_SERVICE_API_KEY`, and never put the joining service's own message in an error (it may echo the address).
The agent signature is the same contract (`src/unyt/agent-signature.ts`): the body is `{agentKey, email, did, audience, issuedAt}` and `X-Unyt-Agent-Signature` is base64url (no padding) of the Ed25519 signature by `agentKey` over the exact raw body bytes. Its six checks (header, key, signature, `did` = the pass's DID, `audience` = the request origin, `issuedAt` within 300 s) run before the vouch lookup and any write, and answer `403 agent-signature-invalid`. Do not drop a check or add a nonce store unless the executor changes with it.

## Captcha
`email/start` sends nothing before the server has checked a captcha token (`src/captcha/`). The coasys.id origin holds people's master keys: **no route of this Worker may load a third-party script on it**. Only the widget page may, and only on `CAPTCHA_PAGE_ORIGIN`. The contract with the identity site is `docs/captcha.md`; its messages and binding are versioned, change both sides together.

`canonicalEmail` is only for the key (`emailHmac`), never for the address a mail goes to. Changing it changes the keys of existing rows: see docs/canonical-email.md.

## Gotchas
- `CAPTCHA` has no default: without it `email/start` answers 503. `off`, `local` and Turnstile's test keys work only with `ENVIRONMENT=development` and `EMAIL_SENDER=log`. `local` is a captcha that proves nothing: never loosen that rule. Its token route answers on the widget page's host only.
- `wrangler dev --env <env>` rewrites every request to the host of the first route: run a second one with `--host` to see the widget page.
- No page of this Worker on `coasys.id` loads a script: a phone keeps its master key there. Do not add a docs page (`/api/docs`) that loads a CDN script. The widget page on `CAPTCHA_PAGE_ORIGIN` is the only page.
- Pull requests target `dev`. Deploys follow the branches: `dev` (the dev host fetches it), `staging` and `main` (production), the last two through `.github/workflows/deploy.yml`; never `wrangler deploy` by hand.
- Tests build their D1 from `migrations/` (`src/test-setup.ts`), so a new table needs only `pnpm db:generate`. Tests run with `VOUCH_START_DELAY_MS=200` (`vitest.config.mts`).
- Cron triggers are not inherited by `[env.*]` either: `scheduled` runs the vouch purge from the triggers in each env.
- Top-level `[vars]` in `wrangler.toml` are not inherited by `[env.*]`: set every var per env.
- The rate limiter counts per isolate, not globally.
- The D1 ids in `wrangler.toml` are placeholders until an operator creates the databases. Never put secrets in `wrangler.toml` or `[vars]`; use `wrangler secret put`.
- Keep `.gitleaks.toml` allowlists narrow: public test values only, never whole files.
- No dependency may be added without a reason; this Worker stays small.
