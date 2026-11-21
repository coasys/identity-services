# Runbook

Operating the identity-services Worker: deploys, rollbacks, secrets and the
vouching service. Commands run from the repo root. `<env>` is `staging` or
`production`.

| Env | Worker | Base URL | D1 | Deploys from |
|-----|--------|----------|----|--------------|
| Staging | `coasys-identity-services-staging` | `https://api-staging.coasys.app` | `identity-services-staging` | every push to `main` |
| Production | `coasys-identity-services-prod` | `https://api.coasys.app` | `identity-services-prod` | every pushed tag `v*` |

Workflows: `.github/workflows/ci.yml` (lint, typecheck, tests, gitleaks) and
`.github/workflows/deploy.yml` (CI, then migrate, deploy, smoke test; or a rollback).

## 1. First setup (once per environment)

1. **D1.** `npx wrangler d1 create identity-services-<staging|prod>`. Put the printed
   `database_id` in `wrangler.toml` in place of `REPLACE_WITH_STAGING_DB_ID` or
   `REPLACE_WITH_PROD_DB_ID`.
2. **Mail.** Fill the `[env.<env>.vars]` placeholders in `wrangler.toml`:
   - `EMAIL_API_URL`: an HTTPS endpoint that takes
     `POST {from, to: [address], subject, text}` with
     `Authorization: Bearer <EMAIL_API_KEY>`, for example `https://api.resend.com/emails`.
   - `EMAIL_FROM`: a sender address the provider has verified.
   - `EMAIL_ALLOWLIST` (staging only): comma-separated addresses or `@domains`.
     Staging mails only these; every other address still gets `202` and no mail.

   The deploy workflow refuses to deploy an environment that still has a
   `REPLACE_WITH_` value.
3. **Secrets.** Set each one with `npx wrangler secret put <NAME> --env <env>`.
   Vars in `[vars]` are not inherited by an environment, so every secret below
   must be set there.

   | Secret | What | Generate |
   |--------|------|----------|
   | `VOUCH_SIGNING_KEY` | Ed25519 vouching key seed, 64 hex characters | `openssl rand -hex 32` |
   | `VOUCH_SECRET` | HMAC key for email addresses, at least 32 characters. **Never rotate it** (§6) | `openssl rand -base64 48` |
   | `VOUCH_STORE_CREDENTIAL` | the identity store's bearer for `/api/vouch/redeem` | `openssl rand -base64 48` |
   | `VOUCH_ADMIN_TOKEN` (optional) | an operator bearer for `DELETE /api/vouch/{did}` | `openssl rand -base64 48` |
   | `EMAIL_API_KEY` | the mail provider's API key | provider dashboard |
   | `INDEX_SIGNING_KEY` | the hosting index's Ed25519 seed, base64url of 32 bytes (§8) | `openssl rand -base64 32 \| tr '+/' '-_' \| tr -d '='` |

   Pipe the value in so it stays out of shell history and the terminal:
   `openssl rand -hex 32 | npx wrangler secret put VOUCH_SIGNING_KEY --env <env>`.
   Keep a copy of `VOUCH_SIGNING_KEY` and `VOUCH_SECRET` in the team's secret
   store: losing either one is §5 and §6.

   Hosting index vars: fill `STORE_URL` and `STORE_HEAD_KEYS` (the multikeys
   the store signs its heads with) in `[env.<env>.vars]`. `INDEX_APP_ORIGINS`
   is `https://staging.coasys.app` on staging and `https://coasys.app` in
   production.

   Optional vars: `VOUCH_START_DELAY_MS` sets the fixed answer time of
   `email/start`, 1500 by default. It must stay well below the app's
   30-second timeout.
4. **GitHub.** Create the environments `staging` and `production` under
   Settings → Environments. Give each the secrets `CLOUDFLARE_API_TOKEN` (a
   token with the "Edit Cloudflare Workers" and D1 edit rights) and
   `CLOUDFLARE_ACCOUNT_ID`. Give `production` required reviewers, and limit
   its deployment tags to `v*`.
5. **Identity store.** Point the store at this environment. It reads
   `VOUCH_URL`, `VOUCH_CREDENTIAL` and `VOUCH_KEYS`:
   - `VOUCH_URL=https://api[-staging].coasys.app`
   - `VOUCH_CREDENTIAL=<VOUCH_STORE_CREDENTIAL>`
   - `VOUCH_KEYS=<publicKeyMultibase>` from `GET /api/vouch/key`, after the first deploy.

## 2. Deploy

- **Staging:** merge to `main`. The Deploy workflow runs on the push.
- **Production:** tag a commit that is already on staging, then push the tag:

  ```bash
  git tag -a v0.1.0 -m "v0.1.0"
  git push origin v0.1.0
  ```

  The workflow then waits for a production reviewer.

Each run does the following, in order. A failed step stops the run.
1. CI (`ci.yml`).
2. The placeholder check.
3. `wrangler d1 migrations apply DB --env <env> --remote`.
4. `wrangler deploy --env <env>`, with the ref and commit as its message.
5. `infra/scripts/smoke.sh <base-url>`. On staging it adds `--email-start`.

You can also deploy by hand: Actions → Deploy → Run workflow, choosing the ref
(for production, a `v*` tag) and `action=deploy`. Do not run `wrangler deploy`
from a laptop. It skips CI and the smoke test, and the version gets no ref in
its message.

**Migrations are forward-only.** A migration must keep working with the Worker
version that serves while it applies, and with the version a rollback would
return to. Add columns and tables; drop them only in a later release.

## 3. What to check

Run `infra/scripts/smoke.sh https://api[-staging].coasys.app [--email-start]`.
The deploy runs it too. It checks:
- `GET /health` answers `db: "connected"` and `status: "healthy"`.
- `GET /api/vouch/key` answers `{keyId: "did:key:" + publicKeyMultibase}` with a
  `z6Mk…` key, and that key is not the public dev/test key.
- With `--email-start`: `POST /api/vouch/email/start` answers `202`, which proves
  the mail settings load. The address it uses is `@example.invalid`, so use the
  flag only where `EMAIL_SENDER` is `allowlist` or `log`.

Also check by hand after a release, or when something looks wrong:
- `npx wrangler tail --env <env>`. Look for `vouch unavailable` (a missing or
  bad secret, which makes every vouch route answer 503),
  `vouch: sending the code failed` (for example `email API answered 422`: the
  provider refused; the line has the status code and no address),
  and `email dropped` (staging: the address is not on the allow-list).
- On staging, a full email check with an allow-listed address. You should get
  a code, `verify` should answer `{token}`, and the store's
  `POST /v1/notes/{scid}` (or a first publish with the token) should keep the
  note.
- The vouch-key multikey matches the store's `VOUCH_KEYS`. If it does not, the
  store answers `503 vouch-unavailable` on every token.
- `GET /v1/index/info` answers the index's did:key, and `GET /v1/index/health`
  answers.
- `npx wrangler deployments list --env <env>` shows the version you expect.

## 4. Rollback

**Worker code:** Actions → Deploy → Run workflow, with
`environment=<env>`, `action=rollback`, and `version_id` left empty (the
previous version) or set to a version ID from
`npx wrangler deployments list --env <env>`. The workflow lists the recent
deployments, rolls back, and runs the smoke test. The CLI equivalent is
`npx wrangler rollback [<version-id>] --env <env> --message "<why>"`.

A rollback does not undo D1 migrations, and it does not touch D1 or other
bindings. Cloudflare keeps only the last 100 versions for rollback. After any
rollback, run the smoke test and compare `GET /api/vouch/key` with the store's
`VOUCH_KEYS`, since a rollback across a secret change may return to old values.

**Roll forward instead** when the fault is in data or a migration: fix it on
`main`, then deploy staging and tag a new release. For production you can also
redeploy an older release with Actions → Deploy → Run workflow, choosing the
older `v*` tag and `action=deploy`. This runs that tag's migrations (already
applied, so nothing happens) and deploys its code.

## 5. The vouching service

The routes, tables and wire contract are in `README.md` ("Vouching"). In short:
1. The app calls `POST /api/vouch/email/start` and `POST /api/vouch/email/verify`,
   and gets a one-use token.
2. The identity store redeems the token at `POST /api/vouch/redeem` with its
   bearer, and gets a signed note.
3. The store trusts notes from the keys in its `VOUCH_KEYS`.

D1 holds no address. `vouches` maps `HMAC-SHA256(VOUCH_SECRET, lowercase(address))`
to the DID. Codes and tokens are stored only as HMACs. A cron trigger purges
expired checks and tokens every hour.

**Removing a vouch.** This frees an address so it can vouch another identity,
for example after a user deletes their identity:

```bash
curl -X DELETE -H "Authorization: Bearer $VOUCH_ADMIN_TOKEN" \
  "https://api.coasys.app/api/vouch/$(jq -rn --arg d 'did:scid:…' '$d|@uri')"
```

The identity store may call it too, with its own credential. The route answers
`{removed: 0|1}`. A note the store already keeps stays valid, because removal
does not revoke it.

### Rotating the vouching key

The store reads every note it keeps under its current `VOUCH_KEYS`. A note
whose key leaves `VOUCH_KEYS` shows `vouched: false`, so **the old key stays in
`VOUCH_KEYS` for good**. Drop it only if it leaked, and accept that the notes
it signed stop counting.

1. Generate the new seed and keep a copy: `openssl rand -hex 32`.
2. Work out its multikey before switching. One way: set it on staging first
   (`npx wrangler secret put VOUCH_SIGNING_KEY --env staging`) and read
   `GET https://api-staging.coasys.app/api/vouch/key`. Do not reuse a
   production key on staging afterwards. Generate staging its own key again.
3. Add the new multikey to the store's `VOUCH_KEYS` (`old,new`) and restart the
   store. The store now accepts notes from either key.
4. `npx wrangler secret put VOUCH_SIGNING_KEY --env production`. This takes
   effect at once, as a new Worker version.
5. Check that `GET /api/vouch/key` answers the new key, and that a fresh email
   check is accepted by the store.

**If the key leaked:** do steps 1–5 at once, then remove the old key from
`VOUCH_KEYS`. Every identity vouched under it loses `vouched` until it passes a
new email check. Its address mapping remains, so first remove the affected
DIDs' vouches (above); otherwise a new check answers `already-vouched`.

## 6. VOUCH_SECRET: do not rotate

`VOUCH_SECRET` keys the address HMACs. A new secret makes every existing
`vouches` row unreachable. Every address could then vouch a second identity,
and the old rows would never match again. There is no way to re-key them,
because the addresses are not stored.

If it leaks, an attacker holding a dump of D1 can test guessed addresses
against it. Respond as follows:
1. Set a new secret.
2. Accept that one-address-one-identity restarts from empty.
3. Clear the now-meaningless rows with
   `npx wrangler d1 execute DB --env <env> --remote --command "DELETE FROM vouches; DELETE FROM vouch_tokens; DELETE FROM vouch_checks; DELETE FROM vouch_sends"`.

Do this only as a deliberate decision.

## 7. Rotating the store credential

The Worker accepts `VOUCH_STORE_CREDENTIAL` and, during a rotation,
`VOUCH_STORE_CREDENTIAL_PREVIOUS`. That lets the store switch with no failed
redeems:

1. `NEW=$(openssl rand -base64 48)`.
2. `npx wrangler secret put VOUCH_STORE_CREDENTIAL_PREVIOUS --env <env>` with
   the **current** credential.
3. `npx wrangler secret put VOUCH_STORE_CREDENTIAL --env <env>` with `$NEW`.
   Both now work.
4. Set the store's `VOUCH_CREDENTIAL=$NEW` and restart the store.
5. Once the store uses the new one, run
   `npx wrangler secret delete VOUCH_STORE_CREDENTIAL_PREVIOUS --env <env>`.
6. Check: a redeem with the old credential answers `401`, and a fresh email
   check succeeds.

The same applies to `VOUCH_ADMIN_TOKEN`, except that nothing else holds it.
Put a new value and delete the old one.

## 8. The hosting index

The routes, tables and config are in `README.md` ("Hosting index").

**Adding or removing an operator.** Edit `src/hosting-index/allowlist.ts`
(production) or `allowlist.staging.ts` (staging) in a pull request. A code
owner who is not the author must approve it (`.github/CODEOWNERS`; branch
protection on `main` must require code-owner review). The deploy ships the new
list; there is no runtime switch.

**Health.** The hourly cron checks each listed host. `GET /v1/index/health`
shows how many hosts are listed and when the last check ran; a `lastCronAt`
older than two hours means the cron trigger is not running
(`npx wrangler tail --env <env>` shows `Hosting index health run failed`).

**INDEX_SIGNING_KEY.** Its did:key is the audience of every sign-in
statement, so a change makes every statement signed for the old audience fail
until the operator's app reads `GET /v1/index/info` again. Keep a copy in the team's secret
store. The dev seed in `wrangler.toml` is public: never set it on a deployed
environment.

## 9. Changing the Connect app registry

The registry is a data file, not a database table. To add, change or remove an
app, edit `src/connect/registry.ts` (production) or `registry.staging.ts` in a
pull request. A code owner must approve it, and the "Connect registry checks"
CI step must pass. Deploy as usual: the Worker serves the file it was built
with. Callers may cache an answer for 5 minutes (`max-age=300`), so a removed
origin can stay accepted that long. Staging reads its own file because
`CONNECT_REGISTRY = "staging"` is set in `wrangler.toml`.
