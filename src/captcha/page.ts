/**
 * The widget page: a tiny page on its own origin (`CAPTCHA_PAGE_ORIGIN`) that shows the captcha and
 * hands the token to the site that frames it.
 *
 * It exists so that the provider's script never runs on a coasys.id site origin, where a person's
 * master key lives. The Worker therefore serves it only for a request to that exact host, and that
 * host serves nothing else. The contract with the site is in docs/captcha.md.
 */
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AppEnv, Env } from '../env';
import { captchaFromEnv, captchaPageFromEnv, type CaptchaPageConfig } from './config';
import { LOCAL_TOKEN_PATH, LocalCaptcha } from './local';
import { CAPTCHA_ACTION, CaptchaConfigError } from './provider';

/** `value` as a JavaScript literal that cannot end the script element. */
const literal = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

/** The page's own script. `renderCaptcha` comes from the provider's widget. */
export function pageScript(config: CaptchaPageConfig): string {
  return `'use strict';
const SITE_ORIGINS = ${literal(config.siteOrigins)};
const ACTION = ${literal(CAPTCHA_ACTION)};
const NONCE = document.currentScript.nonce;
${config.widget.script}
(() => {
  const element = document.getElementById('captcha');
  if (window.parent === window) {
    element.textContent = 'This page is a part of coasys.id and does nothing on its own.';
    return;
  }
  const oneOf = (value, allowed) => (allowed.includes(value) ? value : allowed[0]);
  let run = 0;
  let remove = () => {};
  window.addEventListener('message', async (event) => {
    if (event.source !== window.parent || !SITE_ORIGINS.includes(event.origin)) return;
    const message = event.data;
    if (typeof message !== 'object' || message === null) return;
    if (message.source !== 'coasys-captcha' || message.v !== 1 || message.type !== 'init') return;
    const binding = message.binding;
    if (typeof binding !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(binding)) return;

    const mine = ++run;
    const current = () => mine === run;
    const post = (type, extra) => {
      if (!current()) return;
      window.parent.postMessage({ source: 'coasys-captcha', v: 1, type, binding, ...extra }, event.origin);
    };
    const language = /^[a-z]{2}(-[A-Za-z]{2})?$/.test(message.language) ? message.language : 'auto';
    const theme = oneOf(message.theme, ['auto', 'light', 'dark']);
    // The same colour scheme as the frame element keeps the page see-through.
    document.documentElement.style.colorScheme = theme === 'auto' ? 'light dark' : theme;
    if (language !== 'auto') document.documentElement.lang = language;

    remove();
    remove = () => {};
    element.replaceChildren();
    try {
      const undo = await renderCaptcha(
        element,
        { action: ACTION, binding, theme, language, size: oneOf(message.size, ['flexible', 'compact']) },
        {
          current,
          token: (token) => post('token', { token }),
          expired: () => post('expired'),
          interactive: () => post('interactive'),
          error: (code) => post('error', { code: /^[a-z0-9-]{1,32}$/.test(code) ? code : 'unknown' }),
        },
        NONCE,
      );
      if (!current()) return undo();
      remove = undo;
      post('ready');
    } catch {
      post('error', { code: 'load' });
    }
  });
})();`;
}

const STYLE = `html,body{margin:0;padding:0;background:transparent}
body{font:14px/1.4 system-ui,sans-serif;overflow:hidden}`;

export function captchaPage(config: CaptchaPageConfig): Response {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
  const { scriptOrigins, frameOrigins } = config.widget;
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}' ${scriptOrigins.join(' ')}`,
    `style-src 'nonce-${nonce}'`,
    `frame-src ${frameOrigins.join(' ')}`,
    ...(config.widget.connectSelf ? ["connect-src 'self'"] : []),
    `frame-ancestors ${config.siteOrigins.join(' ')}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Check that you are human</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<main id="captcha"></main>
<noscript>This check needs JavaScript.</noscript>
<script nonce="${nonce}">${pageScript(config)}</script>
</body>
</html>
`;
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': csp,
      // The site's pages are cross-origin isolated: they frame only pages that send both of these.
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      // Its own process and agent, although check.coasys.id and coasys.id are one "site".
      'Origin-Agent-Cluster': '?1',
      // A passkey made for coasys.id also works on its subdomains: never here.
      'Permissions-Policy':
        'publickey-credentials-get=(), publickey-credentials-create=(), camera=(), microphone=(), geolocation=(), payment=(), usb=()',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function pageConfig(env: Env): CaptchaPageConfig | null {
  try {
    return captchaPageFromEnv(env);
  } catch (e) {
    if (e instanceof CaptchaConfigError) return null; // email/start reports it
    throw e;
  }
}

/** `POST` of the local widget: a token for the binding in the body. Only with `CAPTCHA=local`. */
async function localToken(c: Context<AppEnv>): Promise<Response> {
  const none = { 'Cache-Control': 'no-store' };
  let provider;
  try {
    provider = captchaFromEnv(c.env);
  } catch (e) {
    if (e instanceof CaptchaConfigError) return c.text('Not found', 404);
    throw e;
  }
  if (!(provider instanceof LocalCaptcha)) return c.text('Not found', 404);
  let binding: unknown;
  try {
    binding = ((await c.req.json()) as { binding?: unknown } | null)?.binding;
  } catch {
    return c.json({ error: 'bad-request' }, 400, none);
  }
  if (typeof binding !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(binding)) {
    return c.json({ error: 'bad-request' }, 400, none);
  }
  return c.json(await provider.issue(binding), 200, none);
}

/** Answers every request to the widget page's host, and passes on every other one. */
export const captchaPageHost = () =>
  createMiddleware<AppEnv>(async (c, next) => {
    const config = pageConfig(c.env);
    const url = new URL(c.req.url);
    // The host, not the scheme: a proxy in front may end TLS.
    if (!config || url.host !== new URL(config.origin).host) return next();
    if (url.pathname === LOCAL_TOKEN_PATH && config.widget.connectSelf) {
      return c.req.method === 'POST' ? localToken(c) : c.text('Method not allowed', 405);
    }
    if (url.pathname !== '/') return c.text('Not found', 404);
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return c.text('Method not allowed', 405);
    return captchaPage(config);
  });
