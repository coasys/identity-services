import { env } from 'cloudflare:test';
import { describe, it, expect, beforeEach } from 'vitest';
import type { Env } from '../env';
import { RUST_NOTES } from './test-vectors';
import { CODE_TTL_MS, emailHmac, VouchService, vouchConfig, type VouchConfig } from './service';

const testEnv = env as unknown as Env;
const EMAIL = 'Person@Example.org';
const DID_A = 'did:scid:coasys:1:zQmAlice';
const DID_B = 'did:scid:coasys:1:zQmBob';
const T0 = RUST_NOTES[0]!.note.time * 1000;

const TABLES = ['vouch_checks', 'vouch_tokens', 'vouches', 'vouch_sends', 'vouch_wrong_codes'];

beforeEach(async () => {
  await testEnv.DB.batch(TABLES.map((table) => testEnv.DB.prepare(`DELETE FROM ${table}`)));
});

/**
 * A D1 binding that holds back every execution of a statement whose SQL matches `pattern` until
 * `release()` runs. All other statements pass through. `arrived(n)` resolves when `n` matching
 * executions wait at the gate. No timers: the test drives the order.
 */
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
        if (prop === 'bind') {
          return (...args: unknown[]) => wrapStatement(target.bind(...args), matches);
        }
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
      if (prop === 'prepare') {
        return (sql: string) => wrapStatement(target.prepare(sql), pattern.test(sql));
      }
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

async function setup(now: () => number): Promise<{ config: VouchConfig; plain: VouchService }> {
  const config = await vouchConfig(testEnv);
  return { config, plain: new VouchService(testEnv, config, now) };
}

const count = async (table: string) =>
  (await testEnv.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

describe('vouching races', () => {
  it('two verifies with the same right code: one token, the other expired', async () => {
    const { config, plain } = await setup(() => T0);
    const { code } = (await plain.start(EMAIL, DID_A))!;
    const g = gated(/delete from "vouch_checks"/i);
    const a = new VouchService(g.env, config, () => T0);
    const b = new VouchService(g.env, config, () => T0);
    const first = a.verify(EMAIL, DID_A, code);
    const second = b.verify(EMAIL, DID_A, code);
    await g.arrived(2);
    g.release();
    const kinds = [(await first).kind, (await second).kind].sort();
    expect(kinds).toEqual(['expired', 'token']);
    expect(await count('vouch_tokens')).toBe(1);
  });

  it('a verify that read the old check does not delete the code a new start wrote', async () => {
    const { config, plain } = await setup(() => T0);
    const old = (await plain.start(EMAIL, DID_A))!;
    const g = gated(/delete from "vouch_checks"/i);
    const verifying = new VouchService(g.env, config, () => T0).verify(EMAIL, DID_A, old.code);
    await g.arrived(1);
    const fresh = (await plain.start(EMAIL, DID_A))!;
    g.release();
    expect((await verifying).kind).toBe('expired');
    expect(await count('vouch_tokens')).toBe(0);
    expect((await plain.verify(EMAIL, DID_A, fresh.code)).kind).toBe('token');
  });

  it('the expiry cleanup does not delete the code a new start wrote', async () => {
    const { config, plain } = await setup(() => T0);
    const old = (await plain.start(EMAIL, DID_A))!;
    const later = () => T0 + CODE_TTL_MS + 1000;
    const g = gated(/delete from "vouch_checks"/i);
    const verifying = new VouchService(g.env, config, later).verify(EMAIL, DID_A, old.code);
    await g.arrived(1);
    const fresh = (await new VouchService(testEnv, config, later).start(EMAIL, DID_A))!;
    g.release();
    expect((await verifying).kind).toBe('expired');
    expect((await new VouchService(testEnv, config, later).verify(EMAIL, DID_A, fresh.code)).kind).toBe('token');
  });

  it('redeem that read the token before remove(did) answers gone and leaves no vouch', async () => {
    const { config, plain } = await setup(() => T0);
    const { code } = (await plain.start(EMAIL, DID_A))!;
    const verified = await plain.verify(EMAIL, DID_A, code);
    if (verified.kind !== 'token') throw new Error('no token');
    const g = gated(/insert into "vouches"/i);
    const redeeming = new VouchService(g.env, config, () => T0).redeem(verified.token, DID_A);
    await g.arrived(1);
    await plain.remove(DID_A);
    g.release();
    expect(await redeeming).toEqual({ kind: 'gone' });
    expect(await count('vouches')).toBe(0);
    expect(await count('vouch_tokens')).toBe(0);

    // The address is free for a new identity.
    const second = (await plain.start(EMAIL, DID_B))!;
    const again = await plain.verify(EMAIL, DID_B, second.code);
    if (again.kind !== 'token') throw new Error(`expected a token, got ${again.kind}`);
    expect((await plain.redeem(again.token, DID_B)).kind).toBe('note');
    expect(await emailHmac(config.secret, EMAIL)).toBeTruthy();
  });
});

describe('remove(did)', () => {
  it('runs its deletes in one D1 batch', async () => {
    const { config, plain } = await setup(() => T0);
    const { code } = (await plain.start(EMAIL, DID_A))!;
    await plain.verify(EMAIL, DID_A, code);
    const batches: number[] = [];
    const db = new Proxy(testEnv.DB, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);
        if (typeof value !== 'function') return value;
        if (prop === 'batch') {
          return (statements: unknown[]) => {
            batches.push(statements.length);
            return (value as (s: unknown[]) => unknown).call(target, statements);
          };
        }
        return value.bind(target);
      },
    });
    await new VouchService({ ...testEnv, DB: db } as unknown as Env, config, () => T0).remove(DID_A);
    expect(batches).toEqual([3]);
    expect(await count('vouch_tokens')).toBe(0);
  });
});
