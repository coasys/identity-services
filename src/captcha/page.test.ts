import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env';
import worker from '../index';
import { captchaPageFromEnv } from './config';
import { pageScript } from './page';

const PAGE = 'https://check.coasys.id';
const SITE = 'https://coasys.id';
const pageEnv = {
  ...(env as unknown as Env),
  ENVIRONMENT: 'production',
  CAPTCHA: 'turnstile',
  TURNSTILE_SITE_KEY: '0x4AAAAAAAexample',
  TURNSTILE_SECRET_KEY: 'not-a-real-secret',
  CAPTCHA_PAGE_ORIGIN: PAGE,
  CAPTCHA_SITE_ORIGINS: `${SITE}, https://www.coasys.id`,
} satisfies Env;

async function get(url: string, init?: RequestInit, useEnv: Env = pageEnv) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(url, init), useEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe('the widget page', () => {
  it('allows only its own script and Turnstile’s origin, and only the site to frame it', async () => {
    const res = await get(`${PAGE}/`);
    expect(res.status).toBe(200);
    const html = await res.text();
    const nonce = html.match(/<script nonce="([^"]+)"/)![1];
    expect(res.headers.get('Content-Security-Policy')).toBe(
      [
        "default-src 'none'",
        `script-src 'nonce-${nonce}' https://challenges.cloudflare.com`,
        `style-src 'nonce-${nonce}'`,
        'frame-src https://challenges.cloudflare.com',
        'frame-ancestors https://coasys.id https://www.coasys.id',
        "base-uri 'none'",
        "form-action 'none'",
      ].join('; '),
    );
    expect(Object.fromEntries(res.headers)).toMatchObject({
      'cache-control': 'no-store',
      'cross-origin-embedder-policy': 'require-corp',
      'cross-origin-resource-policy': 'cross-origin',
      'origin-agent-cluster': '?1',
      'x-content-type-options': 'nosniff',
    });
    expect(res.headers.get('Permissions-Policy')).toContain('publickey-credentials-get=()');
    expect(res.headers.has('X-Frame-Options')).toBe(false);
    expect(res.headers.has('Set-Cookie')).toBe(false);
  });

  it('uses a new nonce each time, and never contains the secret', async () => {
    const [a, b] = await Promise.all([get(`${PAGE}/`), get(`${PAGE}/`)]);
    expect(a.headers.get('Content-Security-Policy')).not.toBe(b.headers.get('Content-Security-Policy'));
    expect(await a.text()).not.toContain('not-a-real-secret');
  });

  it('is served by its own host only, and that host serves nothing else', async () => {
    for (const url of [`${SITE}/`, `${SITE}/check`, 'https://check.coasys.id.evil.example/', 'https://x.check.coasys.id/']) {
      const res = await get(url, { headers: { 'X-Forwarded-Host': 'check.coasys.id' } });
      expect(res.status, url).toBe(404);
      expect(await res.text()).not.toContain('challenges.cloudflare.com');
    }
    for (const path of ['/api/health', '/api/vouch/key', '/api/openapi.json', '/x']) {
      expect((await get(PAGE + path)).status, path).toBe(404);
    }
    expect((await get(`${PAGE}/`, { method: 'POST' })).status).toBe(405);
    expect((await get(`${SITE}/api/health`)).status).toBe(200);
  });

  it('does not exist when the captcha is off or badly configured', async () => {
    for (const change of [{ CAPTCHA: undefined }, { CAPTCHA_PAGE_ORIGIN: SITE }, { TURNSTILE_SITE_KEY: '' }]) {
      const res = await get(`${change.CAPTCHA_PAGE_ORIGIN ?? PAGE}/`, undefined, { ...pageEnv, ...change });
      expect(res.status).toBe(404);
    }
  });
});

describe('no page of the Worker loads a script from elsewhere on a site origin', () => {
  it('has no API reference page', async () => {
    expect((await get(`${SITE}/api/docs`)).status).toBe(404);
  });
});

// ── The message contract: the page's own script, run against a fake window ──────

const BINDING = 'b'.repeat(43);
const INIT = { source: 'coasys-captcha', v: 1, type: 'init', binding: BINDING };

function open({ framed = true, loads = true } = {}) {
  const posted: { message: Record<string, unknown>; target: string }[] = [];
  const parent = { postMessage: (message: Record<string, unknown>, target: string) => posted.push({ message, target }) };
  let listener: (event: unknown) => unknown = () => {};
  const rendered: Record<string, any>[] = [];
  const removed: number[] = [];
  const scripts: string[] = [];
  const turnstile = {
    render: (_element: unknown, options: Record<string, any>) => rendered.push(options) - 1,
    remove: (id: number) => removed.push(id),
  };
  const window: Record<string, unknown> = {
    turnstile,
    addEventListener: (_type: string, f: typeof listener) => (listener = f),
  };
  window.parent = framed ? parent : window;
  const element = { textContent: '', replaceChildren: () => {} };
  const document = {
    currentScript: { nonce: 'the-nonce' },
    documentElement: { style: {} as Record<string, string>, lang: 'en' },
    getElementById: () => element,
    createElement: () => ({ remove: () => {} }),
    head: {
      append: (script: { src: string; onload: () => void; onerror: () => void }) => {
        scripts.push(script.src);
        queueMicrotask(() => (loads ? script.onload() : script.onerror()));
      },
    },
  };
  new Function('window', 'document', pageScript(captchaPageFromEnv(pageEnv)!))(window, document);
  const send = async (data: unknown, origin = SITE, source: unknown = parent) => {
    await listener({ data, origin, source });
  };
  const types = () => posted.map((p) => p.message.type);
  return { send, posted, types, rendered, removed, scripts, element, document };
}

describe('the message contract', () => {
  it('loads nothing before init, then posts ready and the token to the exact origin', async () => {
    const page = open();
    expect(page.scripts).toEqual([]);
    await page.send({ ...INIT, theme: 'dark', language: 'de', size: 'compact' });
    expect(page.scripts).toEqual(['https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit']);
    expect(page.rendered[0]).toMatchObject({
      sitekey: '0x4AAAAAAAexample',
      action: 'email-start',
      cData: BINDING,
      theme: 'dark',
      language: 'de',
      size: 'compact',
    });
    expect(page.document.documentElement.lang).toBe('de');
    page.rendered[0]!.callback('the-token');
    expect(page.posted).toEqual([
      { target: SITE, message: { source: 'coasys-captcha', v: 1, type: 'ready', binding: BINDING } },
      { target: SITE, message: { source: 'coasys-captcha', v: 1, type: 'token', binding: BINDING, token: 'the-token' } },
    ]);
  });

  it('posts expired, interactive and errors, with a clean code', async () => {
    const page = open();
    await page.send(INIT);
    const options = page.rendered[0]!;
    options['before-interactive-callback']();
    options['expired-callback']();
    options['timeout-callback']();
    expect(options['error-callback']('300030')).toBe(true);
    options['error-callback']('<b>');
    options['unsupported-callback']();
    expect(page.types()).toEqual(['ready', 'interactive', 'expired', 'expired', 'error', 'error', 'error']);
    expect(page.posted.slice(4).map((p) => p.message.code)).toEqual(['300030', 'unknown', 'unsupported']);
  });

  it('a second init replaces the widget, and the first says nothing more', async () => {
    const page = open();
    await page.send(INIT);
    await page.send({ ...INIT, binding: 'c'.repeat(43) });
    expect(page.removed).toEqual([0]);
    page.rendered[0]!.callback('stale');
    page.rendered[1]!.callback('fresh');
    expect(page.posted.at(-1)!.message).toMatchObject({ type: 'token', token: 'fresh', binding: 'c'.repeat(43) });
    expect(page.posted.some((p) => p.message.token === 'stale')).toBe(false);
    expect(page.scripts).toHaveLength(1);
  });

  it('two inits at once leave one widget', async () => {
    const page = open();
    await Promise.all([page.send(INIT), page.send({ ...INIT, binding: 'c'.repeat(43) })]);
    expect(page.rendered).toHaveLength(1);
    expect(page.rendered[0]!.cData).toBe('c'.repeat(43));
  });

  it('ignores other origins, other windows and other messages', async () => {
    const page = open();
    await page.send(INIT, 'https://evil.example');
    await page.send(INIT, 'https://coasys.id.evil.example');
    await page.send(INIT, 'null');
    await page.send(INIT, SITE, {});
    for (const bad of [null, 'init', {}, { ...INIT, v: 2 }, { ...INIT, type: 'x' }, { ...INIT, binding: 'did:x' }]) {
      await page.send(bad);
    }
    expect(page.posted).toEqual([]);
    expect(page.scripts).toEqual([]);
  });

  it('answers error load when the provider’s script does not load, and tries again on the next init', async () => {
    const page = open({ loads: false });
    await page.send(INIT);
    await page.send(INIT);
    expect(page.posted.map((p) => [p.message.type, p.message.code])).toEqual([
      ['error', 'load'],
      ['error', 'load'],
    ]);
    expect(page.scripts).toHaveLength(2);
  });

  it('does nothing when it is not in a frame', () => {
    const page = open({ framed: false });
    expect(page.element.textContent).toContain('does nothing on its own');
    expect(page.scripts).toEqual([]);
  });
});
