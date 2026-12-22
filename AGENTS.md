# AGENTS.md

## What this is
One Cloudflare Worker serving the identity stack's public services: today the email check and vouching. It answers only under `/api/*` of `coasys.id` (production), `staging.coasys.id` (staging) and `dev.coasys.id` (dev); the rest of each host stays free for the identity site, the DID context (`/ns`) and the offer page (`/o`). The hosting index is a separate service.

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

## Gotchas
- The Worker serves no HTML and loads no script from another origin: a phone keeps its master key on `coasys.id`. Do not add a docs page (`/api/docs`) that loads a CDN script.
- Pull requests target `dev`. Deploys follow the branches: `dev` (the dev host fetches it), `staging` and `main` (production), the last two through `.github/workflows/deploy.yml`; never `wrangler deploy` by hand.
- Tests build their D1 from `migrations/` (`src/test-setup.ts`), so a new table needs only `pnpm db:generate`. Tests run with `VOUCH_START_DELAY_MS=200` (`vitest.config.mts`).
- Cron triggers are not inherited by `[env.*]` either: `scheduled` runs the vouch purge from the triggers in each env.
- Top-level `[vars]` in `wrangler.toml` are not inherited by `[env.*]`: set every var per env.
- The rate limiter counts per isolate, not globally.
- The D1 ids in `wrangler.toml` are placeholders until an operator creates the databases. Never put secrets in `wrangler.toml` or `[vars]`; use `wrangler secret put`.
- Keep `.gitleaks.toml` allowlists narrow: public test values only, never whole files.
- No dependency may be added without a reason; this Worker stays small.
