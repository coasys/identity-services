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

## Gotchas
- Top-level `[vars]` in `wrangler.toml` are not inherited by `[env.*]`: set every var per env.
- The rate limiter counts per isolate, not globally.
- The D1 ids in `wrangler.toml` are placeholders until an operator creates the databases. Never put secrets in `wrangler.toml` or `[vars]`; use `wrangler secret put`.
- Keep `.gitleaks.toml` allowlists narrow: public test values only, never whole files.
- No dependency may be added without a reason; this Worker stays small.
