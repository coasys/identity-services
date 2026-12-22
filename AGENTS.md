# AGENTS.md

## What this is
One Cloudflare Worker serving the identity stack's public services: today the email check and vouching. It answers only under `/api/*` of `coasys.id` (production), `staging.coasys.id` (staging) and `dev.coasys.id` (dev), and serves the captcha widget page on a host of its own (`check.coasys.id`, `staging-check.`, `dev-check.`); the rest of each host stays free for the identity site, the DID context (`/ns`) and the offer page (`/o`). The hosting index is a separate service.

It is not a user-account service for executors, not billing, and not executor provisioning.

## Commands
`pnpm lint`, `pnpm typecheck`, `pnpm test` must all pass before a change is done. See README.md for the rest.

## Layout
See README.md. A feature owns its own folder under `src/` (routes, service logic, tests) and mounts its routes in `src/index.ts`. Shared pieces stay small: `src/lib/errors.ts`, `src/openapi.ts`, `src/middleware/`.

## Conventions
- Create routers with `createOpenAPIApp()` and `createRoute`, so every route is in `/api/openapi.json`.
- Throw `AppError` subclasses; `errorHandler` turns them into `{ error: { code, message }, correlationId }`.
- Rate limiters are built with `rateLimit({ max, windowSeconds, keyFn })` and live next to the route that uses them. Use `getClientIp` for IP keys.
- A feature adds its own tables to `src/db/schema.ts`, runs `pnpm db:generate`, and commits the SQL in `migrations/`.
- Tests run in workerd through `@cloudflare/vitest-pool-workers`; import `cloudflare:test` for `env`, `SELF`, `createExecutionContext`.

## Vouching
Routes, tables, mail and config are in README.md ("Vouching"); operations in https://github.com/coasys/ops/blob/main/deploy/identity-services.md and https://github.com/coasys/ops/blob/main/runbooks/identity-services-keys.md. Code is in `src/vouch/`. The `/api/vouch/...` paths are a contract with WE custody and ad4m: do not rename them. Notes must stay byte-compatible with the Rust core; `src/vouch/test-vectors.ts` holds its output. `VOUCH_SECRET` must never be rotated.

## Captcha
`email/start` sends nothing before the server has checked a captcha token (`src/captcha/`). The coasys.id origin holds people's master keys: **no route of this Worker may load a third-party script on it**. Only the widget page may, and only on `CAPTCHA_PAGE_ORIGIN`. The contract with the identity site is `docs/captcha.md`; its messages and binding are versioned, change both sides together.

`canonicalEmail` is only for the key (`emailHmac`), never for the address a mail goes to. Changing it changes the keys of existing rows: see docs/canonical-email.md.

## Gotchas
- `CAPTCHA` has no default: without it `email/start` answers 503. `off` and Turnstile's test keys work only with `ENVIRONMENT=development` and `EMAIL_SENDER=log`.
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
