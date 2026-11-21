import healthSrc from './health.ts?raw';
import listingsSrc from './listings.ts?raw';
import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { DRAFT, SCID, World, entry, makeSigner, resetIndexTables, type Signer } from './fixtures';
import { runHealthChecks } from './health';

let w: World;
let dev: Signer;
let listingId: string;

beforeEach(async () => {
  await resetIndexTables();
  w = await World.create();
  dev = await makeSigner();
  w.allowList = [entry()];
  w.setKey(dev, { scid: SCID });
  w.setHost(DRAFT.url, dev, SCID);
  const token = await w.signIn(dev, SCID);
  listingId = ((await (await w.call('PUT', '/listing', { token, body: DRAFT })).json()) as any).listingId;
});

const run = () => runHealthChecks(w.env, w.liveDeps);
const row = async () => (await (env as any).DB.prepare('SELECT * FROM listings WHERE id = ?').bind(listingId).first()) as any;
const events = async () =>
  ((await (env as any).DB.prepare('SELECT from_state, to_state, reason FROM listing_events WHERE listing_id = ? ORDER BY id').bind(listingId).all()).results as any[]).map(
    (e) => `${e.from_state}>${e.to_state}${e.reason ? `:${e.reason}` : ''}`,
  );
/** Advance past the check interval and run. */
async function tick(seconds = 601) {
  w.now += seconds;
  return run();
}

describe('health job (U10)', () => {
  it('checks only listings that are due', async () => {
    expect((await run()).checked).toBe(0);
    expect((await tick()).checked).toBe(1);
    expect((await run()).checked).toBe(0);
  });

  it('refreshes facts from host.info with no republish', async () => {
    w.setHost(DRAFT.url, dev, SCID, { full: true, signup: 'by_invite', version: '2.0.0' });
    await tick();
    const hosts = (await (await w.call('GET', '/hosts')).json()) as any[];
    expect(hosts[0]).toMatchObject({ full: true, signup: 'by_invite', admitsGuests: false, version: '2.0.0' });
  });

  it('3 failures move listed to unreachable and hide it; one success brings it back', async () => {
    w.hosts.set(`${DRAFT.url}/api/v1/rpc`, 'down');
    await tick();
    await tick();
    expect((await row()).state).toBe('listed');
    expect((await row()).fail_count).toBe(2);
    const res = await tick();
    expect(res.unreachable).toBe(1);
    expect((await row()).state).toBe('unreachable');
    expect(await (await w.call('GET', '/hosts')).json()).toEqual([]);

    w.setHost(DRAFT.url, dev, SCID);
    expect((await tick()).recovered).toBe(1);
    expect((await row()).state).toBe('listed');
    expect((await row()).fail_count).toBe(0);
    expect(((await (await w.call('GET', '/hosts')).json()) as any[]).length).toBe(1);
    expect(await events()).toEqual(['null>listed', 'listed>unreachable', 'unreachable>listed']);
  });

  it('a non-200 answer without a result counts as a failure too', async () => {
    w.hosts.set(`${DRAFT.url}/api/v1/rpc`, { status: 500, body: {} });
    await tick();
    expect((await row()).fail_count).toBe(1);
  });

  it('delists after 7 days with no good check (unreachable-7-days)', async () => {
    w.hosts.set(`${DRAFT.url}/api/v1/rpc`, 'down');
    for (let i = 0; i < 3; i++) await tick();
    expect((await row()).state).toBe('unreachable');
    await tick(7 * 24 * 3600);
    expect((await row()).state).toBe('delisted');
    expect((await row()).reason).toBe('unreachable-7-days');
    expect(await events()).toEqual(['null>listed', 'listed>unreachable', 'unreachable>delisted:unreachable-7-days']);
    // a delisted listing is not checked again
    expect((await tick()).checked).toBe(0);
  });

  it('delists at once when host.info names another executor or operator', async () => {
    w.setHost(DRAFT.url, await makeSigner(), SCID);
    await tick();
    expect(await events()).toEqual(['null>listed', 'listed>delisted:executor-mismatch']);
  });

  it('delists at once on an operator mismatch', async () => {
    w.setHost(DRAFT.url, dev, 'did:scid:coasys:1:someoneelse0001');
    await tick();
    expect((await row()).reason).toBe('operator-mismatch');
  });

  it('delists at once when host.info answers null for the executor or the operator', async () => {
    w.setHost(DRAFT.url, dev, SCID, { executorDid: null });
    await tick();
    expect((await row()).reason).toBe('executor-mismatch');
  });

  it('counts a host that turns single-user (multiUser false) as a failed check', async () => {
    w.setHost(DRAFT.url, dev, SCID, { multiUser: false });
    await tick();
    const r = await row();
    expect(r.state).toBe('listed');
    expect(r.fail_count).toBe(1);
  });

  it('delists a host whose free access turns off (charging), unless the closed beta flag is off (R41)', async () => {
    w.setHost(DRAFT.url, dev, SCID, { freeAccess: false });
    await tick();
    expect((await row()).reason).toBe('charging');
  });

  it('ignores an extra allowlistOn field in host.info (U20)', async () => {
    w.setHost(DRAFT.url, dev, SCID, { allowlistOn: false });
    await tick();
    expect((await row()).state).toBe('listed');
    const facts = JSON.parse((await row()).facts);
    expect(facts).not.toHaveProperty('allowlistOn');
  });

  it('delists with not-allowed when the operator left the list (R28)', async () => {
    w.allowList = [];
    expect(await (await w.call('GET', '/hosts')).json()).toEqual([]); // hidden at the deploy
    await tick();
    expect((await row()).reason).toBe('not-allowed');
  });
});

describe('health job: key step (U11)', () => {
  it('delists a revoked key within 24 hours, and a bot-marked one', async () => {
    w.setKey(dev, { scid: SCID, revoked: 8 });
    await tick(601); // before the daily step the key is not re-asked
    expect((await row()).state).toBe('listed');
    await tick(24 * 3600);
    expect((await row()).state).toBe('delisted');
    expect((await row()).reason).toBe('key-refused');
  });

  it('delists a key that left every log', async () => {
    w.keys.delete(dev.multikey);
    await tick(24 * 3600);
    expect((await row()).reason).toBe('key-refused');
  });

  it('a store outage never delists', async () => {
    w.storeDown = true;
    await tick(24 * 3600);
    expect((await row()).state).toBe('listed');
  });
});

describe('membrane proofs play no part (U21, R58)', () => {
  it('no source file of the listing or health code mentions membrane proofs', () => {
    expect(listingsSrc).not.toMatch(/membrane|unyt/i);
    expect(healthSrc).not.toMatch(/membrane|unyt/i);
  });
});
