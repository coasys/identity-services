# identity-services

The public HTTP services of the Coasys identity stack, as one Cloudflare Worker (Hono, D1, Drizzle).

| Environment | URL |
|---|---|
| Production | `https://api.coasys.app` |
| Staging | `https://api-staging.coasys.app` |

Planned contents, added route by route: email check and vouching, the hosting index, the Connect app registry, later account records.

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
src/env.ts                Worker bindings (DB, ENVIRONMENT)
src/db/                   getDb and the Drizzle schema
src/lib/errors.ts         AppError and its subclasses
src/middleware/           error handler, request logger, rate limiter
migrations/               D1 SQL migrations (drizzle-kit output)
wrangler.toml             one Worker, envs staging and production
```

## Deploying

Before the first deploy, create each D1 database (`wrangler d1 create ...`) and replace the `REPLACE_WITH_*_DB_ID` placeholders in `wrangler.toml`. Apply migrations with `pnpm db:migrate:staging` or `pnpm db:migrate:prod`. Secrets are set with `wrangler secret put <NAME> --env <env>`; none are stored in the repo.
