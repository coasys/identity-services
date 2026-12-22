# Runbook

Operating the identity-services Worker: deploys, rollbacks, secrets and the
vouching service. Commands run from the repo root. `<env>` is `dev`, `staging`
or `production`. Each Worker serves only the path `/api/*` of its coasys.id host, and
the captcha widget page on a host of its own.

| Env | Worker | Base URL | D1 | Deploys from |
|-----|--------|----------|----|--------------|
| Dev | `coasys-identity-services-dev` | `https://dev.coasys.id` | `identity-services-dev` | every push to `dev`, fetched by the dev host |
| Staging | `coasys-identity-services-staging` | `https://staging.coasys.id` | `identity-services-staging` | every push to `staging` |
| Production | `coasys-identity-services-prod` | `https://coasys.id` | `identity-services-prod` | every push to `main` |

The routes need the `coasys.id` zone on the Cloudflare account and a proxied
DNS record for each host (`dev`, `staging` and the apex), and for each widget page host
(`dev-check`, `staging-check` and `check`; a placeholder `AAAA 100::` is enough, since the
Worker answers everything there). The rest of each host
(the DID context under `/ns`, the offer page `/o`) is served by something else.

Workflows: `.github/workflows/ci.yml` (lint, typecheck, tests, gitleaks) and
`.github/workflows/deploy.yml` (CI, then migrate, deploy, smoke test; or a rollback).

## 1. First setup (once per environment)

1. **D1.** `npx wrangler d1 create identity-services-<dev|staging|prod>`. Put the printed
   `database_id` in `wrangler.toml` in place of `REPLACE_WITH_DEV_DB_ID`,
   `REPLACE_WITH_STAGING_DB_ID` or `REPLACE_WITH_PROD_DB_ID`.
2. **Mail.** Fill the `[env.<env>.vars]` placeholders in `wrangler.toml`:
   - `EMAIL_API_URL`: an HTTPS endpoint that takes
     `POST {from, to: [address], subject, text}` with
     `Authorization: Bearer <EMAIL_API_KEY>`, for example `https://api.resend.com/emails`.
   - `EMAIL_API_STYLE` (optional): `json` (the default) or `mailgun`. With `mailgun`, `EMAIL_API_URL` is
     `https://api.mailgun.net/v3/<domain>/messages` (`api.eu.mailgun.net` for the EU region), `EMAIL_API_KEY` is the
     Mailgun API key, and the request is a form with `Authorization: Basic base64("api:<key>")`.
   - `EMAIL_FROM`: `Coasys ID <address>`, with an address the provider has verified. The name is what people see in their inbox.
   - `EMAIL_ALLOWLIST` (staging only): comma-separated addresses or `@domains`.
     Staging mails only these; every other address still gets `202` and no mail.

   The deploy workflow refuses to deploy an environment that still has a
   `REPLACE_WITH_` value.

   **Captcha.** Make one Turnstile widget per environment (`docs/captcha.md`, "What a human
   creates"). Its site key replaces `REPLACE_WITH_<ENV>_TURNSTILE_SITE_KEY`; its secret key is the
   secret `TURNSTILE_SECRET_KEY`. Without them `email/start` answers `503` and sends nothing.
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
   | `TURNSTILE_SECRET_KEY` | the secret key of this environment's Turnstile widget | Cloudflare dashboard |

   Pipe the value in so it stays out of shell history and the terminal:
   `openssl rand -hex 32 | npx wrangler secret put VOUCH_SIGNING_KEY --env <env>`.
   Keep a copy of `VOUCH_SIGNING_KEY` and `VOUCH_SECRET` in the team's secret
   store: losing either one is §5 and §6.

   Optional vars: `VOUCH_START_DELAY_MS` sets the fixed answer time of
   `email/start`, 1500 by default. It must stay well below the app's
   30-second timeout.
4. **GitHub.** Create the environments `dev`, `staging` and `production` under
   Settings → Environments. Give each the secrets `CLOUDFLARE_API_TOKEN` (a
   token with the "Edit Cloudflare Workers" and D1 edit rights) and
   `CLOUDFLARE_ACCOUNT_ID`. Give `production` required reviewers, and limit
   its deployment branches to `main` (required reviewers need a GitHub plan that has them for private repositories).
5. **Identity store.** Point the store at this environment. It reads
   `VOUCH_URL`, `VOUCH_CREDENTIAL` and `VOUCH_KEYS`:
   - `VOUCH_URL=https://[dev.|staging.]coasys.id`
   - `VOUCH_CREDENTIAL=<VOUCH_STORE_CREDENTIAL>`
   - `VOUCH_KEYS=<publicKeyMultibase>` from `GET /api/vouch/key`, after the first deploy.

## 2. Deploy

- **Dev:** merge to `dev`. Dev runs on the team's dev host, not on Cloudflare. A timer there fetches
  `dev`, applies the migrations, restarts the Worker and checks its health. Its setup is in coasys/ops,
  `deploy/dev-services-dev-host.md`.
- **Staging:** merge `dev` into `staging`. The Deploy workflow runs on the push.
- **Production:** merge `staging` into `main`. The Deploy workflow runs on the push. The merge is the
  release decision: only a human does it.

Each run of the workflow does the following, in order. A failed step stops the run.
1. CI (`ci.yml`).
2. The placeholder check.
3. `wrangler d1 migrations apply DB --env <env> --remote`.
4. `wrangler deploy --env <env>`, with the ref and commit as its message.
5. `infra/scripts/smoke.sh <base-url> --email-start`, with `SMOKE_CAPTCHA_PAGE` set to the widget page's origin.

You can also deploy by hand: Actions → Deploy → Run workflow, choosing the ref
(for production, `main`) and `action=deploy`. Do not run `wrangler deploy`
from a laptop. It skips CI and the smoke test, and the version gets no ref in
its message.

**Migrations are forward-only.** A migration must keep working with the Worker
version that serves while it applies, and with the version a rollback would
return to. Add columns and tables; drop them only in a later release.

## 3. What to check

Run `infra/scripts/smoke.sh https://[dev.|staging.]coasys.id [--email-start]`.
The deploy runs it too. It checks:
- `GET /health` answers `db: "connected"` and `status: "healthy"`.
- `GET /api/vouch/key` answers `{keyId: "did:key:" + publicKeyMultibase}` with a
  `z6Mk…` key, and that key is not the public dev/test key.
- With `--email-start`: `POST /api/vouch/email/start` without a captcha token answers
  `400 captcha-required`, which proves that the vouching, mail and captcha settings load.
  No mail leaves, so it is safe in production.
- With `SMOKE_CAPTCHA_PAGE=https://[dev-|staging-]check.coasys.id`: the widget page answers there,
  only the site may frame it, and the site's host does not serve it.

Also check by hand after a release, or when something looks wrong:
- `npx wrangler tail --env <env>`. Look for `vouch unavailable` (a missing or
  bad secret, which makes every vouch route answer 503),
  `vouch: sending the code failed` (for example `email API answered 422`: the
  provider refused; the line has the status code and no address),
  `email dropped` (staging: the address is not on the allow-list), and
  `captcha unavailable` (Turnstile does not answer, or `invalid-input-secret`: a wrong
  `TURNSTILE_SECRET_KEY`). `captcha invalid` with `hostname`, `action` or `binding` for real
  people means that the site and this Worker do not agree on `docs/captcha.md`.
- On staging, a full email check with an allow-listed address. You should get
  a code, `verify` should answer `{token}`, and the store's
  `POST /v1/notes/{scid}` (or a first publish with the token) should keep the
  note.
- The vouch-key multikey matches the store's `VOUCH_KEYS`. If it does not, the
  store answers `503 vouch-unavailable` on every token.
- `npx wrangler deployments list --env <env>` shows the version you expect.

## 4. Rollback

**Worker code:** Actions → Deploy → Run workflow, with
`environment=<env>`, `action=rollback`, and `version_id` left empty (the
previous version) or set to a version ID from
`npx wrangler deployments list --env <env>`. The workflow lists the recent
deployments, rolls back, and runs the smoke test. The CLI equivalent is
`npx wrangler rollback [<version-id>] --env <env> --message "<why>"`.

A rollback does not undo D1 migrations, and it does not touch D1 or other
bindings. A version from before the captcha sends mail without one: after such a rollback set
`EMAIL_SENDER` to `allowlist` or roll forward. Cloudflare keeps only the last 100 versions for rollback. After any
rollback, run the smoke test and compare `GET /api/vouch/key` with the store's
`VOUCH_KEYS`, since a rollback across a secret change may return to old values.

**Roll forward instead** when the fault is in data or a migration: fix it on
`dev`, then merge to `staging` and to `main`.

## 5. The vouching service

The routes, tables and wire contract are in `README.md` ("Vouching"). In short:
1. The app calls `POST /api/vouch/email/start` and `POST /api/vouch/email/verify`,
   and gets a one-use token.
2. The identity store redeems the token at `POST /api/vouch/redeem` with its
   bearer, and gets a signed note.
3. The store trusts notes from the keys in its `VOUCH_KEYS`.

D1 holds no address. `vouches` maps `HMAC-SHA256(VOUCH_SECRET, canonicalEmail(address))`
to the DID. Codes and tokens are stored only as HMACs. A cron trigger purges
expired checks and tokens every hour.

### One identity per address

One mailbox vouches one identity, whatever alias is typed. The key, never the address a mail goes to,
is made from a canonical form (`src/vouch/canonical-email.ts`):

| Domain | Rule |
|---|---|
| `gmail.com`, `googlemail.com` | drop `+tag`, drop dots, one domain |
| `outlook.com`, `hotmail.com`, `live.com`, `msn.com`, `icloud.com`, `me.com`, `mac.com`, `proton.me`, `protonmail.com`, `pm.me`, `fastmail.com`, `fastmail.fm` | drop `+tag` |
| every other domain | trim and lowercase only |

Elsewhere `john+x@` can be a mailbox of its own (the domain's operator decides), and merging it with
`john@` would lock a real person out. So the rule accepts some duplicates rather than one wrong refusal.
The hourly cap per address uses the same key.

It does **not** catch: a person with several mailboxes; a domain with a catch-all; `+tag` at a company
domain, also when Google or Microsoft hosts it; country domains such as `hotmail.fr`; aliases that look
like other addresses (iCloud Hide My Email, Proton and Outlook aliases, `x@name.fastmail.com`,
`me.com` against `icloud.com`); disposable mail domains. An email check is a minimal check.
More can be added after the beta.

**Rows from before this rule** keep their old key, `lowercase(trim(address))`. For an address that is
its own canonical form nothing changes. An old row made with an alias (`j.ohn+x@gmail.com`) is no longer
found, so that mailbox could vouch one more identity; a check in progress with such an address answers
`expired` and is started again. The rows cannot be re-keyed, because addresses are not stored. There are
no real users yet, so dev and staging can simply be cleared (the command in §6, step 3). Extending the
domain list later has the same effect on the addresses it newly covers.

**Disposable domains (proposal, not built).** The list
[disposable-email-domains](https://github.com/disposable-email-domains/disposable-email-domains)
(CC0, about 12,700 domains, 187 kB, updated daily) could be a file in this repository, checked before
the send with the same `202` answer. The cost: a reviewed update every month or so, new domains that are always
missing, and a real person refused now and then without knowing why. Recommended only if the log shows abuse.

**Removing a vouch.** This frees an address so it can vouch another identity,
for example after a user deletes their identity:

```bash
curl -X DELETE -H "Authorization: Bearer $VOUCH_ADMIN_TOKEN" \
  "https://coasys.id/api/vouch/$(jq -rn --arg d 'did:scid:…' '$d|@uri')"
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
   `GET https://staging.coasys.id/api/vouch/key`. Do not reuse a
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
