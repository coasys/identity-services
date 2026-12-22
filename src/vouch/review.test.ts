import { createExecutionContext, env as testEnv, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import worker from '../index';
import { resetRateLimitCounters } from '../middleware/rate-limit';
import { VouchService, vouchConfig } from './service';

// Tests of the review of #1. The races do not depend on luck: `holdBefore` stops one
// statement until another call is done.

const env = testEnv as unknown as Env;
const ALICE = 'did:scid:alice';
const BOB = 'did:scid:bob';
const MAIL = 'p@example.org';
const OTHER_KEY = '03'.repeat(32);

const service = async (e: Env = env, now?: () => number) => new VouchService(e, await vouchConfig(e), now);

/** An environment that runs `before` once, just before the first statement that matches. */
function holdBefore(match: RegExp, before: () => Promise<void>): Env {
  let done = false;
  const wrap = (statement: D1PreparedStatement, sql: string): D1PreparedStatement =>
    new Proxy(statement, {
      get(target, key) {
        if (key === 'bind') return (...args: unknown[]) => wrap(target.bind(...args), sql);
        const value = Reflect.get(target, key, target);
        if (typeof value !== 'function') return value;
        return async (...args: unknown[]) => {
          if (!done && match.test(sql)) {
            done = true;
            await before();
          }
          return value.apply(target, args);
        };
      },
    });
  const DB = new Proxy(env.DB, {
    get(target, key) {
      if (key === 'prepare') return (sql: string) => wrap(target.prepare(sql), sql);
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { ...env, DB };
}

async function request(path: string, init: RequestInit = {}, e: Env = env): Promise<Response> {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(`http://localhost${path}`, init), e, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

const post = (path: string, body: string, e?: Env) =>
  request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }, e);

/** Starts a check and gives its code. */
async function startCode(s: VouchService, did: string, mail = MAIL): Promise<string> {
  const started = await s.start(mail, did);
  if (!started) throw new Error('no code was sent');
  return started.code;
}

/** Starts and verifies a check and gives its token. */
async function tokenFor(s: VouchService, did: string, mail = MAIL): Promise<string> {
  const verified = await s.verify(mail, did, await startCode(s, did, mail));
  if (verified.kind !== 'token') throw new Error(`no token: ${verified.kind}`);
  return verified.token;
}

beforeEach(async () => {
  resetRateLimitCounters();
  for (const table of ['vouch_checks', 'vouch_sends', 'vouch_tokens', 'vouches']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('races', () => {
  it('gives one token when the right code comes four times at once', async () => {
    const s = await service();
    const code = await startCode(s, ALICE);
    const results = await Promise.all([1, 2, 3, 4].map(() => s.verify(MAIL, ALICE, code)));
    expect(results.filter((result) => result.kind === 'token')).toHaveLength(1);
  });

  it('keeps a new code that replaces the old one during a verify', async () => {
    const s = await service();
    const oldCode = await startCode(s, ALICE);
    let newCode: string | undefined;
    const held = await service(
      holdBefore(/^delete from "vouch_checks"/i, async () => {
        newCode = await startCode(s, ALICE);
      }),
    );
    await held.verify(MAIL, ALICE, oldCode);
    if (!newCode) throw new Error('the verify was not held');
    expect((await s.verify(MAIL, ALICE, newCode)).kind).toBe('token');
  });

  it('writes no vouch when DELETE runs during a redeem', async () => {
    const s = await service();
    const token = await tokenFor(s, ALICE);
    let held = false;
    const slow = await service(
      holdBefore(/^insert into "vouches"/i, async () => {
        held = true;
        await s.remove(ALICE);
      }),
    );
    const result = await slow.redeem(token, ALICE);
    const rows = await env.DB.prepare('SELECT count(*) AS n FROM vouches').first<{ n: number }>();
    expect({ held, kind: result.kind, rows: rows?.n }).toEqual({ held: true, kind: 'gone', rows: 0 });
  });

  it('gives one note when two DIDs redeem the same address at once', async () => {
    const s = await service();
    const alice = await tokenFor(s, ALICE);
    const bob = await tokenFor(s, BOB);
    const results = await Promise.all([s.redeem(alice, ALICE), s.redeem(bob, BOB)]);
    expect(results.map((result) => result.kind).sort()).toEqual(['conflict', 'note']);
  });
});

describe('send caps', () => {
  it('holds the total cap for parallel starts', async () => {
    const s = await service({ ...env, VOUCH_MAX_SENDS_PER_HOUR: '7' });
    const sent = await Promise.all(Array.from({ length: 30 }, (_, i) => s.start(`u${i}@example.org`, ALICE)));
    expect(sent.filter(Boolean)).toHaveLength(7);
  });

  it('holds the cap of one address for parallel starts', async () => {
    const s = await service();
    const sent = await Promise.all(Array.from({ length: 20 }, (_, i) => s.start(MAIL, `${ALICE}${i}`)));
    expect(sent.filter(Boolean)).toHaveLength(5);
  });

  it('does not charge the address for a send that the total cap refuses', async () => {
    const begin = Date.now();
    let now = begin;
    const s = await service({ ...env, VOUCH_MAX_SENDS_PER_HOUR: '1' }, () => now);
    await startCode(s, BOB, 'first@example.org');
    now = begin + 3_000_000;
    for (let i = 0; i < 5; i++) expect(await s.start(MAIL, ALICE)).toBeNull();
    now = begin + 3_600_001; // the send of `first` is out of the window, the five refused ones are not
    expect(await s.start(MAIL, ALICE)).not.toBeNull();
  });
});

describe('configuration', () => {
  it('uses the default for an empty number', async () => {
    const config = await vouchConfig({ ...env, VOUCH_MAX_SENDS_PER_HOUR: '', VOUCH_START_DELAY_MS: '' });
    expect([config.maxSendsPerHour, config.startDelayMs]).toEqual([100, 1500]);
  });

  it('signs with the new key when a person checks again after a key rotation', async () => {
    const before = await service();
    await before.redeem(await tokenFor(before, ALICE), ALICE);
    const rotated: Env = { ...env, VOUCH_SIGNING_KEY: OTHER_KEY };
    const after = await service(rotated);
    const result = await after.redeem(await tokenFor(after, ALICE), ALICE);
    if (result.kind !== 'note') throw new Error(`no note: ${result.kind}`);
    expect(result.note.voucher).toBe((await vouchConfig(rotated)).key.did);
  });

  // vitest.config.ts sets VOUCH_SIGNING_KEY to the public test key.
  it.each(['staging', 'production'])('refuses the public test key on %s', async (ENVIRONMENT) => {
    const response = await request('/api/vouch/key', {}, { ...env, ENVIRONMENT });
    expect(response.status).toBe(503);
  });

  it.each(['staging', 'production'])('refuses the log sender on %s', async (ENVIRONMENT) => {
    const e = { ...env, ENVIRONMENT, EMAIL_SENDER: 'log', VOUCH_SIGNING_KEY: OTHER_KEY };
    const response = await post('/api/vouch/email/start', JSON.stringify({ email: MAIL, did: ALICE }), e);
    expect(response.status).toBe(503);
  });
});

describe('errors and pages', () => {
  it('logs no DID when the database fails', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      lines.push(args.map((arg) => (arg instanceof Error ? `${arg.message} ${arg.stack}` : String(arg))).join(' '));
    });
    const broken = holdBefore(/insert into "vouch_checks"/i, async () => {
      throw new Error('D1_ERROR: overloaded');
    });
    const response = await post('/api/vouch/email/start', JSON.stringify({ email: MAIL, did: ALICE }), broken);
    expect(response.status).toBe(500);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('\n')).not.toContain(ALICE);
  });

  it('answers 400 to a body that is not JSON', async () => {
    expect((await post('/api/vouch/email/start', '{oops')).status).toBe(400);
  });

  it('has no /api/docs page, because it loads a script from a CDN', async () => {
    expect((await request('/api/docs')).status).toBe(404);
  });
});
