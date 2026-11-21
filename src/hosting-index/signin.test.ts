import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { SCID, SCID_B, World, entry, makeSigner, resetIndexTables, type Signer } from './fixtures';
import { getIndexDid } from './deps';
import { b64urlDecode, sha256Hex } from './encoding';
import { signingBytes } from '../vouch/note';

let w: World;
let dev: Signer;

beforeEach(async () => {
  await resetIndexTables();
  w = await World.create();
  dev = await makeSigner();
  w.allowList = [entry()];
  w.setKey(dev, { scid: SCID });
});

async function post(proof: unknown) {
  const res = await w.call('POST', '/session', { body: { proof } });
  return { status: res.status, body: (await res.json()) as any };
}

describe('GET /info and POST /challenge', () => {
  it('publishes the index did:key and the closed-beta flag', async () => {
    const res = await w.call('GET', '/info');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ indexDid: await getIndexDid(w.env), version: '1', closedBetaFree: true });
  });

  it('issues a challenge for a key, valid 5 minutes, and refuses a bad key', async () => {
    const res = await w.call('POST', '/challenge', { body: { key: dev.multikey } });
    const body = (await res.json()) as any;
    expect(res.status).toBe(200);
    expect(b64urlDecode(body.challenge)).toHaveLength(32);
    expect(body.expiresAt).toBe(w.now + 300);
    expect(body.indexDid).toBe(await getIndexDid(w.env));
    expect((await w.call('POST', '/challenge', { body: { key: 'nope' } })).status).toBe(400);
  });

  it('limits challenges to 10 a minute per key', async () => {
    for (let i = 0; i < 10; i++) expect((await w.call('POST', '/challenge', { body: { key: dev.multikey } })).status).toBe(200);
    expect((await w.call('POST', '/challenge', { body: { key: dev.multikey } })).status).toBe(429);
  });
});

describe('POST /session accepts a valid statement (U2)', () => {
  it('answers a token and stores only its hash', async () => {
    const { status, body } = await post(await w.statement(dev, SCID));
    expect(status).toBe(200);
    expect(body).toMatchObject({ scid: SCID, runByCoasys: false, expiresAt: w.now + 3600 });

    const rows = (await (env as any).DB.prepare('SELECT * FROM index_sessions').all()).results as any[];
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toBe(await sha256Hex(b64urlDecode(body.token)!));
    expect(JSON.stringify(rows[0])).not.toContain(body.token);
    expect(rows[0]).toMatchObject({ scid: SCID, device_key: dev.did, expires_at: w.now + 3600 });
  });

  it('marks runByCoasys from the allow list entry', async () => {
    w.allowList = [entry({ runByCoasys: true })];
    expect((await post(await w.statement(dev, SCID))).body.runByCoasys).toBe(true);
  });

  it('accepts issuedAt 119 seconds old and refuses 121 (U17)', async () => {
    expect((await post(await w.statement(dev, SCID, { issuedAt: w.now - 119 }))).status).toBe(200);
    const stale = await post(await w.statement(dev, SCID, { issuedAt: w.now - 121 }));
    expect(stale.status).toBe(401);
    expect(stale.body.error.code).toBe('stale');
  });
});

describe('POST /session refusals, one code each (U3)', () => {
  it('400 malformed: bad shape, extra field, web client, wrong purpose', async () => {
    const base = await w.statement(dev, SCID);
    for (const bad of [
      null,
      { statement: base.statement },
      { ...base, statement: { ...base.statement, v: 2 } },
      { ...base, statement: { ...base.statement, purpose: 'renew' } },
      { ...base, statement: { ...base.statement, codeChallenge: 'x' } },
      { ...base, statement: { ...base.statement, grant: 'g' } },
      { ...base, statement: { ...base.statement, client: { kind: 'web', origin: 'https://a.b' } } },
      { ...base, statement: { ...base.statement, key: 'not-a-key' } },
    ]) {
      const r = await post(bad);
      expect(r.status).toBe(400);
      expect(r.body.error.code).toBe('malformed');
    }
  });

  it('401 wrong-audience', async () => {
    const r = await post(await w.statement(dev, SCID, { executor: 'did:key:z6Mkother' }));
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('wrong-audience');
  });

  it('401 challenge: unknown, reused, issued for another key, expired', async () => {
    expect((await post(await w.statement(dev, SCID, {}, 'bogus'))).body.error.code).toBe('challenge');

    const used = await w.statement(dev, SCID);
    expect((await post(used)).status).toBe(200);
    const reuse = await post(used);
    expect(reuse.status).toBe(401);
    expect(reuse.body.error.code).toBe('challenge');

    const other = await makeSigner();
    w.setKey(other, { scid: SCID });
    const forOther = ((await (await w.call('POST', '/challenge', { body: { key: other.multikey } })).json()) as any).challenge;
    expect((await post(await w.statement(dev, SCID, {}, forOther))).body.error.code).toBe('challenge');

    const old = await w.statement(dev, SCID);
    w.now += 301;
    expect((await post({ ...old, statement: { ...old.statement, issuedAt: w.now } })).body.error.code).toBe('challenge');
  });

  it('401 bad-signature: wrong key, tampered statement, and the former byte layout', async () => {
    const impostor = await makeSigner();
    const s = await w.statement(dev, SCID);
    const wrongKey = { ...s, sig: await impostor.sign('coasys:session', s.statement as any) };
    expect((await post(wrongKey)).body.error.code).toBe('bad-signature');

    const s2 = await w.statement(dev, SCID);
    expect((await post({ ...s2, statement: { ...s2.statement, scid: SCID_B } })).body.error.code).toBe('bad-signature');

    // AR-04's former layout: "coasys:session" || 0x00 || JCS(statement), no domain field.
    const s3 = await w.statement(dev, SCID);
    const former = new Uint8Array([...new TextEncoder().encode('coasys:session'), 0, ...new TextEncoder().encode(JSON.stringify(Object.fromEntries(Object.entries(s3.statement).sort())))]);
    expect(former).not.toEqual(signingBytes('coasys:session', s3.statement as any));
    const sig = await dev.signRaw(former);
    expect((await post({ ...s3, sig })).body.error.code).toBe('bad-signature');
  });

  it('401 key-refused: revoked, expired, in no log, bot, other scid', async () => {
    const cases: Array<[string, (() => void) | null]> = [
      ['revoked', () => w.setKey(dev, { scid: SCID, revoked: 4 })],
      ['expired', () => w.setKey(dev, { scid: SCID, expires: w.now - 1 })],
      ['no log', () => w.keys.delete(dev.multikey)],
      ['bot', () => w.setKey(dev, { scid: SCID, bot: { spaces: [] } })],
      ['other scid', () => w.setKey(dev, { scid: SCID_B })],
    ];
    for (const [label, apply] of cases) {
      w.setKey(dev, { scid: SCID });
      apply!();
      const r = await post(await w.statement(dev, SCID));
      expect([label, r.status, r.body.error.code]).toEqual([label, 401, 'key-refused']);
    }
  });

  it('403 not-allowed: identity off the list, key outside the pinned executors', async () => {
    w.allowList = [entry({ scid: SCID_B })];
    expect((await post(await w.statement(dev, SCID))).status).toBe(403);

    const pinned = await makeSigner();
    w.allowList = [entry({ executors: [pinned.did] })];
    const r = await post(await w.statement(dev, SCID));
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('not-allowed');

    w.allowList = [entry({ executors: [dev.did] })];
    expect((await post(await w.statement(dev, SCID))).status).toBe(200);
  });

  it('stores nothing on a refusal', async () => {
    w.allowList = [];
    await post(await w.statement(dev, SCID));
    expect((await (env as any).DB.prepare('SELECT count(*) n FROM index_sessions').first()).n).toBe(0);
  });
});

describe('key index down (U4)', () => {
  it('answers 503 and opens no session', async () => {
    w.storeDown = true;
    const r = await post(await w.statement(dev, SCID));
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('store-unavailable');
    expect((await (env as any).DB.prepare('SELECT count(*) n FROM index_sessions').first()).n).toBe(0);
  });

  it('never opens a session from an earlier answer: each sign-in asks the store', async () => {
    await w.signIn(dev, SCID);
    const calls = w.storeCalls;
    w.storeDown = true;
    expect((await post(await w.statement(dev, SCID))).status).toBe(503);
    expect(w.storeCalls).toBe(calls + 1);
  });

  it('refuses a head the trusted store keys did not sign', async () => {
    const forged = { ...w.env, STORE_HEAD_KEYS: (await makeSigner()).multikey };
    const res = await (async () => {
      const proof = await w.statement(dev, SCID);
      const saved = w.env;
      w.env = forged;
      try {
        return await w.call('POST', '/session', { body: { proof } });
      } finally {
        w.env = saved;
      }
    })();
    expect(res.status).toBe(503);
  });
});

describe('authenticated requests (U5, R11, R12)', () => {
  it('rejects a missing, malformed or unknown token', async () => {
    expect((await w.call('GET', '/me')).status).toBe(401);
    expect((await w.call('GET', '/me', { token: 'abc' })).status).toBe(401);
    expect((await w.call('GET', '/me', { token: 'A'.repeat(43) })).status).toBe(401);
  });

  it('does not re-ask the store inside 5 minutes, and ends the session when the key is then revoked', async () => {
    const token = await w.signIn(dev, SCID);
    w.setKey(dev, { scid: SCID, revoked: 9 });
    w.now += 200;
    expect((await w.call('GET', '/me', { token })).status).toBe(200);

    w.now += 200; // 400s since the check
    const res = await w.call('GET', '/me', { token });
    expect(res.status).toBe(401);
    expect(((await res.json()) as any).error.code).toBe('key-refused');
    expect((await (env as any).DB.prepare('SELECT count(*) n FROM index_sessions').first()).n).toBe(0);
    expect((await w.call('GET', '/me', { token })).status).toBe(401);
  });

  it('ends the session at once when the operator leaves the allow list', async () => {
    const token = await w.signIn(dev, SCID);
    w.allowList = [];
    const res = await w.call('GET', '/me', { token });
    expect(res.status).toBe(403);
  });

  it('keeps the session when the store is down at a re-check (503), and refreshes it when the key is fine', async () => {
    const token = await w.signIn(dev, SCID);
    w.now += 400;
    w.storeDown = true;
    expect((await w.call('GET', '/me', { token })).status).toBe(503);
    w.storeDown = false;
    expect((await w.call('GET', '/me', { token })).status).toBe(200);
  });

  it('expires a token 1 hour after issue', async () => {
    const token = await w.signIn(dev, SCID);
    w.now += 3600;
    expect((await w.call('GET', '/me', { token })).status).toBe(401);
  });

  it('DELETE /session ends the session', async () => {
    const token = await w.signIn(dev, SCID);
    expect((await w.call('DELETE', '/session', { token })).status).toBe(204);
    expect((await w.call('GET', '/me', { token })).status).toBe(401);
  });
});
