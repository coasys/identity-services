# AGENTS.md

## What this is
One Cloudflare Worker serving the identity stack's public services: email check and vouching, the hosting index, the Connect app registry, later account records. It answers on `api.coasys.app` (production) and `api-staging.coasys.app` (staging).

It is not a user-account service for executors, not billing, and not executor provisioning.

## Commands
`pnpm lint`, `pnpm typecheck`, `pnpm test` must all pass before a change is done. See README.md for the rest.

## Layout
See README.md. A feature owns its own folder under `src/` (routes, service logic, tests) and mounts its routes in `src/index.ts`. Shared pieces stay small: `src/lib/errors.ts`, `src/openapi.ts`, `src/middleware/`.

## Conventions
- Create routers with `createOpenAPIApp()` and `createRoute`, so every route is in `/openapi.json`.
- Throw `AppError` subclasses; `errorHandler` turns them into `{ error: { code, message }, correlationId }`.
- Rate limiters are built with `rateLimit({ max, windowSeconds, keyFn })` and live next to the route that uses them. Use `getClientIp` for IP keys.
- A feature adds its own tables to `src/db/schema.ts`, runs `pnpm db:generate`, and commits the SQL in `migrations/`.
- Tests run in workerd through `@cloudflare/vitest-pool-workers`; import `cloudflare:test` for `env`, `SELF`, `createExecutionContext`.

## Vouching
Routes, tables, mail and config are in README.md ("Vouching"); operations in `docs/runbook.md`. Code is in `src/vouch/`. The `/api/vouch/...` paths are a contract with WE custody and ad4m: do not rename them. Notes must stay byte-compatible with the Rust core; `src/vouch/test-vectors.ts` holds its output. `VOUCH_SECRET` must never be rotated.

## Hosting index
Code is in `src/hosting-index/`; routes, tables and config are in README.md ("Hosting index"), operations in `docs/runbook.md` §8. The `/v1/index/...` paths are a contract with ad4m (`hosting/index_client.rs`) and WE's host list: do not rename them. The allow lists (`allowlist.ts`, `allowlist.staging.ts`) change only by a code-owner-reviewed commit (`.github/CODEOWNERS`); `allowlist.test.ts` runs as its own CI step. `src/hosting-index/fixtures.ts` holds the test world (fake store, signers, app). Tests reset the index tables with `resetIndexTables()`.

## Connect app registry
Code is in `src/connect/`; the route and rules are in README.md ("Connect app registry"), operations in `docs/runbook.md` §9. `/v1/connect/apps/{appId}` is a contract with ad4m's Connect checks and the WE Connect frame. `registry.ts` and `registry.staging.ts` change only by a code-owner-reviewed commit; `registry.test.ts` runs as its own CI step.

## Gotchas
- Deploys: staging from `main`, production by tag `v*`, both through `.github/workflows/deploy.yml`; never `wrangler deploy` by hand.
- Tests build their D1 from `migrations/` (`src/test-setup.ts`), so a new table needs only `pnpm db:generate`. Tests run with `VOUCH_START_DELAY_MS=200` (`vitest.config.mts`).
- Cron triggers are not inherited by `[env.*]` either: `scheduled` runs the vouch purge from the triggers in each env.
- Top-level `[vars]` in `wrangler.toml` are not inherited by `[env.*]`: set every var per env.
- The rate limiter counts per isolate, not globally.
- The D1 ids in `wrangler.toml` are placeholders until an operator creates the databases. Never put secrets in `wrangler.toml` or `[vars]`; use `wrangler secret put`.
- Keep `.gitleaks.toml` allowlists narrow: public test values only, never whole files.
- No dependency may be added without a reason; this Worker stays small.
