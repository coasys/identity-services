import { describe, expect, it } from 'vitest';
import { captchaFromEnv, captchaPageFromEnv, type CaptchaEnv } from './config';
import { CAPTCHA_ACTION, captchaBinding } from './provider';
import { isTurnstileTestKey, SITEVERIFY_URL, Turnstile } from './turnstile';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const BINDING = 'b'.repeat(43);
const GOOD = {
  success: true,
  challenge_ts: '2026-12-22T11:59:00.000Z',
  hostname: 'check.coasys.id',
  action: CAPTCHA_ACTION,
  cdata: BINDING,
  'error-codes': [],
};

const answering = (body: unknown, status = 200) =>
  (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as typeof fetch;
const turnstile = (fetcher: typeof fetch, testKey = false) =>
  new Turnstile({
    secret: 'the-secret',
    hostname: 'check.coasys.id',
    action: CAPTCHA_ACTION,
    fetcher,
    now: () => NOW,
    testKey,
  });
const verdict = (body: unknown, status?: number) => turnstile(answering(body, status)).verify('t', BINDING);

describe('Turnstile.verify', () => {
  it('accepts a good answer, and sends only the secret and the token', async () => {
    let sent: unknown;
    let url: unknown;
    const fetcher = (async (input: unknown, init?: RequestInit) => {
      url = input;
      sent = JSON.parse(String(init?.body));
      return Response.json(GOOD);
    }) as typeof fetch;
    expect(await turnstile(fetcher).verify('the-token', BINDING)).toEqual({ kind: 'ok' });
    expect(url).toBe(SITEVERIFY_URL);
    expect(sent).toEqual({ secret: 'the-secret', response: 'the-token' });
  });

  it.each([
    ['another host', { hostname: 'evil.example' }, 'hostname'],
    ['the site itself', { hostname: 'coasys.id' }, 'hostname'],
    ['no host', { hostname: undefined }, 'hostname'],
    ['another action', { action: 'login' }, 'action'],
    ['no action', { action: undefined }, 'action'],
    ['another DID or nonce', { cdata: 'c'.repeat(43) }, 'binding'],
    ['no cdata', { cdata: undefined }, 'binding'],
    ['an old challenge', { challenge_ts: '2026-12-22T11:54:59.000Z' }, 'age'],
    ['a challenge from the future', { challenge_ts: '2026-12-22T12:01:01.000Z' }, 'age'],
    ['no time', { challenge_ts: undefined }, 'age'],
    ['an unreadable time', { challenge_ts: 'soon' }, 'age'],
  ])('refuses %s', async (_name, change, reason) => {
    expect(await verdict({ ...GOOD, ...change })).toEqual({ kind: 'invalid', reason });
  });

  it.each(['invalid-input-response', 'timeout-or-duplicate'])('refuses a token with %s', async (code) => {
    expect(await verdict({ success: false, 'error-codes': [code] })).toEqual({ kind: 'invalid', reason: code });
  });

  it.each([
    ['a bad secret', { success: false, 'error-codes': ['invalid-input-secret'] }, 400],
    ['an internal error', { success: false, 'error-codes': ['internal-error'] }, 200],
    ['a refusal without a reason', { success: false }, 200],
    ['a success that is not true', { success: 'true' }, 200],
    ['a page instead of JSON', '<html>', 502],
    ['null', 'null', 200],
  ])('is unavailable, not good, for %s', async (_name, body, status) => {
    expect((await verdict(body, status)).kind).toBe('unavailable');
  });

  it('is unavailable when siteverify cannot be reached', async () => {
    const down = (async () => {
      throw new TypeError('network');
    }) as typeof fetch;
    expect(await turnstile(down).verify('t', BINDING)).toEqual({ kind: 'unavailable', reason: 'TypeError' });
  });

  it('with a test key checks what siteverify gives then: success and age', async () => {
    const answer = { success: true, challenge_ts: GOOD.challenge_ts, hostname: 'example.com' };
    expect(await turnstile(answering(answer), true).verify('t', BINDING)).toEqual({ kind: 'ok' });
    expect((await turnstile(answering(answer)).verify('t', BINDING)).kind).toBe('invalid');
    expect((await turnstile(answering({ success: false, 'error-codes': ['timeout-or-duplicate'] }), true).verify('t', BINDING)).kind).toBe('invalid');
  });
});

describe('captchaBinding', () => {
  it('fits Turnstile’s cData, names no DID, and differs per DID and nonce', async () => {
    const did = 'did:scid:coasys:1:zQmAlice';
    const binding = await captchaBinding(did, 'n'.repeat(22));
    expect(binding).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(binding).not.toContain('Alice');
    expect(await captchaBinding(did, 'm'.repeat(22))).not.toBe(binding);
    expect(await captchaBinding(`${did}x`, 'n'.repeat(22))).not.toBe(binding);
  });

  it('is the value docs/captcha.md gives the site as a test vector', async () => {
    expect(await captchaBinding('did:scid:coasys:1:zQmExample', 'AAAAAAAAAAAAAAAAAAAAAA')).toBe('S00XF2cEEeV9y4EYq6Q8dJaihrj7RliQMFhsX82AamQ');
  });
});

describe('the captcha configuration', () => {
  const TEST_SECRET = '1x0000000000000000000000000000000AA';
  const production: CaptchaEnv = {
    ENVIRONMENT: 'production',
    EMAIL_SENDER: 'http',
    CAPTCHA: 'turnstile',
    TURNSTILE_SITE_KEY: '0x4AAAAAAAexample',
    TURNSTILE_SECRET_KEY: 'not-a-real-secret',
    CAPTCHA_PAGE_ORIGIN: 'https://check.coasys.id',
    CAPTCHA_SITE_ORIGINS: 'https://coasys.id',
  };
  const development: CaptchaEnv = { ...production, ENVIRONMENT: 'development', EMAIL_SENDER: 'log' };

  it('builds the provider and the page', () => {
    expect(captchaFromEnv(production)).toBeInstanceOf(Turnstile);
    expect(captchaPageFromEnv(production)).toMatchObject({
      origin: 'https://check.coasys.id',
      siteOrigins: ['https://coasys.id'],
    });
  });

  it.each([
    ['CAPTCHA unset', { CAPTCHA: undefined }],
    ['CAPTCHA empty', { CAPTCHA: '' }],
    ['an unknown CAPTCHA', { CAPTCHA: 'none' }],
    ['CAPTCHA=off', { CAPTCHA: 'off' }],
    ['no secret', { TURNSTILE_SECRET_KEY: undefined }],
    ['no site key', { TURNSTILE_SITE_KEY: undefined }],
    ['a site key placeholder', { TURNSTILE_SITE_KEY: 'REPLACE_WITH_TURNSTILE_SITE_KEY' }],
    ['a test secret', { TURNSTILE_SECRET_KEY: TEST_SECRET }],
    ['a test site key', { TURNSTILE_SITE_KEY: '1x00000000000000000000AA' }],
    ['no page origin', { CAPTCHA_PAGE_ORIGIN: undefined }],
    ['a page origin over http', { CAPTCHA_PAGE_ORIGIN: 'http://check.coasys.id' }],
    ['a page origin with a path', { CAPTCHA_PAGE_ORIGIN: 'https://check.coasys.id/x' }],
    ['the page on the site’s origin', { CAPTCHA_PAGE_ORIGIN: 'https://coasys.id' }],
    ['no site origins', { CAPTCHA_SITE_ORIGINS: '' }],
    ['a wildcard site origin', { CAPTCHA_SITE_ORIGINS: 'https://*.coasys.id' }],
    ['loopback in production', { CAPTCHA_SITE_ORIGINS: 'http://localhost:5173' }],
  ])('refuses %s in production', (_name, change) => {
    expect(() => captchaFromEnv({ ...production, ...change })).toThrow();
  });

  it('allows off and test keys only in development with the log sender', () => {
    expect(captchaFromEnv({ ...development, CAPTCHA: 'off' })).toBeNull();
    expect(captchaFromEnv({ ...development, TURNSTILE_SECRET_KEY: TEST_SECRET })?.uniqueTokens).toBe(false);
    for (const change of [{ CAPTCHA: 'off' }, { TURNSTILE_SECRET_KEY: TEST_SECRET }]) {
      for (const deployed of [{ EMAIL_SENDER: 'http' }, { EMAIL_SENDER: 'allowlist' }, { ENVIRONMENT: 'dev' }]) {
        expect(() => captchaFromEnv({ ...development, ...change, ...deployed })).toThrow();
      }
    }
  });

  it('knows the test keys', () => {
    for (const key of ['1x00000000000000000000AA', '3x00000000000000000000FF', '2x0000000000000000000000000000000AA']) {
      expect(isTurnstileTestKey(key)).toBe(true);
    }
    expect(isTurnstileTestKey('0x4AAAAAAAexample')).toBe(false);
  });
});
