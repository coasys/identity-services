import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import worker from '../index';
import type { Env } from '../env';
import { RUST_NOTES } from './test-vectors';
import { createOpenAPIApp } from '../openapi';
import { createVouchRoutes } from './routes';
import { errorHandler } from '../middleware/error-handler';
import { resetRateLimitCounters } from '../middleware/rate-limit';
import type { EmailMessage, EmailSender } from '../lib/email-sender';
import { verifyNote, type VouchNote } from './note';
import {
  emailHmac,
  MAX_SENDS_PER_HOUR,
  purgeVouching,
  VouchService,
  vouchConfig,
} from './service';

const testEnv = env as unknown as Env;
const STORE = 'test-store-credential';
const ADMIN = 'test-vouch-admin-token';
const DELAY_MS = Number(testEnv.VOUCH_START_DELAY_MS);
const KEY = RUST_NOTES[0]!.multikey; // the vouching key from VOUCH_SIGNING_KEY in vitest.config.mts

const EMAIL = 'Person@Example.org';
const DID_A = 'did:scid:coasys:1:zQmAlice';
const DID_B = 'did:scid:coasys:1:zQmBob';

/** A test fake: keeps the mail instead of sending it. */
class RecordingSender implements EmailSender {
  sent: EmailMessage[] = [];
  async send(message: EmailMessage) {
    this.sent.push(message);
  }
  lastCode(): string {
    const last = this.sent.at(-1);
    const match = last?.text.match(/\b(\d{6})\b/);
    if (!match) throw new Error('no code mailed');
    return match[1]!;
  }
}

let mail: RecordingSender;
let app: ReturnType<typeof createOpenAPIApp>;

function makeApp(sender: EmailSender) {
  const a = createOpenAPIApp();
  a.onError(errorHandler);
  a.route('/api/vouch', createVouchRoutes(() => sender));
  return a;
}

async function call(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
  useEnv: Env = testEnv,
) {
  const ctx = createExecutionContext();
  const res = await app.request(
    `http://localhost/api/vouch${path}`,
    {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    useEnv,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

const start = (email: string, did: string) => call('POST', '/email/start', { email, did });
const verify = (email: string, did: string, code: string) =>
  call('POST', '/email/verify', { email, did, code });
const redeem = (token: string, did: string, credential = STORE) =>
  call('POST', '/redeem', { token, did }, { Authorization: `Bearer ${credential}` });
const remove = (did: string, credential?: string) =>
  call(
    'DELETE',
    `/${encodeURIComponent(did)}`,
    undefined,
    credential ? { Authorization: `Bearer ${credential}` } : {},
  );

/** start + verify with the mailed code: the token. */
async function tokenFor(email: string, did: string): Promise<string> {
  expect((await start(email, did)).status).toBe(202);
  const res = await verify(email, did, mail.lastCode());
  expect(res.status).toBe(200);
  return res.body.token as string;
}

/** Every value of every row of the vouching tables, as text. */
const VOUCH_TABLES = ['vouch_checks', 'vouch_sends', 'vouch_tokens', 'vouches'];

async function allVouchRows(): Promise<string> {
  const out: unknown[] = [];
  for (const table of VOUCH_TABLES) {
    const { results } = await testEnv.DB.prepare(`SELECT * FROM ${table}`).all();
    out.push(...results);
  }
  return JSON.stringify(out);
}

const wrongCode = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

beforeEach(async () => {
  await testEnv.DB.batch(
    VOUCH_TABLES.map((table) => testEnv.DB.prepare(`DELETE FROM ${table}`)),
  );
  resetRateLimitCounters();
  mail = new RecordingSender();
  app = makeApp(mail);
});

describe('POST /api/vouch/email/start', () => {
  it('answers 202 {} and mails a 6-digit code to the address', async () => {
    const res = await start(EMAIL, DID_A);
    expect(res.status).toBe(202);
    expect(res.body).toEqual({});
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe(EMAIL);
    expect(mail.lastCode()).toMatch(/^\d{6}$/);
  });

  it('answers a known and an unknown address alike, after the same fixed delay', async () => {
    // Make EMAIL known: it vouches DID_A.
    await redeem(await tokenFor(EMAIL, DID_A), DID_A);
    mail.sent = [];

    const timed = async (email: string) => {
      const t0 = Date.now();
      const res = await start(email, DID_B);
      return { res, ms: Date.now() - t0 };
    };
    const known = await timed(EMAIL);
    const unknown = await timed('stranger@example.org');

    for (const { res, ms } of [known, unknown]) {
      expect(res.status).toBe(202);
      expect(res.body).toEqual({});
      expect(ms).toBeGreaterThanOrEqual(DELAY_MS - 5);
    }
    expect([...known.res.headers.keys()].sort()).toEqual([...unknown.res.headers.keys()].sort());
    // Both got a code: start never looks at whether an address vouches.
    expect(mail.sent.map((m) => m.to)).toEqual([EMAIL, 'stranger@example.org']);
  });

  it('stops mailing an address past its hourly cap, still answering 202', async () => {
    for (let i = 0; i < MAX_SENDS_PER_HOUR + 2; i++) {
      expect((await start(EMAIL, DID_A)).status).toBe(202);
    }
    expect(mail.sent).toHaveLength(MAX_SENDS_PER_HOUR);
    // An hour later the cap is open again.
    await testEnv.DB.prepare('UPDATE vouch_sends SET window_start = window_start - 3600001').run();
    await start(EMAIL, DID_A);
    expect(mail.sent).toHaveLength(MAX_SENDS_PER_HOUR + 1);
  });

  it('stops mailing anyone past the total hourly cap, still answering 202', async () => {
    const capped = { ...testEnv, VOUCH_MAX_SENDS_PER_HOUR: '3' };
    const warnings: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => void warnings.push(a.join(' ')));
    for (let i = 0; i < 5; i++) {
      const res = await call('POST', '/email/start', { email: `p${i}@example.org`, did: DID_A }, {}, capped);
      expect(res.status).toBe(202);
    }
    expect(mail.sent.map((m) => m.to)).toEqual(['p0@example.org', 'p1@example.org', 'p2@example.org']);
    // One line when the cap is reached, not one for each refused send, and no address in it.
    expect(warnings).toHaveLength(1);
    expect(JSON.parse(warnings[0]!)).toEqual({
      level: 'warn',
      msg: 'vouch: the hourly cap on code mails is reached; no code mail goes out until the hour ends',
      maxSendsPerHour: 3,
    });
    // An hour later the total is open again.
    await testEnv.DB.prepare('UPDATE vouch_sends SET window_start = window_start - 3600001').run();
    await call('POST', '/email/start', { email: 'p5@example.org', did: DID_A }, {}, capped);
    expect(mail.sent).toHaveLength(4);
  });

  it('refuses a body that is not an address and a DID', async () => {
    expect((await call('POST', '/email/start', { email: 'nope', did: DID_A })).status).toBe(400);
    expect((await call('POST', '/email/start', { email: EMAIL, did: 'alice' })).status).toBe(400);
    expect(mail.sent).toHaveLength(0);
  });

  it('answers 503 vouch-unavailable when mail is not configured', async () => {
    // The app under test injects its sender; the real worker reads EMAIL_SENDER.
    const ctx = createExecutionContext();
    const real = await worker.fetch(
      new Request('http://localhost/api/vouch/email/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: EMAIL, did: DID_A }),
      }),
      { ...testEnv, EMAIL_SENDER: undefined },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(real.status).toBe(503);
    expect(await real.json()).toEqual({ error: 'vouch-unavailable' });
  });
});

describe('POST /api/vouch/email/verify', () => {
  it('gives a token for the right code, and the code works once', async () => {
    await start(EMAIL, DID_A);
    const code = mail.lastCode();
    const res = await verify(EMAIL, DID_A, code);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(['token']);
    expect(res.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Spent: the same code again is no check in progress.
    expect(await verify(EMAIL, DID_A, code)).toMatchObject({ status: 410, body: { error: 'expired' } });
  });

  it('treats the address case-insensitively', async () => {
    await start(EMAIL, DID_A);
    expect((await verify(EMAIL.toUpperCase(), DID_A, mail.lastCode())).status).toBe(200);
  });

  it('binds the code to the DID it was sent for', async () => {
    await start(EMAIL, DID_A);
    expect((await verify(EMAIL, DID_B, mail.lastCode())).status).toBe(410);
  });

  it('counts wrong codes: 400 triesLeft 4…1, the fifth is 429 tries, and the code is spent', async () => {
    await start(EMAIL, DID_A);
    const code = mail.lastCode();
    for (const left of [4, 3, 2, 1]) {
      expect(await verify(EMAIL, DID_A, wrongCode(code))).toEqual(
        expect.objectContaining({ status: 400, body: { error: 'code', triesLeft: left } }),
      );
    }
    expect(await verify(EMAIL, DID_A, wrongCode(code))).toMatchObject({ status: 429, body: { error: 'tries' } });
    // Even the right code is refused now.
    expect(await verify(EMAIL, DID_A, code)).toMatchObject({ status: 429, body: { error: 'tries' } });

    // Starting again gives a new code and new tries.
    await start(EMAIL, DID_A);
    expect((await verify(EMAIL, DID_A, mail.lastCode())).status).toBe(200);
  });

  it('cannot pass the try limit with parallel guesses', async () => {
    await start(EMAIL, DID_A);
    const code = mail.lastCode();
    const guesses = await Promise.all(
      Array.from({ length: 12 }, () => verify(EMAIL, DID_A, wrongCode(code))),
    );
    expect(guesses.filter((g) => g.status === 400)).toHaveLength(4);
    expect(guesses.filter((g) => g.status === 429)).toHaveLength(8);
  });

  it('answers 410 expired for a code past 30 minutes, and for no code at all', async () => {
    expect(await verify(EMAIL, DID_A, '123456')).toMatchObject({ status: 410, body: { error: 'expired' } });
    await start(EMAIL, DID_A);
    await testEnv.DB.prepare('UPDATE vouch_checks SET expires_at = ?').bind(Date.now() - 1).run();
    expect(await verify(EMAIL, DID_A, mail.lastCode())).toMatchObject({
      status: 410,
      body: { error: 'expired' },
    });
  });

  it('answers 409 already-vouched when the address vouches another identity (after the right code only)', async () => {
    await redeem(await tokenFor(EMAIL, DID_A), DID_A);
    await start(EMAIL, DID_B);
    const code = mail.lastCode();
    expect((await verify(EMAIL, DID_B, wrongCode(code))).status).toBe(400);
    expect(await verify(EMAIL, DID_B, code)).toMatchObject({
      status: 409,
      body: { error: 'already-vouched' },
    });
    // The same identity again is fine.
    expect((await verify(EMAIL, DID_A, '000000')).status).toBe(410);
    await tokenFor(EMAIL, DID_A);
  });
});

describe('the aliases of one mailbox', () => {
  const ALIASES = ['john.smith+one@gmail.com', 'JohnSmith@googlemail.com', 'j.ohnsmith@gmail.com'] as const;

  it('vouch one identity', async () => {
    await redeem(await tokenFor(ALIASES[0], DID_A), DID_A);
    for (const alias of ALIASES) {
      await start(alias, DID_B);
      expect(await verify(alias, DID_B, mail.lastCode())).toMatchObject({
        status: 409,
        body: { error: 'already-vouched' },
      });
    }
  });

  it('share the hourly cap, and each mail goes to the address as typed', async () => {
    for (let i = 0; i < MAX_SENDS_PER_HOUR + 2; i++) await start(ALIASES[i % 3]!, DID_A);
    expect(mail.sent).toHaveLength(MAX_SENDS_PER_HOUR);
    expect(mail.sent.slice(0, 3).map((m) => m.to)).toEqual([...ALIASES]);
  });

  it('are different identities where a tag may be a mailbox of its own', async () => {
    await redeem(await tokenFor('john+a@example.org', DID_A), DID_A);
    expect((await redeem(await tokenFor('john+b@example.org', DID_B), DID_B)).status).toBe(200);
  });
});

describe('GET /api/vouch/key', () => {
  it('answers the vouching multikey and its did:key', async () => {
    const res = await call('GET', '/key');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ keyId: `did:key:${KEY}`, publicKeyMultibase: KEY });
    expect(res.body.publicKeyMultibase.startsWith('z6Mk')).toBe(true);
  });
});

describe('POST /api/vouch/redeem', () => {
  it('refuses any credential but the store’s', async () => {
    const token = await tokenFor(EMAIL, DID_A);
    expect((await redeem(token, DID_A, 'wrong')).status).toBe(401);
    expect((await redeem(token, DID_A, ADMIN)).status).toBe(401);
    const bare = await call('POST', '/redeem', { token, did: DID_A });
    expect(bare.status).toBe(401);
    // Nothing was spent by the refusals.
    expect((await redeem(token, DID_A)).status).toBe(200);
  });

  it('accepts the previous store credential only while VOUCH_STORE_CREDENTIAL_PREVIOUS names it', async () => {
    const NEXT = 'next-store-credential';
    const rotating = { ...testEnv, VOUCH_STORE_CREDENTIAL: NEXT, VOUCH_STORE_CREDENTIAL_PREVIOUS: STORE };
    const rotated = { ...testEnv, VOUCH_STORE_CREDENTIAL: NEXT };
    const redeemIn = (useEnv: Env, token: string, credential: string) =>
      call('POST', '/redeem', { token, did: DID_A }, { Authorization: `Bearer ${credential}` }, useEnv);
    const removeIn = (useEnv: Env, credential: string) =>
      call('DELETE', `/${encodeURIComponent(DID_B)}`, undefined, { Authorization: `Bearer ${credential}` }, useEnv);

    const token = await tokenFor(EMAIL, DID_A);
    // During the rotation both work, for redeem and DELETE.
    expect((await redeemIn(rotating, token, STORE)).status).toBe(200);
    expect((await redeemIn(rotating, token, NEXT)).status).toBe(200);
    expect((await removeIn(rotating, STORE)).status).toBe(200);
    expect((await removeIn(rotating, NEXT)).status).toBe(200);
    expect((await redeemIn(rotating, token, 'wrong')).status).toBe(401);
    // After it, the old one is refused.
    expect((await redeemIn(rotated, token, STORE)).status).toBe(401);
    expect((await removeIn(rotated, STORE)).status).toBe(401);
    expect((await redeemIn(rotated, token, NEXT)).status).toBe(200);
  });

  it('answers a note signed by the vouching key that verify_note accepts', async () => {
    const before = Math.floor(Date.now() / 1000);
    const res = await redeem(await tokenFor(EMAIL, DID_A), DID_A);
    expect(res.status).toBe(200);
    const note = res.body as VouchNote;
    expect(Object.keys(note).sort()).toEqual(['did', 'method', 'sig', 'time', 'voucher']);
    expect(note.did).toBe(DID_A);
    expect(note.method).toBe('email');
    expect(note.voucher).toBe(`did:key:${KEY}`);
    expect(note.time).toBeGreaterThanOrEqual(before);
    expect(note.time).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
    expect(await verifyNote(note, [KEY])).toBe(true);
  });

  it('answers the same note when the same token is redeemed again for the same DID, even after expiry', async () => {
    const token = await tokenFor(EMAIL, DID_A);
    const first = await redeem(token, DID_A);
    const second = await redeem(token, DID_A);
    expect(second).toMatchObject({ status: 200, body: first.body });
    await testEnv.DB.prepare('UPDATE vouch_tokens SET expires_at = ?').bind(Date.now() - 1).run();
    expect(await redeem(token, DID_A)).toMatchObject({ status: 200, body: first.body });
    // Only one vouch exists.
    const { results } = await testEnv.DB.prepare('SELECT did FROM vouches').all();
    expect(results).toEqual([{ did: DID_A }]);
  });

  it('answers 410 for an unknown token, a token for another DID, and an expired one', async () => {
    expect((await redeem('not-a-token', DID_A)).status).toBe(410);
    const token = await tokenFor(EMAIL, DID_A);
    expect((await redeem(token, DID_B)).status).toBe(410);
    await testEnv.DB.prepare('UPDATE vouch_tokens SET expires_at = ?').bind(Date.now() - 1).run();
    expect((await redeem(token, DID_A)).status).toBe(410);
  });

  it('a redeemed token is spent for every other DID', async () => {
    const token = await tokenFor(EMAIL, DID_A);
    expect((await redeem(token, DID_A)).status).toBe(200);
    expect((await redeem(token, DID_B)).status).toBe(410);
  });

  it('answers 409 when the address vouched another identity between verify and redeem', async () => {
    const tokenA = await tokenFor(EMAIL, DID_A);
    const tokenB = await tokenFor(EMAIL, DID_B);
    expect((await redeem(tokenA, DID_A)).status).toBe(200);
    expect(await redeem(tokenB, DID_B)).toMatchObject({ status: 409, body: { error: 'already-vouched' } });
  });

  it('a second token for the same address and identity answers the same note', async () => {
    const first = await redeem(await tokenFor(EMAIL, DID_A), DID_A);
    const second = await redeem(await tokenFor(EMAIL, DID_A), DID_A);
    expect(second.body).toEqual(first.body);
  });

  it('parallel redeems of one token answer one note', async () => {
    const token = await tokenFor(EMAIL, DID_A);
    const answers = await Promise.all(Array.from({ length: 5 }, () => redeem(token, DID_A)));
    for (const a of answers) expect(a).toMatchObject({ status: 200, body: answers[0]!.body });
  });
});

describe('DELETE /api/vouch/{did}', () => {
  it('needs the store credential or the admin token', async () => {
    expect((await remove(DID_A)).status).toBe(401);
    expect((await remove(DID_A, 'wrong')).status).toBe(401);
    expect(await remove(DID_A, STORE)).toMatchObject({ status: 200, body: { removed: 0 } });
    expect(await remove(DID_A, ADMIN)).toMatchObject({ status: 200, body: { removed: 0 } });
  });

  it('frees the address for another identity and spends the DID’s tokens', async () => {
    const token = await tokenFor(EMAIL, DID_A);
    await redeem(token, DID_A);
    const pending = await tokenFor(EMAIL, DID_A);
    expect(await remove(DID_A, ADMIN)).toMatchObject({ status: 200, body: { removed: 1 } });
    expect((await redeem(token, DID_A)).status).toBe(410);
    expect((await redeem(pending, DID_A)).status).toBe(410);
    const note = await redeem(await tokenFor(EMAIL, DID_B), DID_B);
    expect(note.status).toBe(200);
    expect(note.body.did).toBe(DID_B);
  });

  it('without an admin token configured, only the store credential works', async () => {
    const noAdmin = { ...testEnv, VOUCH_ADMIN_TOKEN: undefined };
    expect((await call('DELETE', `/${encodeURIComponent(DID_A)}`, undefined, { Authorization: `Bearer ${ADMIN}` }, noAdmin)).status).toBe(401);
    expect((await call('DELETE', `/${encodeURIComponent(DID_A)}`, undefined, { Authorization: `Bearer ${STORE}` }, noAdmin)).status).toBe(200);
  });
});

describe('what the database keeps', () => {
  it('holds no address, no code and no token; the address only as HMAC-SHA256(VOUCH_SECRET, canonicalEmail(email))', async () => {
    await start(EMAIL, DID_A);
    const code = mail.lastCode();
    const { body } = await verify(EMAIL, DID_A, code);
    const token = body.token as string;
    await redeem(token, DID_A);
    await start(EMAIL, DID_A); // a check in progress, too

    const rows = (await allVouchRows()).toLowerCase();
    expect(rows).not.toContain('person');
    expect(rows).not.toContain('example.org');
    expect(rows).not.toContain(token.toLowerCase());
    expect(rows).not.toContain(mail.lastCode());

    const expected = await emailHmac(testEnv.VOUCH_SECRET!, EMAIL);
    const viaWebCrypto = await crypto.subtle
      .importKey('raw', new TextEncoder().encode(testEnv.VOUCH_SECRET!), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
      .then((k) => crypto.subtle.sign('HMAC', k, new TextEncoder().encode('person@example.org')))
      .then((b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join(''));
    expect(expected).toBe(viaWebCrypto);
    const { results } = await testEnv.DB.prepare('SELECT email_hmac, did FROM vouches').all();
    expect(results).toEqual([{ email_hmac: viaWebCrypto, did: DID_A }]);
  });

  it('the cron purge drops expired checks, unredeemed expired tokens and old counters, and keeps vouches', async () => {
    const redeemed = await tokenFor(EMAIL, DID_A);
    await redeem(redeemed, DID_A);
    await tokenFor(EMAIL, DID_A); // unredeemed
    await start('other@example.org', DID_B); // a check
    const past = Date.now() - 2 * 3600_000;
    await testEnv.DB.prepare('UPDATE vouch_tokens SET expires_at = ?').bind(past).run();
    await testEnv.DB.prepare('UPDATE vouch_checks SET expires_at = ?').bind(past).run();
    await testEnv.DB.prepare('UPDATE vouch_sends SET window_start = ?').bind(past).run();

    await purgeVouching(testEnv);

    const count = async (table: string) =>
      (await testEnv.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
    expect(await count('vouch_checks')).toBe(0);
    expect(await count('vouch_sends')).toBe(0);
    expect(await count('vouch_tokens')).toBe(1); // the redeemed one keeps its note
    expect(await count('vouches')).toBe(1);
    // The redeemed token still answers its note.
    expect((await redeem(redeemed, DID_A)).status).toBe(200);
  });

  it('the cron purge does nothing when vouching is not configured', async () => {
    await expect(purgeVouching({ ...testEnv, VOUCH_SECRET: undefined })).resolves.toBeUndefined();
  });
});

describe('configuration', () => {
  it('answers 503 vouch-unavailable on every route when a secret is missing or bad', async () => {
    for (const broken of [
      { VOUCH_SECRET: undefined },
      { VOUCH_SECRET: 'short' },
      { VOUCH_SIGNING_KEY: 'not-hex' },
      { VOUCH_STORE_CREDENTIAL: undefined },
    ]) {
      const e = { ...testEnv, ...broken } as Env;
      for (const [method, path, body] of [
        ['POST', '/email/start', { email: EMAIL, did: DID_A }],
        ['POST', '/email/verify', { email: EMAIL, did: DID_A, code: '123456' }],
        ['GET', '/key', undefined],
        ['POST', '/redeem', { token: 't', did: DID_A }],
        ['DELETE', `/${encodeURIComponent(DID_A)}`, undefined],
      ] as const) {
        const res = await call(method, path, body, { Authorization: `Bearer ${STORE}` }, e);
        expect(res, `${method} ${path} with ${JSON.stringify(broken)}`).toMatchObject({
          status: 503,
          body: { error: 'vouch-unavailable' },
        });
      }
    }
    expect(mail.sent).toHaveLength(0);
  });

  it('falls back to the default delay for a bad VOUCH_START_DELAY_MS', async () => {
    const config = await vouchConfig({ ...testEnv, VOUCH_START_DELAY_MS: 'soon' });
    expect(config.startDelayMs).toBe(1500);
  });

  it('limits one client to 20 email-check requests a minute', async () => {
    const answers = [];
    for (let i = 0; i < 21; i++) answers.push((await verify(EMAIL, DID_A, '123456')).status);
    expect(answers.slice(0, 20).every((s) => s === 410)).toBe(true);
    expect(answers[20]).toBe(429);
  });
});

describe('the deployed wiring (worker.fetch, log sender)', () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
  });
  afterEach(() => vi.restoreAllMocks());

  async function fetchWorker(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      testEnv,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    return res;
  }

  it('runs the whole check through /api/vouch and documents it in the OpenAPI spec', async () => {
    const started = await fetchWorker('POST', '/api/vouch/email/start', { email: EMAIL, did: DID_A });
    expect(started.status).toBe(202);
    const line = logs.find((l) => l.includes('log sender'));
    const code = line?.match(/code is (\d{6})/)?.[1];
    expect(code).toMatch(/^\d{6}$/);

    const verified = await fetchWorker('POST', '/api/vouch/email/verify', { email: EMAIL, did: DID_A, code });
    expect(verified.status).toBe(200);
    const { token } = (await verified.json()) as { token: string };
    const redeemed = await fetchWorker('POST', '/api/vouch/redeem', { token, did: DID_A }, {
      Authorization: `Bearer ${STORE}`,
    });
    expect(redeemed.status).toBe(200);
    expect(await verifyNote((await redeemed.json()) as VouchNote, [KEY])).toBe(true);

    const spec = (await (await fetchWorker('GET', '/api/openapi.json')).json()) as {
      paths: Record<string, unknown>;
    };
    for (const path of ['/api/vouch/email/start', '/api/vouch/email/verify', '/api/vouch/key', '/api/vouch/redeem', '/api/vouch/{did}']) {
      expect(spec.paths).toHaveProperty([path]);
    }
  });

  it('start → verify → redeem at the Rust vector’s time gives the Rust core’s note exactly', async () => {
    const vector = RUST_NOTES[0]!;
    const config = await vouchConfig(testEnv);
    expect(config.key.multikey).toBe(vector.multikey);
    const service = new VouchService(testEnv, config, () => vector.note.time * 1000);
    const mailed = await service.start(EMAIL, vector.note.did);
    const verified = await service.verify(EMAIL, vector.note.did, mailed!.code);
    expect(verified.kind).toBe('token');
    const redeemed = await service.redeem((verified as { token: string }).token, vector.note.did);
    expect(redeemed).toEqual({ kind: 'note', note: vector.note });
  });
});

describe('the total hourly cap and the address cap', () => {
  const hmacOf = (email: string) => emailHmac(testEnv.VOUCH_SECRET!, email);
  const sendsRow = async (key: string) =>
    testEnv.DB.prepare('SELECT count FROM vouch_sends WHERE email_hmac = ?').bind(key).first<{ count: number }>();

  it('does not use up the address sends when the total cap refuses', async () => {
    const capped = { ...testEnv, VOUCH_MAX_SENDS_PER_HOUR: '1' };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await call('POST', '/email/start', { email: 'first@example.org', did: DID_A }, {}, capped);
    for (let i = 0; i < 4; i++) {
      await call('POST', '/email/start', { email: 'second@example.org', did: DID_A }, {}, capped);
    }
    expect(mail.sent.map((m) => m.to)).toEqual(['first@example.org']);
    expect(await sendsRow(await hmacOf('second@example.org'))).toBeNull();
    // The cap rises: the address still has all its own sends.
    const open = { ...testEnv, VOUCH_MAX_SENDS_PER_HOUR: '100' };
    for (let i = 0; i < MAX_SENDS_PER_HOUR + 1; i++) {
      await call('POST', '/email/start', { email: 'second@example.org', did: DID_A }, {}, open);
    }
    expect(mail.sent.filter((m) => m.to === 'second@example.org')).toHaveLength(MAX_SENDS_PER_HOUR);
  });

  it('does not use up the total when the address cap refuses', async () => {
    for (let i = 0; i < MAX_SENDS_PER_HOUR + 3; i++) await start(EMAIL, DID_A);
    expect(mail.sent).toHaveLength(MAX_SENDS_PER_HOUR);
    expect((await sendsRow('all'))?.count).toBe(MAX_SENDS_PER_HOUR);
  });
});

describe('a repeated redeem after a key rotation', () => {
  const NEW_SEED = '11'.repeat(32);

  it('answers a note signed again with the current key, and keeps answering it', async () => {
    const token = await tokenFor(EMAIL, DID_A);
    const first = await redeem(token, DID_A);
    expect(first.status).toBe(200);
    expect(first.body.voucher).toBe(`did:key:${KEY}`);

    const rotated = { ...testEnv, VOUCH_SIGNING_KEY: NEW_SEED };
    const newKey = await (await import('./note')).vouchingKeyFromSeed(NEW_SEED);
    const again = await call('POST', '/redeem', { token, did: DID_A }, { Authorization: `Bearer ${STORE}` }, rotated);
    expect(again.status).toBe(200);
    const note = again.body as VouchNote;
    expect(note.voucher).toBe(newKey.did);
    expect(note.did).toBe(DID_A);
    expect(note.time).toBe((first.body as VouchNote).time);
    expect(await verifyNote(note, [newKey.multikey])).toBe(true);
    expect(await verifyNote(note, [KEY])).toBe(false);

    // The same token again, same key: the same note. The vouch row holds it too.
    const third = await call('POST', '/redeem', { token, did: DID_A }, { Authorization: `Bearer ${STORE}` }, rotated);
    expect(third.body).toEqual(note);
    const row = await testEnv.DB.prepare('SELECT note FROM vouches').first<{ note: string }>();
    expect(JSON.parse(row!.note)).toEqual(note);
    // A new token for the same DID gets the new note as well.
    const next = await tokenFor(EMAIL, DID_A);
    const viaNew = await call('POST', '/redeem', { token: next, did: DID_A }, { Authorization: `Bearer ${STORE}` }, rotated);
    expect(viaNew.body).toEqual(note);
  });
});

describe('vouchConfig outside development', () => {
  const OTHER_SEED = '22'.repeat(32);
  const deployed = (over: Partial<Env>): Env => ({ ...testEnv, VOUCH_SIGNING_KEY: OTHER_SEED, EMAIL_SENDER: 'http', ...over });

  it('refuses the public test signing key', async () => {
    for (const environment of ['dev', 'staging', 'production']) {
      await expect(vouchConfig({ ...testEnv, ENVIRONMENT: environment })).rejects.toThrow(/public test key/);
    }
    await expect(vouchConfig(testEnv)).resolves.toBeTruthy();
  });

  it('refuses EMAIL_SENDER=log on staging and production', async () => {
    for (const environment of ['staging', 'production', 'unknown']) {
      await expect(vouchConfig(deployed({ ENVIRONMENT: environment, EMAIL_SENDER: 'log' }))).rejects.toThrow(
        /EMAIL_SENDER=log/,
      );
    }
    await expect(vouchConfig(deployed({ ENVIRONMENT: 'staging' }))).resolves.toBeTruthy();
    await expect(vouchConfig(deployed({ ENVIRONMENT: 'production' }))).resolves.toBeTruthy();
  });

  it('answers 503 vouch-unavailable on the key route', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await call('GET', '/key', undefined, {}, { ...testEnv, ENVIRONMENT: 'production' });
    expect(res.status).toBe(503);
  });
});

describe('numeric settings', () => {
  it('treat an empty value as unset', async () => {
    const config = await vouchConfig({ ...testEnv, VOUCH_MAX_SENDS_PER_HOUR: '', VOUCH_START_DELAY_MS: '  ' });
    expect(config.maxSendsPerHour).toBe(100);
    expect(config.startDelayMs).toBe(1500);
    const zero = await vouchConfig({ ...testEnv, VOUCH_MAX_SENDS_PER_HOUR: '0' });
    expect(zero.maxSendsPerHour).toBe(0);
  });
});

describe('the error handler', () => {
  it('answers 400 with the validation shape for a body that is not JSON', async () => {
    const res = await app.request(
      'http://localhost/api/vouch/email/start',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not json' },
      testEnv,
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.error.code).toBe('VALIDATION');
    expect(typeof body.error.message).toBe('string');
  });

  it.each([
    ['a form', { 'Content-Type': 'application/x-www-form-urlencoded' }, 'email=a%40example.org&did=did%3Ax%3A1'],
    ['plain text', { 'Content-Type': 'text/plain' }, JSON.stringify({ email: 'a@example.org', did: 'did:x:1' })],
    ['no content type', {}, JSON.stringify({ email: 'a@example.org', did: 'did:x:1' })],
  ])('answers 415, not 500, to %s, and logs no error', async (_, headers, body) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const request = new Request('http://localhost/api/vouch/email/start', { method: 'POST', headers, body });
    // `fetch` adds text/plain for a string body: drop it for the case without one.
    if (!('Content-Type' in headers)) request.headers.delete('Content-Type');
    const res = await app.request(request, undefined, testEnv);
    const logged = errors.mock.calls.filter((args) => args.map(String).join(' ').includes('unhandled error')).length;
    errors.mockRestore();
    expect(res.status).toBe(415);
    const answer = (await res.json()) as any;
    expect(answer.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
    expect(typeof answer.correlationId).toBe('string');
    expect(logged).toBe(0);
  });

  it('logs no SQL parameter of a database error', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const failing = createOpenAPIApp();
    failing.onError(errorHandler);
    failing.get('/boom', () => {
      const err = new Error('Failed query: select * from "vouches" params: HMAC123,did:scid:coasys:1:zQmSecret,HASH456', {
        cause: Object.assign(new Error('D1_ERROR: SQLITE_BUSY params HMAC123'), { code: 'SQLITE_BUSY' }),
      });
      err.name = 'DrizzleQueryError';
      throw err;
    });
    const res = await failing.request('http://localhost/boom', {}, testEnv);
    expect(res.status).toBe(500);
    const logged = lines.join('\n');
    expect(logged).toContain('DrizzleQueryError');
    expect(logged).toContain('SQLITE_BUSY');
    for (const secret of ['HMAC123', 'zQmSecret', 'HASH456', 'select']) expect(logged).not.toContain(secret);
  });
});
