import { env } from 'cloudflare:test';
import { describe, it, expect, beforeEach } from 'vitest';
import type { Env } from '../env';
import { RUST_NOTES } from './test-vectors';
import { MAX_TRIES, MAX_WRONG_CODES_PER_DAY, VouchService, vouchConfig, type VerifyResult } from './service';

// Wrong codes are bounded per address across codes, not only per code: a new start resets a
// code's tries, so without this an attacker gets MAX_TRIES guesses for every send, without end.

const testEnv = env as unknown as Env;
const EMAIL = 'Person@Example.org';
const OTHER = 'other@example.org';
const DIDS = [1, 2, 3, 4, 5].map((i) => `did:scid:coasys:1:zQmAttacker${i}`);
const DID = DIDS[0]!;
const T0 = RUST_NOTES[0]!.note.time * 1000;
const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
/** The wrong codes one address may get in 24 hours. */
const LIMIT = MAX_WRONG_CODES_PER_DAY;

const TABLES = ['vouch_checks', 'vouch_tokens', 'vouches', 'vouch_sends', 'vouch_wrong_codes'];

beforeEach(async () => {
  await testEnv.DB.batch(TABLES.map((table) => testEnv.DB.prepare(`DELETE FROM ${table}`)));
});

const wrongCode = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

async function serviceAt(now: number, useEnv: Env = testEnv): Promise<VouchService> {
  return new VouchService(useEnv, await vouchConfig(testEnv), () => now);
}

async function startAt(now: number, email: string, did: string): Promise<string> {
  const sent = await (await serviceAt(now)).start(email, did);
  if (!sent) throw new Error('start sent no code');
  return sent.code;
}

/** Spends LIMIT wrong codes on `email` at `now`, over several fresh codes (each start resets a code's tries). */
async function spendWrongCodes(now: number, email: string): Promise<VerifyResult[]> {
  const service = await serviceAt(now);
  const results: VerifyResult[] = [];
  for (let n = 0; n < LIMIT / MAX_TRIES; n++) {
    const code = await startAt(now, email, DID);
    for (let t = 0; t < MAX_TRIES; t++) results.push(await service.verify(email, DID, wrongCode(code)));
  }
  return results;
}

/** A fresh code for `email` at `now`, and what verify answers to the right one. */
async function rightCodeAt(now: number, email: string, did = DID): Promise<VerifyResult> {
  const code = await startAt(now, email, did);
  return (await serviceAt(now)).verify(email, did, code);
}

/** A D1 binding that holds every statement matching `pattern` until `release()` (as in races.test.ts). */
function gated(pattern: RegExp) {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  let waiting = 0;
  const watchers: { n: number; resolve: () => void }[] = [];
  const hold = async () => {
    waiting += 1;
    for (const w of watchers) if (waiting >= w.n) w.resolve();
    await gate;
  };
  const wrapStatement = (stmt: D1PreparedStatement, matches: boolean): D1PreparedStatement =>
    new Proxy(stmt, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);
        if (typeof value !== 'function') return value;
        if (prop === 'bind') return (...args: unknown[]) => wrapStatement(target.bind(...args), matches);
        if (matches && (prop === 'all' || prop === 'run' || prop === 'raw' || prop === 'first')) {
          return async (...args: unknown[]) => {
            await hold();
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        }
        return value.bind(target);
      },
    });
  const db = new Proxy(testEnv.DB, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (prop === 'prepare') return (sql: string) => wrapStatement(target.prepare(sql), pattern.test(sql));
      return value.bind(target);
    },
  });
  return {
    env: { ...testEnv, DB: db } as unknown as Env,
    release: () => open(),
    arrived: (n: number) =>
      waiting >= n ? Promise.resolve() : new Promise<void>((resolve) => watchers.push({ n, resolve })),
  };
}

describe('wrong codes per address, across codes', () => {
  it('after the limit over several fresh codes, the right code of a new check is refused', async () => {
    const results = await spendWrongCodes(T0, EMAIL);
    // The last wrong code answers like the last try of a code: no tries left.
    expect(results.at(-1)).toEqual({ kind: 'tries' });
    // A new start still sends, but its right code is refused, also for another identity.
    expect(await rightCodeAt(T0 + 1000, EMAIL)).toEqual({ kind: 'tries' });
    expect(await rightCodeAt(T0 + 2 * HOUR_MS, EMAIL, DIDS[1]!)).toEqual({ kind: 'tries' });
  });

  it('triesLeft never promises more than the address has left', async () => {
    const service = await serviceAt(T0);
    const codes = await Promise.all(DIDS.map((did) => startAt(T0, EMAIL, did)));
    // Three codes with five wrong each and one wrong on a fourth: 16 wrong.
    for (let n = 0; n < 3; n++) {
      for (let t = 0; t < MAX_TRIES; t++) await service.verify(EMAIL, DIDS[n]!, wrongCode(codes[n]!));
    }
    await service.verify(EMAIL, DIDS[3]!, wrongCode(codes[3]!));
    // The fifth code has 4 tries of its own, the address 3.
    expect(await service.verify(EMAIL, DIDS[4]!, wrongCode(codes[4]!))).toEqual({ kind: 'code', triesLeft: 3 });
    // A right code below the limit gives a token and does not use up the address's budget.
    expect(await service.verify(EMAIL, DIDS[4]!, codes[4]!)).toMatchObject({ kind: 'token' });
    expect(await service.verify(EMAIL, DIDS[3]!, wrongCode(codes[3]!))).toEqual({ kind: 'code', triesLeft: 2 });
  });

  it('a different address is unaffected', async () => {
    await spendWrongCodes(T0, EMAIL);
    expect(await rightCodeAt(T0 + 1000, OTHER)).toMatchObject({ kind: 'token' });
  });

  it('the count resets 24 hours after the first wrong code of the window', async () => {
    await spendWrongCodes(T0, EMAIL);
    expect(await rightCodeAt(T0 + DAY_MS - 1000, EMAIL)).toEqual({ kind: 'tries' });
    expect(await rightCodeAt(T0 + DAY_MS + 1000, EMAIL, DIDS[1]!)).toMatchObject({ kind: 'token' });
  });

  it('parallel wrong codes over several checks do not pass the limit', async () => {
    // Five checks of five tries each: 25 guesses that the per-code limit alone would all compare.
    const codes = await Promise.all(DIDS.map((did) => startAt(T0, EMAIL, did)));
    const g = gated(/update "vouch_checks"/i);
    const service = await serviceAt(T0, g.env);
    const guesses = DIDS.flatMap((did, i) =>
      Array.from({ length: MAX_TRIES }, () => service.verify(EMAIL, did, wrongCode(codes[i]!))),
    );
    await g.arrived(guesses.length);
    g.release();
    const results = await Promise.all(guesses);
    // At most LIMIT codes were compared; the last of them answers `tries`, so at most LIMIT - 1 `code`.
    expect(results.filter((r) => r.kind === 'code').length).toBeLessThanOrEqual(LIMIT - 1);
    expect(results.every((r) => r.kind === 'code' || r.kind === 'tries')).toBe(true);
    // The address is spent: two hours later (the send cap is open again) a right code is refused.
    expect(await rightCodeAt(T0 + 2 * HOUR_MS, EMAIL, DIDS[1]!)).toEqual({ kind: 'tries' });
  });

  it('the purge removes counters past their window and keeps the current one', async () => {
    await spendWrongCodes(T0, EMAIL);
    await spendWrongCodes(T0 + DAY_MS / 2, OTHER);
    const count = async () =>
      (await testEnv.DB.prepare('SELECT count(*) AS n FROM vouch_wrong_codes').first<{ n: number }>())!.n;
    expect(await count()).toBe(2);
    await (await serviceAt(T0 + DAY_MS + 1000)).purgeExpired();
    expect(await count()).toBe(1);
    // OTHER's window still holds after the purge.
    expect(await rightCodeAt(T0 + DAY_MS + 2000, OTHER)).toEqual({ kind: 'tries' });
  });
});
