import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { hostOn, linkStore, phoneWithIdentity } from '../tests/linkStore.ts';
import { addHostedDevice } from './hostJoin.ts';
import { watchKeys } from './keyWatch.ts';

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
