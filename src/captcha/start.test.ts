import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../env';
import worker from '../index';
import type { EmailMessage } from '../lib/email-sender';
import { errorHandler } from '../middleware/error-handler';
import { resetRateLimitCounters } from '../middleware/rate-limit';
import { createOpenAPIApp } from '../openapi';
import { createVouchRoutes } from '../vouch/routes';
import { purgeCaptcha } from './check';
import { CAPTCHA_ACTION, captchaBinding } from './provider';
import { Turnstile } from './turnstile';

/** `email/start` behind Turnstile, with a fake siteverify that knows the tokens it "issued". */

const testEnv = env as unknown as Env;
const DID = 'did:scid:coasys:1:zQmAlice';
const NONCE = 'n'.repeat(22);

let mail: EmailMessage[];
let issued: Map<string, Record<string, unknown>>;
let siteverify: 'up' | 'down';
let asked: number;

const fetcher = (async (_url: unknown, init?: RequestInit) => {
  asked++;
  if (siteverify === 'down') throw new TypeError('network');
  const { response } = JSON.parse(String(init?.body)) as { response: string };
  // Like the real one shortly after a first use: a repeat still answers success.
  return Response.json(issued.get(response) ?? { success: false, 'error-codes': ['invalid-input-response'] });
}) as typeof fetch;

async function issue(token: string, change: Record<string, unknown> = {}, did = DID, nonce = NONCE) {
  issued.set(token, {
    success: true,
    challenge_ts: new Date().toISOString(),
    hostname: 'check.coasys.id',
    action: CAPTCHA_ACTION,
    cdata: await captchaBinding(did, nonce),
    ...change,
  });
  return { token, nonce };
}

const app = createOpenAPIApp();
app.onError(errorHandler);
app.route(
  '/api/vouch',
  createVouchRoutes(
    () => ({ send: async (message) => void mail.push(message) }),
    () => new Turnstile({ secret: 's', hostname: 'check.coasys.id', action: CAPTCHA_ACTION, fetcher }),
  ),
);

async function start(captcha?: unknown, did = DID, email = 'person@example.org') {
  const ctx = createExecutionContext();
  const res = await app.request(
    'http://localhost/api/vouch/email/start',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, did, captcha }) },
    testEnv,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return { status: res.status, body: (await res.json()) as unknown };
}

const rows = async (table: string) =>
  (await testEnv.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

/** No mail, and no trace of the address: not even its hourly counter moved. */
async function expectNothingHappened() {
  expect(mail).toHaveLength(0);
  expect(await rows('vouch_sends')).toBe(0);
  expect(await rows('vouch_checks')).toBe(0);
}

beforeEach(async () => {
  await testEnv.DB.batch(
    ['captcha_spent', 'vouch_sends', 'vouch_checks'].map((t) => testEnv.DB.prepare(`DELETE FROM ${t}`)),
  );
  resetRateLimitCounters();
  mail = [];
  issued = new Map();
  siteverify = 'up';
  asked = 0;
});

describe('POST /api/vouch/email/start with a captcha', () => {
  it('mails the code for a good token', async () => {
    expect(await start(await issue('good'))).toEqual({ status: 202, body: {} });
    expect(mail).toHaveLength(1);
  });

  it('needs one, and asks no provider without it', async () => {
    expect(await start()).toEqual({ status: 400, body: { error: 'captcha-required' } });
    expect(asked).toBe(0);
    await expectNothingHappened();
  });

  it.each([{ token: '', nonce: NONCE }, { token: 'x'.repeat(2049), nonce: NONCE }, { token: 'x' }, { token: 'x', nonce: 'short' }, 'x'])(
    'refuses a malformed one (%#)',
    async (captcha) => {
      expect((await start(captcha)).status).toBe(400);
      expect(asked).toBe(0);
      await expectNothingHappened();
    },
  );

  it.each([
    ['another host', { hostname: 'evil.example' }],
    ['another action', { action: 'login' }],
    ['an old challenge', { challenge_ts: new Date(Date.now() - 301_000).toISOString() }],
    ['a provider refusal', { success: false, 'error-codes': ['timeout-or-duplicate'] }],
  ])('refuses a token of %s', async (_name, change) => {
    expect(await start(await issue('bad', change))).toEqual({ status: 403, body: { error: 'captcha-invalid' } });
    await expectNothingHappened();
  });

  it('refuses a forged token, one for another DID, and one with another nonce', async () => {
    expect((await start({ token: 'forged', nonce: NONCE })).status).toBe(403);
    expect((await start(await issue('stolen', {}, 'did:scid:coasys:1:zQmBob'))).status).toBe(403);
    await issue('mine');
    expect((await start({ token: 'mine', nonce: 'o'.repeat(22) })).status).toBe(403);
    await expectNothingHappened();
  });

  it('takes a token once, although siteverify still accepts the repeat', async () => {
    const captcha = await issue('once');
    expect((await start(captcha)).status).toBe(202);
    expect(await start(captcha)).toEqual({ status: 403, body: { error: 'captcha-invalid' } });
    expect(mail).toHaveLength(1);
  });

  it('takes a token once among parallel requests', async () => {
    const captcha = await issue('race');
    const answers = await Promise.all(Array.from({ length: 6 }, () => start(captcha)));
    expect(answers.filter((a) => a.status === 202)).toHaveLength(1);
    expect(answers.filter((a) => a.status === 403)).toHaveLength(5);
    expect(mail).toHaveLength(1);
  });

  it('stays closed when siteverify cannot be reached, and the token stays good', async () => {
    const captcha = await issue('later');
    siteverify = 'down';
    expect(await start(captcha)).toEqual({ status: 503, body: { error: 'captcha-unavailable' } });
    await expectNothingHappened();
    siteverify = 'up';
    expect((await start(captcha)).status).toBe(202);
  });

  it('keeps no token, only its hash, and forgets it in the cron purge', async () => {
    await start(await issue('secret-token'));
    const { results } = await testEnv.DB.prepare('SELECT * FROM captcha_spent').all();
    expect(results).toHaveLength(1);
    expect(JSON.stringify(results)).not.toContain('secret-token');
    await purgeCaptcha(testEnv);
    expect(await rows('captcha_spent')).toBe(1);
    await testEnv.DB.prepare('UPDATE captcha_spent SET expires_at = ?').bind(Date.now() - 1).run();
    await purgeCaptcha(testEnv);
    expect(await rows('captcha_spent')).toBe(0);
  });
});

describe('the deployed wiring', () => {
  it.each([
    ['CAPTCHA unset', { CAPTCHA: undefined }],
    ['CAPTCHA=off with a real mail sender', { ENVIRONMENT: 'production' }],
    ['CAPTCHA=turnstile without keys', { CAPTCHA: 'turnstile' }],
  ])('refuses every start with %s', async (_name, change) => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request('http://localhost/api/vouch/email/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'person@example.org', did: DID, captcha: { token: 't', nonce: NONCE } }),
      }),
      { ...testEnv, ...change },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'vouch-unavailable' });
  });
});
