import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { DRAFT, SCID, SCID_B, World, entry, makeSigner, resetIndexTables, type Signer } from './fixtures';
import { isPublicHttpsUrl } from './listings';

let w: World;
let dev: Signer;
let token: string;

beforeEach(async () => {
  await resetIndexTables();
  w = await World.create();
  dev = await makeSigner();
  w.allowList = [entry()];
  w.setKey(dev, { scid: SCID });
  w.setHost(DRAFT.url, dev, SCID);
  token = await w.signIn(dev, SCID);
});

const put = (draft: unknown = DRAFT, tok = token) => w.call('PUT', '/listing', { token: tok, body: draft });

/** A second signed-in operator device with its own host. */
async function second(url: string, scid = SCID) {
  const d = await makeSigner();
  w.setKey(d, { scid });
  w.setHost(url, d, scid);
  return { d, tok: await w.signIn(d, scid) };
}

describe('PUT /listing: refusals (U6)', () => {
  it('401 without a session', async () => {
    expect((await put(DRAFT, '')).status).toBe(401);
  });

  it('422 bad-url: http, private, loopback, link-local, single label', async () => {
    for (const url of ['http://riverbank.example.org', 'https://10.0.0.5', 'https://127.0.0.1', 'https://169.254.169.254', 'https://localhost', 'https://intranet', 'https://[::1]', 'https://host.internal']) {
      const res = await put({ ...DRAFT, url });
      expect([url, res.status, ((await res.json()) as any).error.code]).toEqual([url, 422, 'bad-url']);
    }
  });

  it('422 bad-field: empty name, over-long field, wrong shape', async () => {
    for (const bad of [{ ...DRAFT, name: '' }, { ...DRAFT, name: 'x'.repeat(61) }, { ...DRAFT, rates: [{ description: 'a', priceInHOT: -1, unit: 'credits' }] }, { name: 'only' }]) {
      const res = await put(bad);
      expect(res.status).toBe(422);
      expect(((await res.json()) as any).error.code).toBe('bad-field');
    }
  });

  it('422 unreachable when host.info cannot be read', async () => {
    w.hosts.set(`${DRAFT.url}/api/v1/rpc`, 'down');
    const res = await put();
    expect(res.status).toBe(422);
    expect(((await res.json()) as any).error.code).toBe('unreachable');
    w.hosts.set(`${DRAFT.url}/api/v1/rpc`, { status: 502, body: 'bad gateway' });
    expect(((await (await put()).json()) as any).error.code).toBe('unreachable');
  });

  it('422 not-a-host when multiUser is false or the answer is not host.info', async () => {
    w.setHost(DRAFT.url, dev, SCID, { multiUser: false });
    expect(((await (await put()).json()) as any).error.code).toBe('not-a-host');
    w.hosts.set(`${DRAFT.url}/api/v1/rpc`, { status: 200, body: { result: { nope: true } } });
    expect(((await (await put()).json()) as any).error.code).toBe('not-a-host');
  });

  it('a null executorDid or operatorDid fails the comparison', async () => {
    w.setHost(DRAFT.url, dev, SCID, { executorDid: null });
    expect(((await (await put()).json()) as any).error.code).toBe('executor-mismatch');
    w.setHost(DRAFT.url, dev, SCID, { operatorDid: null });
    expect(((await (await put()).json()) as any).error.code).toBe('operator-mismatch');
  });

  it('422 executor-mismatch and operator-mismatch', async () => {
    const other = await makeSigner();
    w.setHost(DRAFT.url, other, SCID);
    expect(((await (await put()).json()) as any).error.code).toBe('executor-mismatch');
    w.setHost(DRAFT.url, dev, SCID_B);
    expect(((await (await put()).json()) as any).error.code).toBe('operator-mismatch');
  });

  it('422 charging while the closed beta is free, and lists a charging host once it is off', async () => {
    w.setHost(DRAFT.url, dev, SCID, { freeAccess: false });
    expect(((await (await put()).json()) as any).error.code).toBe('charging');
    w.env = { ...w.env, CLOSED_BETA_FREE: 'false' };
    expect((await put()).status).toBe(200);
  });

  it('403 not-allowed when the operator left the list after sign-in', async () => {
    w.allowList = [];
    // authenticate() already ends the session when the entry is gone
    expect((await put()).status).toBe(403);
  });
});

describe('listing CRUD', () => {
  it('publishes: creates a listed listing and writes a listing_events row (U19, R22)', async () => {
    const res = await put();
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({
      name: 'Riverbank',
      url: DRAFT.url,
      state: 'listed',
      operatorDid: SCID,
      executorDid: dev.did,
      runByCoasys: false,
      admitsGuests: true,
      freeAccess: true,
      approval: { kind: 'allow-list', since: '2026-11-01' },
    });
    expect(body.listingId).toMatch(/^l_[0-9a-f]{32}$/);
    expect(body.rates).toEqual(DRAFT.rates); // U20: the rows unchanged, no hourly field
    expect(JSON.stringify(body)).not.toMatch(/allowlist|hourly/i);
    const events = (await (env as any).DB.prepare('SELECT * FROM listing_events').all()).results as any[];
    expect(events).toEqual([expect.objectContaining({ listing_id: body.listingId, from_state: null, to_state: 'listed' })]);
  });

  it('strips control characters and trims the url', async () => {
    const res = await put({ ...DRAFT, name: 'Ri\u0000ver\u0007bank', url: `${DRAFT.url}/` });
    const body = (await res.json()) as any;
    expect(body.name).toBe('Riverbank');
    expect(body.url).toBe(DRAFT.url);
  });

  it('a second publish from the same key updates the one listing (U7)', async () => {
    const first = (await (await put()).json()) as any;
    const next = (await (await put({ ...DRAFT, name: 'Riverbank 2', location: 'Sydney' })).json()) as any;
    expect(next.listingId).toBe(first.listingId);
    expect(next).toMatchObject({ name: 'Riverbank 2', location: 'Sydney' });
    expect((await (env as any).DB.prepare('SELECT count(*) n FROM listings').first()).n).toBe(1);
  });

  it('GET /me shows the listing with its state; null before publishing', async () => {
    expect(((await (await w.call('GET', '/me', { token })).json()) as any)).toMatchObject({ scid: SCID, allowed: true, listing: null, proof: null });
    await put();
    const me = (await (await w.call('GET', '/me', { token })).json()) as any;
    expect(me.listing).toMatchObject({ name: 'Riverbank', state: 'listed' });
  });

  it('DELETE /listing withdraws: hidden at once, event written, 404 without a listing', async () => {
    expect((await w.call('DELETE', '/listing', { token })).status).toBe(404);
    const { listingId } = (await (await put()).json()) as any;
    const res = await w.call('DELETE', '/listing', { token });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state: 'withdrawn' });
    expect(await (await w.call('GET', '/hosts')).json()).toEqual([]);
    expect((await w.call('GET', `/hosts/${listingId}`)).status).toBe(404);
    const events = (await (env as any).DB.prepare("SELECT to_state FROM listing_events ORDER BY id").all()).results as any[];
    expect(events.map((e) => e.to_state)).toEqual(['listed', 'withdrawn']);
  });

  it('lists again after a withdrawal', async () => {
    await put();
    await w.call('DELETE', '/listing', { token });
    const body = (await (await put()).json()) as any;
    expect(body.state).toBe('listed');
    expect((await w.call('GET', '/hosts')).status).toBe(200);
  });

  it('refuses a publish past maxListings, counting withdrawn ones out (U7, U22)', async () => {
    w.allowList = [entry({ maxListings: 2 })];
    await put();
    const b = await second('https://b.example.org');
    expect((await put({ ...DRAFT, url: 'https://b.example.org' }, b.tok)).status).toBe(200); // a second executor lists with no further step
    const c = await second('https://c.example.org');
    const res = await put({ ...DRAFT, url: 'https://c.example.org' }, c.tok);
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).error.code).toBe('max-listings');

    await w.call('DELETE', '/listing', { token: b.tok });
    expect((await put({ ...DRAFT, url: 'https://c.example.org' }, c.tok)).status).toBe(200);
    // a republish of an existing listing is never refused by the limit
    expect((await put()).status).toBe(200);
  });
});

describe('GET /hosts (U8, U9, U14, U15)', () => {
  it('lists listed hosts only, with no session, and carries X-Robots-Tag', async () => {
    await put();
    const res = await w.call('GET', '/hosts');
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(((await res.json()) as any[]).map((h) => h.name)).toEqual(['Riverbank']);
  });

  it('omits listings of an operator removed from the compiled list, and keys not pinned (R5, R28)', async () => {
    await put();
    w.allowList = [];
    expect(await (await w.call('GET', '/hosts')).json()).toEqual([]);
    w.allowList = [entry({ executors: [(await makeSigner()).did] })];
    expect(await (await w.call('GET', '/hosts')).json()).toEqual([]);
    w.allowList = [entry()];
    expect(((await (await w.call('GET', '/hosts')).json()) as any[]).length).toBe(1);
  });

  it('omits unreachable and delisted listings', async () => {
    await put();
    await (env as any).DB.prepare("UPDATE listings SET state = 'unreachable'").run();
    expect(await (await w.call('GET', '/hosts')).json()).toEqual([]);
    await (env as any).DB.prepare("UPDATE listings SET state = 'delisted'").run();
    expect(await (await w.call('GET', '/hosts')).json()).toEqual([]);
  });

  it('shows runByCoasys only from the entry flag, never from host.info (R6)', async () => {
    w.setHost(DRAFT.url, dev, SCID, { runByCoasys: true });
    await put();
    expect(((await (await w.call('GET', '/hosts')).json()) as any[])[0].runByCoasys).toBe(false);
    w.allowList = [entry({ runByCoasys: true })];
    expect(((await (await w.call('GET', '/hosts')).json()) as any[])[0].runByCoasys).toBe(true);
  });

  it('admitsGuests is true only for signup = anyone; the filter uses it (R50)', async () => {
    const a = await second('https://a.example.org');
    const b = await second('https://b.example.org');
    w.setHost('https://b.example.org', b.d, SCID, { signup: 'by_invite', admitsGuests: true }); // the claimed flag is not trusted
    await put({ ...DRAFT, name: 'A', url: 'https://a.example.org' }, a.tok);
    await put({ ...DRAFT, name: 'B', url: 'https://b.example.org' }, b.tok);
    const all = (await (await w.call('GET', '/hosts')).json()) as any[];
    expect(Object.fromEntries(all.map((h) => [h.name, h.admitsGuests]))).toEqual({ A: true, B: false });
    const guests = (await (await w.call('GET', '/hosts?admitsGuests=true')).json()) as any[];
    expect(guests.map((h) => h.name)).toEqual(['A']);
    const none = (await (await w.call('GET', '/hosts?admitsGuests=false')).json()) as any[];
    expect(none.map((h) => h.name)).toEqual(['B']);
  });

  it('orders Coasys cloud first, then by name case-insensitively, then by id', async () => {
    w.allowList = [entry({ maxListings: 3 }), entry({ scid: SCID_B, runByCoasys: true })];
    const x = await second('https://x.example.org', SCID_B);
    const y = await second('https://y.example.org');
    const z = await second('https://z.example.org');
    await put({ ...DRAFT, name: 'zeta', url: 'https://z.example.org' }, z.tok);
    await put({ ...DRAFT, name: 'Alpha', url: 'https://y.example.org' }, y.tok);
    await put({ ...DRAFT, name: 'Zulu cloud', url: 'https://x.example.org' }, x.tok);
    const names = ((await (await w.call('GET', '/hosts')).json()) as any[]).map((h) => h.name);
    expect(names).toEqual(['Zulu cloud', 'Alpha', 'zeta']);
  });

  it('answers CORS for the configured app origins only (U14)', async () => {
    await put();
    for (const path of ['/hosts', '/lookup?executorDid=' + dev.did]) {
      const ok = await w.call('GET', path, { origin: 'https://app.coasys.test' });
      expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('https://app.coasys.test');
      const bad = await w.call('GET', path, { origin: 'https://evil.example' });
      expect(bad.headers.get('Access-Control-Allow-Origin')).toBeNull();
      expect(bad.headers.get('X-Robots-Tag')).toBe('noindex');
    }
    const preflight = await w.app().fetch(
      new Request('http://localhost/v1/index/hosts', { method: 'OPTIONS', headers: { Origin: 'https://coasys.test', 'Access-Control-Request-Method': 'GET' } }),
      w.env,
    );
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe('https://coasys.test');
  });

  it('GET /hosts/{id} and /lookup', async () => {
    const { listingId } = (await (await put()).json()) as any;
    expect(((await (await w.call('GET', `/hosts/${listingId}`)).json()) as any).listingId).toBe(listingId);
    expect((await w.call('GET', '/hosts/l_missing')).status).toBe(404);
    expect(await (await w.call('GET', `/lookup?executorDid=${dev.did}`)).json()).toEqual({ listed: true, listingId });
    expect(await (await w.call('GET', `/lookup?executorDid=${(await makeSigner()).did}`)).json()).toEqual({ listed: false });
    expect((await w.call('GET', '/lookup?executorDid=bad')).status).toBe(400);
  });
});

describe('GET /health (U18)', () => {
  it('answers with no Authorization header', async () => {
    expect(await (await w.call('GET', '/health')).json()).toEqual({ ok: true, listed: 0, lastCronAt: null });
    await put();
    const body = (await (await w.call('GET', '/health')).json()) as any;
    expect(body.listed).toBe(1);
    expect(body.lastCronAt).toBe(new Date(w.now * 1000).toISOString());
  });
});

describe('storage (U16, R7)', () => {
  it('index tables hold no email, password, code or proof column', async () => {
    for (const table of ['index_challenges', 'index_sessions', 'listings', 'listing_events']) {
      const cols = ((await (env as any).DB.prepare(`PRAGMA table_info(${table})`).all()).results as any[]).map((c) => c.name);
      expect(cols.filter((c) => /email|password|code|proof|ip/i.test(c.replace('description', '')))).toEqual([]);
    }
  });
});

describe('isPublicHttpsUrl', () => {
  it('accepts a public https origin and refuses credentials, private ranges and v6 locals', () => {
    expect(isPublicHttpsUrl('https://riverbank.example.org')).toBe(true);
    expect(isPublicHttpsUrl('https://8.8.8.8')).toBe(true);
    for (const u of ['https://user:pw@a.example.org', 'https://172.16.0.1', 'https://172.31.9.9', 'https://192.168.1.1', 'https://100.64.0.1', 'https://[fd00::1]', 'https://[fe80::1]', 'https://[::ffff:10.0.0.1]', 'ftp://a.example.org', 'not a url']) {
      expect([u, isPublicHttpsUrl(u)]).toEqual([u, false]);
    }
  });
});
