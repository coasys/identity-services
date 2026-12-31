import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../env';
import worker from '../index';
import type { EmailMessage } from '../lib/email-sender';
import { errorHandler } from '../middleware/error-handler';
import { resetRateLimitCounters } from '../middleware/rate-limit';
import { createOpenAPIApp } from '../openapi';
import { createVouchRoutes } from '../vouch/routes';
import { captchaFromEnv, captchaPageFromEnv } from './config';
import { LOCAL_TOKEN_PATH, LOCAL_TOKEN_TTL_MS, LocalCaptcha } from './local';
import { captchaBinding, CaptchaConfigError } from './provider';

const testEnv = env as unknown as Env;
const PAGE = 'http://127.0.0.1:8787';
const SITE = 'http://localhost:5173';
const DID = 'did:scid:coasys:1:zQmAlice';
const NONCE = 'n'.repeat(22);

const localEnv = {
  ...testEnv,
  ENVIRONMENT: 'development',
  EMAIL_SENDER: 'log',
  CAPTCHA: 'local',
  CAPTCHA_PAGE_ORIGIN: PAGE,
  CAPTCHA_SITE_ORIGINS: SITE,
} satisfies Env;

async function get(url: string, init?: RequestInit, useEnv: Env = localEnv) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(url, init), useEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

const post = (binding: unknown, useEnv: Env = localEnv) =>
  get(PAGE + LOCAL_TOKEN_PATH, { method: 'POST', body: JSON.stringify({ binding }) }, useEnv);

describe('CAPTCHA=local in the settings', () => {
  it('works in development with the log sender', () => {
    expect(captchaFromEnv(localEnv)).toBeInstanceOf(LocalCaptcha);
    expect(captchaFromEnv(localEnv)!.uniqueTokens).toBe(true);
    expect(captchaPageFromEnv(localEnv)).not.toBeNull();
  });

  it.each([
    ['production', 'log'],
    ['staging', 'log'],
    ['development', 'http'],
    ['development', 'allowlist'],
    ['development', undefined],
  ])('is refused with ENVIRONMENT=%s and EMAIL_SENDER=%s', (ENVIRONMENT, EMAIL_SENDER) => {
    const bad = { ...localEnv, ENVIRONMENT, EMAIL_SENDER };
    expect(() => captchaFromEnv(bad)).toThrow(CaptchaConfigError);
    expect(() => captchaFromEnv(bad)).toThrow(/development with EMAIL_SENDER=log/);
    expect(() => captchaPageFromEnv(bad)).toThrow(CaptchaConfigError);
  });

  it('needs a secret of 32 characters: LOCAL_CAPTCHA_SECRET, else VOUCH_SECRET', async () => {
    const none = { ...localEnv, VOUCH_SECRET: undefined };
    expect(() => captchaFromEnv(none)).toThrow(/LOCAL_CAPTCHA_SECRET or VOUCH_SECRET/);
    expect(() => captchaFromEnv({ ...none, LOCAL_CAPTCHA_SECRET: 'short' })).toThrow(CaptchaConfigError);
    const binding = await captchaBinding(DID, NONCE);
    // A token made under one secret does not pass under another.
    const own = captchaFromEnv({ ...localEnv, LOCAL_CAPTCHA_SECRET: 'l'.repeat(40) }) as LocalCaptcha;
    const fallback = captchaFromEnv(localEnv) as LocalCaptcha;
    const { token } = await own.issue(binding);
    expect((await own.verify(token, binding)).kind).toBe('ok');
    expect((await fallback.verify(token, binding)).kind).toBe('invalid');
  });
});

describe('a local token', () => {
  let now: number;
  let provider: LocalCaptcha;
  let binding: string;
  beforeEach(async () => {
    now = 1_000_000;
    provider = new LocalCaptcha({ secret: 's'.repeat(32), now: () => now });
    binding = await captchaBinding(DID, NONCE);
  });

  it('verifies for its binding', async () => {
    const { token } = await provider.issue(binding);
    expect(await provider.verify(token, binding)).toEqual({ kind: 'ok' });
  });

  it('is new each time', async () => {
    expect((await provider.issue(binding)).token).not.toBe((await provider.issue(binding)).token);
  });

  it('is refused for another binding', async () => {
    const { token } = await provider.issue(binding);
    const other = await captchaBinding(DID, 'm'.repeat(22));
    expect(await provider.verify(token, other)).toEqual({ kind: 'invalid', reason: 'mac' });
  });

  it('is refused when it has expired, and not before', async () => {
    const { token } = await provider.issue(binding);
    now += LOCAL_TOKEN_TTL_MS;
    expect((await provider.verify(token, binding)).kind).toBe('ok');
    now += 1;
    expect(await provider.verify(token, binding)).toEqual({ kind: 'invalid', reason: 'expired' });
  });

  it('is refused when forged', async () => {
    const { token } = await provider.issue(binding);
    const [id, expiry, mac] = token.split('.');
    const forged = [
      '',
      'x',
      'a.b.c',
      `${id}.${expiry}`,
      `${id}.${expiry}.${mac}.x`,
      `${id}.${Number(expiry) + 1}.${mac}`, // a longer life
      `other.${expiry}.${mac}`,
      `${id}.${expiry}.${mac.slice(0, -1)}${mac.endsWith('A') ? 'B' : 'A'}`,
      `${id}.${expiry}.`,
    ];
    for (const value of forged) expect((await provider.verify(value, binding)).kind, value).toBe('invalid');
    const stranger = new LocalCaptcha({ secret: 'z'.repeat(32), now: () => now });
    expect((await stranger.verify(token, binding)).kind).toBe('invalid');
  });
});

describe('the widget page with CAPTCHA=local', () => {
  it('loads no script and no frame from any origin, and may call only itself', async () => {
    const res = await get(`${PAGE}/`);
    expect(res.status).toBe(200);
    const html = await res.text();
    const nonce = html.match(/<script nonce="([^"]+)"/)![1];
    expect(res.headers.get('Content-Security-Policy')).toBe(
      [
        "default-src 'none'",
        `script-src 'nonce-${nonce}' `,
        `style-src 'nonce-${nonce}'`,
        'frame-src ',
        "connect-src 'self'",
        `frame-ancestors ${SITE}`,
        "base-uri 'none'",
        "form-action 'none'",
      ].join('; '),
    );
    expect(html).not.toContain('challenges.cloudflare.com');
    expect(html).not.toMatch(/<script[^>]*\ssrc=/);
    expect(html).toContain(LOCAL_TOKEN_PATH);
  });
});

describe('POST /api/captcha/local/token', () => {
  it('answers a token that the provider accepts for that binding', async () => {
    const binding = await captchaBinding(DID, NONCE);
    const res = await post(binding);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as { token: string; expiresAt: number };
    expect(body.expiresAt).toBeGreaterThan(Date.now());
    const provider = captchaFromEnv(localEnv)!;
    expect(await provider.verify(body.token, binding)).toEqual({ kind: 'ok' });
  });

  it('refuses a binding that is not one', async () => {
    for (const binding of [undefined, 1, '', 'short', 'a'.repeat(44), '+'.repeat(43)]) {
      expect((await post(binding)).status, String(binding)).toBe(400);
    }
    expect((await get(PAGE + LOCAL_TOKEN_PATH, { method: 'POST', body: 'not json' })).status).toBe(400);
  });

  it('answers only POST', async () => {
    expect((await get(PAGE + LOCAL_TOKEN_PATH)).status).toBe(405);
  });

  it('does not exist with another captcha, on another host, or outside development', async () => {
    const binding = await captchaBinding(DID, NONCE);
    expect((await post(binding, { ...localEnv, CAPTCHA: 'off' })).status).toBe(404);
    expect((await post(binding, { ...localEnv, ENVIRONMENT: 'production' })).status).toBe(404);
    expect((await post(binding, { ...localEnv, EMAIL_SENDER: 'http' })).status).toBe(404);
    expect((await get(SITE + LOCAL_TOKEN_PATH, { method: 'POST', body: JSON.stringify({ binding }) })).status).toBe(404);
  });
});

describe('POST /api/vouch/email/start with a local token', () => {
  let mail: EmailMessage[];
  const app = createOpenAPIApp();
  app.onError(errorHandler);
  app.route(
    '/api/vouch',
    createVouchRoutes(
      () => ({ send: async (message) => void mail.push(message) }),
      (e) => captchaFromEnv({ ...e, ...localEnv }),
    ),
  );

  async function start(captcha: unknown) {
    const ctx = createExecutionContext();
    const res = await app.request(
      'http://localhost/api/vouch/email/start',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'person@example.org', did: DID, captcha }),
      },
      testEnv,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    return { status: res.status, body: (await res.json()) as unknown };
  }

  async function tokenFor(did = DID, nonce = NONCE) {
    const res = await post(await captchaBinding(did, nonce));
    return ((await res.json()) as { token: string }).token;
  }

  beforeEach(async () => {
    await testEnv.DB.batch(
      ['captcha_spent', 'vouch_sends', 'vouch_checks'].map((t) => testEnv.DB.prepare(`DELETE FROM ${t}`)),
    );
    resetRateLimitCounters();
    mail = [];
  });

  it('reaches the mail sender, once per token', async () => {
    const token = await tokenFor();
    expect(await start({ token, nonce: NONCE })).toEqual({ status: 202, body: {} });
    expect(mail).toHaveLength(1);
    expect(await start({ token, nonce: NONCE })).toEqual({ status: 403, body: { error: 'captcha-invalid' } });
    expect(mail).toHaveLength(1);
  });

  it('refuses a token made for another nonce or another DID, with no mail', async () => {
    const token = await tokenFor();
    expect((await start({ token, nonce: 'm'.repeat(22) })).status).toBe(403);
    const other = await tokenFor('did:scid:coasys:1:zQmBob');
    expect((await start({ token: other, nonce: NONCE })).status).toBe(403);
    expect(mail).toHaveLength(0);
  });
});
