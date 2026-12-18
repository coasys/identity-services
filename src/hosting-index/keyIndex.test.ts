import { beforeEach, describe, expect, it } from 'vitest';
import { World, makeSigner, type Signer } from './fixtures';
import { DID_PREFIX, didOf } from './encoding';
import { resolveKey } from './keyIndex';

const BARE = 'zQmOperatorBare0001';
let w: World;
let dev: Signer;

beforeEach(async () => {
  w = await World.create();
  dev = await makeSigner();
});

/** Serve an answer written out by hand, shaped exactly like the store's GET /v1/keys/{multikey}. */
async function serve(over: Record<string, unknown> = {}, headScid = BARE) {
  const unsigned = { scid: headScid, seq: 3, hash: 'zHash', time: w.now, store: w.store.did };
  const sig = await w.store.sign('coasys:head', unsigned);
  const body = { did: `did:scid:coasys:1:${BARE}`, keyId: 'd1', added: 1, revoked: null, unlinked: null, bot: false, head: { ...unsigned, sig }, ...over };
  const deps = { ...w.deps, fetch: (async () => Response.json(body)) as unknown as typeof fetch };
  return resolveKey(w.env, deps, dev.multikey);
}

describe('key index contract with the store', () => {
  it('didOf builds the full did from a bare scid', () => {
    expect(didOf(BARE)).toBe(`${DID_PREFIX}${BARE}`);
  });

  it('valid: bare head scid, full did, bot false, no revoked or unlinked', async () => {
    expect(await serve()).toEqual({ found: true, scid: `did:scid:coasys:1:${BARE}`, valid: true });
  });

  it('a head naming another scid is refused', async () => {
    await expect(serve({}, 'zQmSomeoneElse')).rejects.toMatchObject({ code: 'store-unavailable' });
  });

  it('a head scid written as a full did is refused (the store sends it bare)', async () => {
    await expect(serve({}, `did:scid:coasys:1:${BARE}`)).rejects.toMatchObject({ code: 'store-unavailable' });
  });

  it('unlinked is revoked', async () => {
    expect(await serve({ unlinked: 7 })).toMatchObject({ valid: false, why: 'revoked' });
  });

  it('revoked is revoked', async () => {
    expect(await serve({ revoked: 7 })).toMatchObject({ valid: false, why: 'revoked' });
  });

  it('bot true is bot', async () => {
    expect(await serve({ bot: true })).toMatchObject({ valid: false, why: 'bot' });
  });

  it('omitted revoked and unlinked count as none', async () => {
    expect(await serve({ revoked: undefined, unlinked: undefined })).toMatchObject({ valid: true });
  });
});
