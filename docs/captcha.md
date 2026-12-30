# The captcha before a code mail

`POST /api/vouch/email/start` sends nothing until the server has checked a captcha token. The first
provider is Cloudflare Turnstile. This page is the contract with the identity site (`coasys.id`), the
reason for its shape, its setup, and its limits. Code: `src/captcha/`.

## How it works

1. The site opens the widget page (`https://check.coasys.id/`) in a frame, and sends it `init`.
2. The page loads Turnstile, and posts the token to the site.
3. The site sends the token with `email/start`.
4. The Worker asks Turnstile's `siteverify`, and refuses unless all of this holds: `success`; `hostname`
   is the widget page's; `action` is `email-start`; `cdata` is the binding of this DID and nonce; the
   challenge is at most 300 seconds old; the token was not used here before.
5. Only then does it look at the address, count it, and mail the code.

`siteverify` refuses a repeated token only once the first use has spread through Cloudflare's network
(they aim for 99% after five seconds). The Worker therefore keeps the SHA-256 of each used token in D1
(`captcha_spent`), and one token sends at most one mail.

When `siteverify` cannot be reached within five seconds, the check stays closed.

## The local provider (development only)

`CAPTCHA=local` runs the same widget-page flow with no network and no third-party script. It proves
nothing about the person: the widget shows a button, "I'm a person", and anyone who clicks gets a token.
The Worker therefore refuses it unless `ENVIRONMENT=development` and `EMAIL_SENDER=log`.

- The widget page posts the binding to its own host: `POST /api/captcha/local/token` with `{"binding": "…"}`.
  It answers `{"token", "expiresAt"}`. Only the widget page's host answers it, and only with `CAPTCHA=local`;
  elsewhere it is a `404`. The page's CSP adds `connect-src 'self'` and no script or frame origin.
- A token is `id.expiry.mac`: a random id, the expiry (5 minutes), and an HMAC-SHA256 under `LOCAL_CAPTCHA_SECRET`
  (else `VOUCH_SECRET`, at least 32 characters) over the id, the expiry and the binding.
- `email/start` checks the mac, the binding and the expiry, then spends the token in `captcha_spent` like a
  Turnstile token: one token, one mail.
- The messages to the site are the ones below. The widget sends `ready`, then `token` after the click, `expired`
  after 5 minutes, and `error` with code `token` when the Worker does not answer.

## The contract with the site

| Environment | Site | Widget page (`PAGE`) |
|---|---|---|
| Production | `https://coasys.id` | `https://check.coasys.id` |
| Staging | `https://staging.coasys.id` | `https://staging-check.coasys.id` |
| Dev | `https://dev.coasys.id` | `https://dev-check.coasys.id` |

### The frame

```html
<iframe
  src="https://check.coasys.id/"
  title="Check that you are human"
  sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
  referrerpolicy="no-referrer"
  width="300" height="65"
></iframe>
```

- `allow-same-origin` gives the page its **own** origin, `check.coasys.id`. It gives no access to the site.
  Without it the page's origin is `null` and the messages below do not work. The popup tokens are for
  Turnstile's Privacy and Help links.
- No `allow` attribute. Above all never `publickey-credentials-get`: a passkey of `coasys.id` can also be asked for by its subdomains.
- Never add `allow-top-navigation`, `allow-forms` or `allow-modals`.
- The site's CSP on the page with the email step (`/email`; creating an ID has none) needs `frame-src https://check.coasys.id` and nothing else:
  no `script-src`, no `connect-src`, and no Turnstile origin. Other pages keep `frame-src 'none'`.
- `Cross-Origin-Embedder-Policy: require-corp` on the site can stay: the page sends the headers it needs.
- Create the frame when the email step opens, not before: until then nothing is sent to Cloudflare.

**Size.** `flexible`: 65 px high, at least 300 px wide. `compact`: 150 × 140 px, for a column narrower than 300 px.
The size never changes by itself, so reserve it from the start.

**Theme.** Send `theme` and set the same `color-scheme` on the frame element (`light`, `dark`, or `light dark` for `auto`).
When they differ, browsers paint the frame opaque.

### Messages

Every message is an object with `source: 'coasys-captcha'` and `v: 1`.

Site to page, with `frame.contentWindow.postMessage(message, PAGE)`, after the frame's `load` event:

```ts
{ source: 'coasys-captcha', v: 1, type: 'init',
  binding: string,                       // see below; required
  theme?: 'auto' | 'light' | 'dark',     // default auto
  size?: 'flexible' | 'compact',         // default flexible
  language?: string }                    // 'de' or 'pt-BR'; default: the browser's
```

`init` may be sent again at any time. It removes the old widget and starts a new one. That is also the reset.

Page to site, always to the exact origin that sent `init`, each with the `binding` it belongs to:

| `type` | More | Meaning |
|---|---|---|
| `ready` | | The widget is there. |
| `interactive` | | The person must do something in the frame (a checkbox). |
| `token` | `token` | Solved. Valid for 300 seconds and one request. |
| `expired` | | The last token, or an unanswered checkbox, ran out. A new `token` follows by itself, or after `interactive`. |
| `error` | `code` | No token now. The widget tries again by itself, so a `token` may still follow. `load`: Turnstile is blocked or offline, no retry. `unsupported`: this browser cannot do it. Otherwise Turnstile's [error code](https://developers.cloudflare.com/turnstile/troubleshooting/client-side-errors/error-codes/). |

The site must drop a message unless `event.origin === PAGE`, `event.source === frame.contentWindow`, and
`source`, `v` and `binding` are the current ones. The last message wins: only after `token`, with no later
`expired` or `error`, is there a token.

### The binding

A token is good for one DID and one random nonce. For each `init`:

```ts
const nonce = base64url(crypto.getRandomValues(new Uint8Array(16)));            // 22 characters, no padding
const binding = base64url(await sha256(`coasys:captcha:v1\n${nonce}\n${did}`)); // 43 characters, no padding
```

Test vector: nonce `AAAAAAAAAAAAAAAAAAAAAA`, DID `did:scid:coasys:1:zQmExample` gives
`S00XF2cEEeV9y4EYq6Q8dJaihrj7RliQMFhsX82AamQ`.

Send the page only `binding`. The page and Cloudflare then never see the DID or the nonce, so Cloudflare cannot
connect a person's IP address with an identity. Never send the page the email address.

### The request

```
POST /api/vouch/email/start
{ "email": "…", "did": "did:…", "captcha": { "token": "…", "nonce": "…" } }
```

| Answer | What the site does |
|---|---|
| `202 {}` | Go to the code screen. |
| `400 {"error":"captcha-required"}` | A bug in the site: no `captcha` member. |
| `400 {"error":{"code":"VALIDATION",…}}` | Malformed address, DID, token or nonce. |
| `403 {"error":"captcha-invalid"}` | Send a new `init`. Say "The check expired. Do it again." |
| `503 {"error":"captcha-unavailable"}` | Send a new `init`. Say "The check isn’t available right now. Try again in a moment." |
| `503 {"error":"vouch-unavailable"}` | The service is not configured. |
| `429 {"error":{"code":"RATE_LIMITED",…}}` | Wait for `Retry-After` seconds. |

After **every** `email/start`, whatever the answer, the site drops the token: the next one needs a new nonce and a new `init`.
This is a rule for the site, not a promise of the server. The server spends a token when Cloudflare has accepted it; a
`400`, a `429` or a `503 captcha-unavailable` leaves it unspent until it is 300 seconds old.
That includes "Send a new code" and "Change email", so the code screen needs the frame too. `email/verify` needs no captcha.

### What the person sees

- **Loading.** The space is reserved. The send button stays enabled. Pressed without a token, it says "First complete the check
  above" and moves the focus to the frame.
- **No `load`, or no `ready` or `error` within 10 seconds of `init`:** treat it as `error` with `load`. A frame that the browser blocked also fires `load`.
- **Errors.** Show plain text beside the frame, and a "Try again" button that sends a new `init` (after `load`, reload the frame).
  For `load`: "The check didn’t load. An ad blocker or your network may be blocking challenges.cloudflare.com."
  For `unsupported`: "This browser cannot do the check. Please use another one."
- **Keyboard.** The frame is in the normal tab order: checkbox, then Turnstile's links. Never set `tabindex="-1"`, and never move the
  focus by itself when a token arrives.
- **Screen readers.** The frame's `title` names it. Keep one `role="status"` line in the site: "Please confirm that you are human, in the
  frame above" on `interactive`, "Check complete" on `token`, "The check ran out" on `expired`, and the error text on `error`.
  Cloudflare states WCAG 2.2 AA for the widget, which has no picture or text puzzles.
- **Without JavaScript** the site cannot make an identity at all, so there is no other way in. The page then shows "This check needs JavaScript."

### Native clients

An app without a browser page (ad4m-custody calls `email/start` from Rust) cannot make a token, and gets
`400 captcha-required`. It must send the person to the site for the email check, or show the widget page in a
web view whose origin is added to `CAPTCHA_SITE_ORIGINS`. Custom schemes such as `tauri://` are not accepted there today.

## Why an origin of its own

The identity site keeps a person's master key in its origin. A script on that origin can use what the origin can use,
so Turnstile's script must never run there, even for a moment.

- **A path on the same origin** (`coasys.id/check`) does not separate anything. A framed page there can read the site's storage and reach into the parent page.
- **A same-origin frame with `sandbox`** is separate only while one attribute is right, on every page. With `allow-scripts allow-same-origin` a
  same-origin frame can remove its own sandbox. Without `allow-same-origin` its origin is `null`: exact origins in messages no longer
  work. And the same URL opened as a normal page has no sandbox at all.
- **Another origin** is separated by the browser itself, whatever the attributes say.

What the Worker does for it: the page is served only for the exact host in `CAPTCHA_PAGE_ORIGIN`; that host serves nothing
else; the Worker refuses a setting where page and site are one origin; and the page loads nothing before a site in
`CAPTCHA_SITE_ORIGINS` frames it and sends `init`. Its CSP allows its own script (by nonce) and `https://challenges.cloudflare.com`.

**What is left.** `check.coasys.id` and `coasys.id` are different origins but one *site*. So a script on `check.` can set cookies
for `.coasys.id`, and may ask for `coasys.id` passkeys. The page therefore sends a `Permissions-Policy` without passkeys and asks
for its own process (`Origin-Agent-Cluster`). The site must not trust any cookie. A separate domain would remove this as well; it is only a change of
`CAPTCHA_PAGE_ORIGIN`, DNS and the site's `frame-src`.

## Setup

### What a human creates (once per environment)

1. Open <https://dash.cloudflare.com/?to=/:account/turnstile> and select **Add widget**.
2. **Widget name:** `coasys-id-dev` (`-staging`, `-production`).
3. If it asks for a region: **Rest of World**.
4. **Hostname management:** add only the widget page's host: `dev-check.coasys.id` (`staging-check.coasys.id`, `check.coasys.id`). Not `coasys.id`, which would allow every subdomain.
5. **Widget mode:** **Managed**. **Pre-clearance:** no.
6. Select **Create**. The **site key** is public: put it in `wrangler.toml` in place of `REPLACE_WITH_<ENV>_TURNSTILE_SITE_KEY`.
7. The **secret key**: `npx wrangler secret put TURNSTILE_SECRET_KEY --env <env>` (paste it at the prompt), and keep a copy in the team's secret store. On the dev host: see below.
8. **DNS**, zone `coasys.id`: `staging-check` and `check` as **AAAA** `100::`, **Proxied** (the Worker route answers). `dev-check` as **A** to the dev host's address, **DNS only**.

The free plan allows 20 widgets, with 10 hostnames each, and does not limit the number of challenges.

### The dev host (nginx and `wrangler dev`)

`wrangler dev --env dev` rewrites every request to the host of the first route, `dev.coasys.id`. The widget page
therefore needs a second process, which holds no secret:

1. Apply the migrations of the running service as before (`0001_captcha_spent.sql` is new).
2. Add `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` to the existing `dev.vars`. `wrangler.toml` has the other values. A human enters the secret.
3. A second env file, with one line: `TURNSTILE_SITE_KEY=<site key>`.
4. A second user unit:
   `npx wrangler dev --env dev --local --host dev-check.coasys.id --ip 127.0.0.1 --port 13231 --env-file <that file> --persist-to <an empty folder> --show-interactive-dev-session=false`
5. A certificate for `dev-check.coasys.id`, and an nginx `server` for that name with only `location / { proxy_pass http://127.0.0.1:13231; }`.
   Add no header there: an `X-Frame-Options` or a second CSP would block the frame.
6. `SMOKE_CAPTCHA_PAGE=https://dev-check.coasys.id infra/scripts/smoke.sh https://dev.coasys.id --email-start`.

### Local development

`CAPTCHA=off`, or the widget with [Turnstile's public test keys](https://developers.cloudflare.com/turnstile/troubleshooting/testing/): see
`.dev.vars.example`. Both work only with `ENVIRONMENT=development` and `EMAIL_SENDER=log`, where no mail can leave.
A test secret accepts every token and answers no `action` or `cdata`, so host, action, binding and single use can only be tried with real keys.

### Another provider

Implement `CaptchaProvider` (the server check) and `CaptchaWidget` (the script and its origins), and add a case in
`src/captcha/config.ts`. The site's contract does not change.

## Limits, and privacy

- **A captcha raises the cost of an attack; it does not stop one.** Solving services sell tokens, also from real people. A token bought for one DID
  works for one mail. The caps on mails stay necessary.
- **An email check is a minimal check.** It says that someone reads a mailbox, not that a mailbox is a person. More checks can be added after the beta.
- **If Cloudflare is down or blocked, nobody can make an identity.** That is the price of staying closed.
- **What Cloudflare gets**, by its [Turnstile privacy addendum](https://www.cloudflare.com/turnstile-privacy-policy/): signals such as the IP
  address, the TLS fingerprint, the user agent, and the site key with its origin. It uses them for us as a processor, and as a controller to
  improve its bot detection. It gets no email address and no DID from us, and the Worker does not pass on the person's IP address. The site's privacy notice must name Cloudflare and this purpose.
