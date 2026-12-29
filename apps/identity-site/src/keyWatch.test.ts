import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { hostOn, linkStore, phoneWithIdentity } from '../tests/linkStore.ts';
import { addHostedDevice } from './hostJoin.ts';
import { watchKeys } from './keyWatch.ts';
import type { StoreClient } from './store.ts';

/** A computer that waits for the phone, over one store. `tick` lets one round of the wait pass. */
async function world(shown = async () => undefined) {
  const net = linkStore();
  onTestFinished(net.close);
  const phone = await phoneWithIdentity(net);
  const rounds: (() => void)[] = [];
  const watch = watchKeys({
    store: net.store,
    scid: async () => phone.scid,
    shown,
    sleep: () => new Promise((resolve) => rounds.push(resolve)),
  });
  const tick = async () => {
    const at = rounds.length;
    rounds.at(-1)!();
    await vi.waitFor(() => expect(rounds.length).toBeGreaterThan(at)).catch(() => undefined);
  };
  const addHost = () =>
    addHostedDevice({ vault: phone.vault, store: net.store, host: hostOn(net).executor, scid: phone.scid });
  const wait = async () => {
    const stop = new AbortController();
    const done = vi.fn();
    void watch.next(stop.signal).then(done);
    await vi.waitFor(() => expect(rounds.length).toBeGreaterThan(0));
    return { done, stop };
  };
  return { net, tick, addHost, wait, rounds };
}

describe('the wait for a host that the phone adds', () => {
  it('ends when the key log has a new key of a device, and not before', async () => {
    const w = await world();
    const { done } = await w.wait();
    await w.tick();
    expect(done).not.toHaveBeenCalled();
    await w.addHost();
    w.rounds.at(-1)!();
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
  });

  it('goes on after a lost call to the store', async () => {
    const w = await world();
    const { done } = await w.wait();
    w.net.fail('GET /v1/logs');
    await w.tick();
    await w.addHost();
    w.rounds.at(-1)!();
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
  });

  it('waits until the person is back at the window', async () => {
    let back!: () => void;
    const w = await world(() => new Promise<undefined>((resolve) => (back = () => resolve(undefined))));
    const { done } = await w.wait();
    await w.addHost();
    w.rounds.at(-1)!();
    await vi.waitFor(() => expect(back).toBeDefined());
    expect(done).not.toHaveBeenCalled();
    back();
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
  });

  it('asks the store nothing more once it is stopped', async () => {
    const w = await world();
    const { done, stop } = await w.wait();
    const calls = w.net.calls.length;
    stop.abort();
    w.rounds.at(-1)!();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(w.net.calls).toHaveLength(calls);
    expect(done).not.toHaveBeenCalled();
  });
});

describe('a wait that Check now ended', () => {
  /** A watch over a store whose reads of the log the test lets through one by one, each with the log as it is then. */
  async function heldWorld(shown = async () => undefined) {
    const net = linkStore();
    onTestFinished(net.close);
    const phone = await phoneWithIdentity(net);
    const reads: { pass(): void; lose(): void }[] = [];
    const store = Object.assign(Object.create(net.store) as StoreClient, {
      datedEvents: async (scid: string) => {
        await new Promise<void>((resolve, reject) =>
          reads.push({ pass: resolve, lose: () => reject(new TypeError('Failed to fetch')) }),
        );
        return net.store.datedEvents(scid);
      },
    });
    const watch = watchKeys({ store, scid: async () => phone.scid, shown, sleep: async () => undefined });
    const wait = () => {
      const stop = new AbortController();
      const done = vi.fn();
      void watch.next(stop.signal).then(done);
      return { stop, done };
    };
    const read = async (at: number) => {
      await vi.waitFor(() => expect(reads.length).toBeGreaterThan(at));
      return reads[at];
    };
    const addHost = () =>
      addHostedDevice({ vault: phone.vault, store: net.store, host: hostOn(net).executor, scid: phone.scid });
    const pause = () => new Promise((resolve) => setTimeout(resolve, 20));
    return { wait, read, addHost, pause };
  }

  it('does not take the new key away from the next one, also when its read was still under way', async () => {
    const w = await heldWorld();
    const old = w.wait();
    (await w.read(0)).pass();
    const pending = await w.read(1);
    old.stop.abort();
    const now = w.wait();
    const next = await w.read(2);
    await w.addHost();
    pending.pass();
    await w.pause();
    next.pass();
    await vi.waitFor(() => expect(now.done).toHaveBeenCalledExactlyOnceWith('added'));
    expect(old.done).not.toHaveBeenCalled();
  });

  it('does not take the key away while the person was at another window', async () => {
    const back: (() => void)[] = [];
    const w = await heldWorld(() => new Promise<undefined>((resolve) => back.push(() => resolve(undefined))));
    const old = w.wait();
    (await w.read(0)).pass();
    const pending = await w.read(1);
    await w.addHost();
    pending.pass();
    await vi.waitFor(() => expect(back).toHaveLength(1));
    old.stop.abort();
    const now = w.wait();
    back[0]();
    (await w.read(2)).pass();
    await vi.waitFor(() => expect(back).toHaveLength(2));
    back[1]();
    await vi.waitFor(() => expect(now.done).toHaveBeenCalledExactlyOnceWith('added'));
    expect(old.done).not.toHaveBeenCalled();
  });

  it('asks for one try at the host when the first list came late: the key may be in it already', async () => {
    const w = await heldWorld();
    const first = w.wait();
    (await w.read(0)).lose();
    const late = await w.read(1);
    await w.addHost();
    late.pass();
    await vi.waitFor(() => expect(first.done).toHaveBeenCalledExactlyOnceWith('unsure'));
    // Once: from then on the list is known.
    const next = w.wait();
    (await w.read(2)).pass();
    await w.read(3);
    expect(next.done).not.toHaveBeenCalled();
    next.stop.abort();
  });

  it('does the same when Check now came before the first list did', async () => {
    const w = await heldWorld();
    const old = w.wait();
    await w.read(0);
    old.stop.abort();
    const now = w.wait();
    const next = await w.read(1);
    await w.addHost();
    next.pass();
    await vi.waitFor(() => expect(now.done).toHaveBeenCalledExactlyOnceWith('unsure'));
  });
});
