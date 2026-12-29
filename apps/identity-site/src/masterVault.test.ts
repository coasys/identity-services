import { describe, expect, it, vi } from 'vitest';

import { heldNames } from '../tests/locks.ts';
import { memoryMasterVault } from '../tests/vault.ts';
import {
  indexedDbMasterVault,
  keepStash,
  MASTER_LOCK,
  sealMaster,
  sealNext,
  unsealed,
  withMaster,
} from './masterVault.ts';
import { fromBase64, pendingStash, toBase64, UNREADABLE, type NativeWrap } from './nativeWrap.ts';

const key = (index = 0) => ({ index, secret: Uint8Array.from({ length: 32 }, (_, i) => i + 1) });

describe('the sealed master key', () => {
  it('keeps the secret only as ciphertext under a non-extractable key, and zeroes the caller’s copy', async () => {
    const kept = memoryMasterVault();
    const master = key(2);
    await sealMaster(kept.vault, 'scid1', master, { now: 5 });
    expect(master.secret.every((b) => b === 0)).toBe(true);
    const sealed = kept.saved()!;
    expect(sealed).toMatchObject({ scid: 'scid1', index: 2, createdAt: 5 });
    const wrapKey = sealed.wrapKey;
    if (!wrapKey) throw new Error('the web record has no wrap key');
    expect(wrapKey.extractable).toBe(false);
    expect(sealed.wrapped.data).toHaveLength(48);
    await expect(crypto.subtle.exportKey('raw', wrapKey)).rejects.toThrow();
    expect(Array.from(sealed.wrapped.data)).not.toEqual(Array.from(key().secret));
  });

  it('keeps no entropy of the words: the sealed record holds a derived key and its index only', async () => {
    const kept = memoryMasterVault();
    await sealMaster(kept.vault, 'scid1', key(1));
    expect(Object.keys(kept.saved()!).sort()).toEqual(['createdAt', 'index', 'scid', 'wrapKey', 'wrapped']);
  });

  it('gives the key back for one call and zeroes the secret after, also when the call throws', async () => {
    const kept = memoryMasterVault();
    await sealMaster(kept.vault, 'scid1', key(3));
    let held: Uint8Array | undefined;
    expect(
      await withMaster(kept.vault, (m) => {
        held = m.secret;
        return { index: m.index, secret: Array.from(m.secret) };
      }),
    ).toEqual({ index: 3, secret: Array.from(key().secret) });
    expect(held!.every((b) => b === 0)).toBe(true);
    await expect(
      withMaster(kept.vault, (m) => {
        held = m.secret;
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(held!.every((b) => b === 0)).toBe(true);
  });

  it('never replaces a master key already sealed, also when two tabs create at once', async () => {
    const kept = memoryMasterVault();
    const results = await Promise.allSettled([
      sealMaster(kept.vault, 'first', key()),
      sealMaster(kept.vault, 'second', key()),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    // Whichever got the lock first is kept; the other is refused, not written over it.
    expect(kept.saved()?.scid).toBe(results[0].status === 'fulfilled' ? 'first' : 'second');
    expect(kept.state.writes).toBe(1);
    expect(kept.state.mostRunning).toBe(1);
  });

  it('replaces the sealed key only when a restore or a rotation says so, and zeroes the refused copy too', async () => {
    const kept = memoryMasterVault();
    await sealMaster(kept.vault, 'old', key(0));
    const refused = key(1);
    await expect(sealMaster(kept.vault, 'new', refused)).rejects.toThrow('already sealed');
    expect(refused.secret.every((b) => b === 0)).toBe(true);
    await sealMaster(kept.vault, 'new', key(1), { replace: true });
    expect(kept.saved()).toMatchObject({ scid: 'new', index: 1 });
  });

  it('refuses to open a master key that is not there', async () => {
    await expect(withMaster(memoryMasterVault().vault, () => 1)).rejects.toThrow('no master key');
  });

  function usePlugin(plugin: NativeWrap | undefined): void {
    const g = globalThis as { Capacitor?: unknown };
    if (!plugin) delete g.Capacitor;
    else g.Capacitor = { isNativePlatform: () => true, Plugins: { NativeKeyWrap: plugin } };
  }

  function echoingPlugin(fail: 'seal' | 'open' | 'mismatch' | undefined = undefined): NativeWrap & {
    stashes: Map<string, { iv: string; data: string }>;
  } {
    const kept = new Map<string, string>();
    const stashes = new Map<string, { iv: string; data: string }>();
    return {
      stashes,
      available: async () => ({ kind: 'keystore' }),
      seal: async ({ slot, plain }) => {
        if (fail === 'seal') throw new Error('seal failed');
        const iv = toBase64(crypto.getRandomValues(new Uint8Array(12)));
        const data = toBase64(crypto.getRandomValues(new Uint8Array(8)));
        kept.set(`${slot}:${iv}:${data}`, plain);
        return { iv, data };
      },
      open: async ({ slot, iv, data }) => {
        if (fail === 'open') throw new Error('open failed');
        const plain = kept.get(`${slot}:${iv}:${data}`);
        if (plain === undefined) throw new Error('open failed');
        if (fail === 'mismatch') return { plain: toBase64(new Uint8Array(32)) };
        return { plain };
      },
      forget: async ({ slot }) => {
        for (const name of kept.keys()) if (name.startsWith(`${slot}:`)) kept.delete(name);
        stashes.delete(slot);
      },
      stash: async ({ slot, iv, data }) => void stashes.set(slot, { iv, data }),
      unstash: async ({ slot }) => stashes.get(slot) ?? {},
    };
  }

  it('checks each native read-back with a fresh challenge, not signature equality', async () => {
    const sign = vi.spyOn(crypto.subtle, 'sign');
    usePlugin(echoingPlugin());
    try {
      const kept = memoryMasterVault();
      await sealMaster(kept.vault, 'round-trip', key());
      await sealMaster(kept.vault, 'round-trip', key(), { replace: true });
      expect(sign).toHaveBeenCalledTimes(2);
      expect(sign.mock.calls[0][2]).not.toEqual(sign.mock.calls[1][2]);
      expect(await withMaster(kept.vault, (m) => m.secret.slice())).toEqual(key().secret);
    } finally {
      sign.mockRestore();
      usePlugin(undefined);
    }
  });

  it('refuses a different native copy before replacing the saved key', async () => {
    const kept = memoryMasterVault();
    await sealMaster(kept.vault, 'old', key());
    usePlugin(echoingPlugin('mismatch'));
    try {
      const next = key(1);
      await expect(sealMaster(kept.vault, 'new', next, { replace: true })).rejects.toThrow();
      expect(kept.saved()?.scid).toBe('old');
      expect(next.secret.every((b) => b === 0)).toBe(true);
    } finally {
      usePlugin(undefined);
    }
  });

  it('seals with the native plugin when the page is in the app, and opens that copy', async () => {
    const plugin = echoingPlugin();
    usePlugin(plugin);
    try {
      const kept = memoryMasterVault();
      const master = key(4);
      await sealMaster(kept.vault, 'scid-native', master, { now: 9 });
      expect(master.secret.every((b) => b === 0)).toBe(true);
      const sealed = kept.saved()!;
      expect(sealed.nativeSlot).toBe('scid-native');
      expect(sealed.wrapKey).toBeUndefined();
      expect(await withMaster(kept.vault, (m) => Array.from(m.secret))).toEqual(Array.from(key().secret));
      expect(plugin.stashes.has('scid-native')).toBe(true);
    } finally {
      usePlugin(undefined);
    }
  });

  /**
   * happy-dom has no IndexedDB. This fake is enough for the migration tests: one database, get/put/delete,
   * and a transaction that stays open while `onsuccess` starts the next request.
   */
  function installIndexedDb(): void {
    type Store = Map<string, unknown>;
    const databases = new Map<string, Map<string, Store>>();
    const copy = (value: unknown): unknown => {
      if (!value || typeof value !== 'object' || !('wrapped' in value)) return value;
      const record = value as { wrapped: { iv: Uint8Array; data: Uint8Array } };
      return {
        ...record,
        wrapped: { iv: Uint8Array.from(record.wrapped.iv), data: Uint8Array.from(record.wrapped.data) },
      };
    };
    const databasesApi = (stores: Map<string, Store>) => ({
      close() {},
      createObjectStore(name: string) {
        if (!stores.has(name)) stores.set(name, new Map());
      },
      transaction(name: string) {
        const store = stores.get(name);
        if (!store) throw new Error('no store');
        let pending = 0;
        const tx = {
          error: null as Error | null,
          oncomplete: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onabort: null as (() => void) | null,
          objectStore() {
            return {
              get: (key: string) => enqueue(() => store.get(key)),
              put: (value: unknown, key: string) => enqueue(() => void store.set(key, copy(value))),
              delete: (key: string) => enqueue(() => void store.delete(key)),
            };
          },
        };
        const finish = () => {
          if (pending === 0 && !tx.error) tx.oncomplete?.();
        };
        const enqueue = (work: () => unknown) => {
          pending++;
          const request = {
            result: undefined as unknown,
            error: null as Error | null,
            onsuccess: null as (() => void) | null,
            onerror: null as (() => void) | null,
          };
          queueMicrotask(() => {
            try {
              request.result = work();
              request.onsuccess?.();
            } catch (error) {
              request.error = error as Error;
              tx.error = error as Error;
              request.onerror?.();
              tx.onerror?.();
            } finally {
              pending--;
              queueMicrotask(finish);
            }
          });
          return request;
        };
        queueMicrotask(finish);
        return tx;
      },
    });
    (globalThis as { indexedDB?: unknown }).indexedDB = {
      open(name: string) {
        const request = {
          result: undefined as ReturnType<typeof databasesApi> | undefined,
          error: null as Error | null,
          onsuccess: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onupgradeneeded: null as (() => void) | null,
        };
        queueMicrotask(() => {
          let stores = databases.get(name);
          const api = () => {
            request.result = databasesApi(stores!);
            return request.result;
          };
          if (!stores) {
            stores = new Map();
            databases.set(name, stores);
            api();
            request.onupgradeneeded?.();
          }
          api();
          request.onsuccess?.();
        });
        return request;
      },
    };
  }

  /** The still-to-forget list, through the same fake IndexedDB the vault uses. */
  function forgetList(): Promise<string[]> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('coasys-master-key', 1);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction('master', 'readwrite');
        const found = tx.objectStore('master').get('pending-forget');
        tx.oncomplete = () => {
          db.close();
          resolve((found.result as string[] | undefined) ?? []);
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error ?? new Error('IndexedDB request failed'));
        };
      };
    });
  }

  /** Drops the current record and leaves the still-to-forget list. */
  function dropCurrent(): Promise<void> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('coasys-master-key', 1);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction('master', 'readwrite');
        tx.objectStore('master').delete('current');
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error ?? new Error('IndexedDB request failed'));
        };
      };
    });
  }

  /** `forget` of `slot` throws once, then the real plugin runs. */
  function failSlotOnce(plugin: NativeWrap, slot: string): void {
    let fails = 1;
    const forget = plugin.forget.bind(plugin);
    plugin.forget = async (options) => {
      if (fails > 0 && options.slot === slot) {
        fails -= 1;
        throw new Error('keystore busy');
      }
      return forget(options);
    };
  }

  const restoredSecret = () => Uint8Array.from({ length: 32 }, (_, i) => i + 40);

  it('moves an IndexedDB wrap key to the plugin only after the opened copy matches', async () => {
    installIndexedDb();
    usePlugin(undefined);
    await indexedDbMasterVault.exclusive((tx) => tx.clear());
    const master = key(6);
    await sealMaster(indexedDbMasterVault, 'scid-move', master);
    const plugin = echoingPlugin();
    usePlugin(plugin);
    try {
      const sealed = await indexedDbMasterVault.load();
      expect(sealed?.nativeSlot).toBe('scid-move');
      expect(sealed?.wrapKey).toBeUndefined();
      expect(await withMaster(indexedDbMasterVault, (m) => Array.from(m.secret))).toEqual(Array.from(key(6).secret));
    } finally {
      usePlugin(undefined);
      await indexedDbMasterVault.exclusive((tx) => tx.clear());
    }
  });

  it.each(['seal', 'open', 'mismatch'] as const)(
    'leaves the IndexedDB wrap key when native %s fails',
    async (fail) => {
      installIndexedDb();
      usePlugin(undefined);
      await indexedDbMasterVault.exclusive((tx) => tx.clear());
      await sealMaster(indexedDbMasterVault, 'scid-keep', key(8));
      usePlugin(echoingPlugin(fail));
      try {
        const sealed = await indexedDbMasterVault.load();
        expect(sealed?.wrapKey?.extractable).toBe(false);
        expect(sealed?.nativeSlot).toBeUndefined();
        expect(await withMaster(indexedDbMasterVault, (m) => m.index)).toBe(8);
      } finally {
        usePlugin(undefined);
        await indexedDbMasterVault.exclusive((tx) => tx.clear());
      }
    },
  );

  it('finds no stash when native storage has nothing, and names an unreadable key', async () => {
    const plugin = echoingPlugin();
    expect(await pendingStash(plugin)).toBeUndefined();
    usePlugin(plugin);
    try {
      const kept = memoryMasterVault();
      kept.set({
        scid: 'missing',
        index: 0,
        nativeSlot: 'missing',
        wrapped: { iv: new Uint8Array(12), data: new Uint8Array([1]) },
        createdAt: 1,
      });
      await expect(withMaster(kept.vault, () => 1)).rejects.toThrow(UNREADABLE);
    } finally {
      usePlugin(undefined);
    }
  });

  it('writes a stash the person accepted, and does not replace a key that is already here', async () => {
    const plugin = echoingPlugin();
    usePlugin(plugin);
    try {
      const kept = memoryMasterVault();
      await keepStash(kept.vault, {
        slot: 'scid-stash',
        index: 1,
        createdAt: 3,
        iv: toBase64(new Uint8Array(12)),
        data: toBase64(new Uint8Array([1, 2, 3])),
      });
      expect(kept.saved()).toMatchObject({ scid: 'scid-stash', index: 1, nativeSlot: 'scid-stash' });
      await keepStash(kept.vault, {
        slot: 'other',
        index: 0,
        createdAt: 1,
        iv: toBase64(new Uint8Array(12)),
        data: toBase64(new Uint8Array([4])),
      });
      expect(kept.saved()?.scid).toBe('scid-stash');
      expect(fromBase64(toBase64(Uint8Array.from([1, 2])))).toEqual(Uint8Array.from([1, 2]));
    } finally {
      usePlugin(undefined);
    }
  });

  it('keeps the IndexedDB record when forget fails for a reason other than a missing item', async () => {
    installIndexedDb();
    const plugin = echoingPlugin();
    usePlugin(plugin);
    try {
      await sealMaster(indexedDbMasterVault, 'scid-keep', key(1));
      plugin.forget = async () => {
        throw new Error('keystore busy');
      };
      await expect(indexedDbMasterVault.exclusive((tx) => tx.clear())).rejects.toThrow('keystore busy');
      expect((await indexedDbMasterVault.load())?.scid).toBe('scid-keep');
    } finally {
      plugin.forget = async () => undefined;
      await indexedDbMasterVault.exclusive((tx) => tx.clear()).catch(() => undefined);
      usePlugin(undefined);
    }
  });

  it('forgets the old native key and its stash when a save replaces one ID with another', async () => {
    installIndexedDb();
    const plugin = echoingPlugin();
    usePlugin(plugin);
    try {
      await sealMaster(indexedDbMasterVault, 'scid-a', key(1), { now: 1 });
      const old = plugin.stashes.get('scid-a');
      expect(old?.iv).toBeTruthy();
      await sealMaster(indexedDbMasterVault, 'scid-b', key(2), { replace: true, now: 2 });
      expect(plugin.stashes.has('scid-a')).toBe(false);
      expect(plugin.stashes.has('scid-a#meta')).toBe(false);
      await expect(plugin.open({ slot: 'scid-a', iv: old!.iv, data: old!.data })).rejects.toThrow();
      expect(plugin.stashes.has('scid-b')).toBe(true);
      expect((await indexedDbMasterVault.load())?.scid).toBe('scid-b');
    } finally {
      await indexedDbMasterVault.exclusive((tx) => tx.clear());
      usePlugin(undefined);
    }
  });

  it('forgets the old slot on the next page load when forget fails once after a save', async () => {
    installIndexedDb();
    const plugin = echoingPlugin();
    usePlugin(plugin);
    try {
      await sealMaster(indexedDbMasterVault, 'scid-a', key(1), { now: 1 });
      const old = { ...plugin.stashes.get('scid-a')! };
      let fails = 1;
      let forgotA = 0;
      const forget = plugin.forget.bind(plugin);
      plugin.forget = async (options) => {
        if (fails > 0 && options.slot === 'scid-a') {
          fails -= 1;
          throw new Error('keystore busy');
        }
        if (options.slot === 'scid-a') forgotA += 1;
        return forget(options);
      };
      await sealMaster(indexedDbMasterVault, 'scid-b', key(2), { replace: true, now: 2 });
      expect(plugin.stashes.has('scid-b')).toBe(true);
      expect(plugin.stashes.has('scid-a')).toBe(true);
      await indexedDbMasterVault.load();
      expect(forgotA).toBe(1);
      expect(plugin.stashes.has('scid-a')).toBe(false);
      expect(plugin.stashes.has('scid-a#meta')).toBe(false);
      await expect(plugin.open({ slot: 'scid-a', iv: old.iv, data: old.data })).rejects.toThrow();
      expect(plugin.stashes.has('scid-b')).toBe(true);
      expect((await indexedDbMasterVault.load())?.scid).toBe('scid-b');
      expect(forgotA).toBe(1);
    } finally {
      plugin.forget = async () => undefined;
      await indexedDbMasterVault.exclusive((tx) => tx.clear()).catch(() => undefined);
      usePlugin(undefined);
    }
  });

  it('opens the restored id after a failed forget left its slot on the list', async () => {
    installIndexedDb();
    const plugin = echoingPlugin();
    usePlugin(plugin);
    try {
      await sealMaster(indexedDbMasterVault, 'scid-a', key(1), { now: 1 });
      failSlotOnce(plugin, 'scid-a');
      await sealMaster(indexedDbMasterVault, 'scid-b', key(2), { replace: true, now: 2 });
      expect(await forgetList()).toContain('scid-a');
      const expected = Array.from(restoredSecret());
      await sealMaster(
        indexedDbMasterVault,
        'scid-a',
        { index: 4, secret: restoredSecret() },
        { replace: true, now: 4 },
      );
      // A later read flushes the list over the same IndexedDB and plugin.
      await indexedDbMasterVault.load();
      expect(
        await withMaster(indexedDbMasterVault, (m) => ({ index: m.index, secret: Array.from(m.secret) })),
      ).toEqual({ index: 4, secret: expected });
    } finally {
      plugin.forget = async () => undefined;
      await indexedDbMasterVault.exclusive((tx) => tx.clear()).catch(() => undefined);
      usePlugin(undefined);
    }
  });

  it('opens the next key after a failed forget left its slot on the list', async () => {
    installIndexedDb();
    const plugin = echoingPlugin();
    usePlugin(plugin);
    try {
      await sealMaster(indexedDbMasterVault, 'scid-a', key(1), { now: 1 });
      failSlotOnce(plugin, 'scid-a');
      await sealMaster(indexedDbMasterVault, 'scid-b', key(2), { replace: true, now: 2 });
      expect(await forgetList()).toContain('scid-a');
      const expected = Array.from(restoredSecret());
      await sealNext(indexedDbMasterVault, 'scid-a', { index: 5, secret: restoredSecret() }, { events: [] });
      await indexedDbMasterVault.load();
      const pending = await indexedDbMasterVault.next();
      if (!pending) throw new Error('the next key was not saved');
      expect(await unsealed(pending, (m) => ({ index: m.index, secret: Array.from(m.secret) }))).toEqual({
        index: 5,
        secret: expected,
      });
    } finally {
      plugin.forget = async () => undefined;
      await indexedDbMasterVault.exclusive((tx) => tx.clear()).catch(() => undefined);
      usePlugin(undefined);
    }
  });

  it('opens a first save when load flushes between seal and save', async () => {
    installIndexedDb();
    const plugin = echoingPlugin();
    usePlugin(plugin);
    try {
      await sealMaster(indexedDbMasterVault, 'scid-a', key(1), { now: 1 });
      failSlotOnce(plugin, 'scid-a');
      await sealMaster(indexedDbMasterVault, 'scid-b', key(2), { replace: true, now: 2 });
      expect(await forgetList()).toContain('scid-a');
      // No current record, so this is a first save: tx.load() flushes between seal and save.
      await dropCurrent();
      const expected = Array.from(restoredSecret());
      await sealMaster(indexedDbMasterVault, 'scid-a', { index: 6, secret: restoredSecret() }, { now: 6 });
      await indexedDbMasterVault.load();
      expect(
        await withMaster(indexedDbMasterVault, (m) => ({ index: m.index, secret: Array.from(m.secret) })),
      ).toEqual({ index: 6, secret: expected });
    } finally {
      plugin.forget = async () => undefined;
      await indexedDbMasterVault.exclusive((tx) => tx.clear()).catch(() => undefined);
      usePlugin(undefined);
    }
  });

  it('forgets the previous identity when keepNext replaces it with a different one', async () => {
    installIndexedDb();
    const plugin = echoingPlugin();
    usePlugin(plugin);
    try {
      await sealMaster(indexedDbMasterVault, 'scid-a', key(1), { now: 1 });
      const old = { ...plugin.stashes.get('scid-a')! };
      await sealNext(indexedDbMasterVault, 'scid-b', key(2), { events: [] });
      expect(plugin.stashes.get('scid-a')).toEqual(old);
      const pending = await indexedDbMasterVault.next();
      if (!pending) throw new Error('the next key was not saved');
      expect(pending.scid).toBe('scid-b');
      expect(await indexedDbMasterVault.exclusive((tx) => tx.keepNext(pending))).toBe(true);
      expect((await indexedDbMasterVault.load())?.scid).toBe('scid-b');
      expect(plugin.stashes.has('scid-a')).toBe(false);
      expect(plugin.stashes.has('scid-a#meta')).toBe(false);
      await expect(plugin.open({ slot: 'scid-a', iv: old.iv, data: old.data })).rejects.toThrow();
      expect(plugin.stashes.has('scid-b')).toBe(true);
    } finally {
      await indexedDbMasterVault.exclusive((tx) => tx.clear());
      usePlugin(undefined);
    }
  });

  it('stashes the current key only: sealNext leaves it, keepNext replaces it', async () => {
    installIndexedDb();
    const plugin = echoingPlugin();
    usePlugin(plugin);
    try {
      await sealMaster(indexedDbMasterVault, 'scid-rot', key(1), { now: 1 });
      const current = { ...plugin.stashes.get('scid-rot')! };
      await sealNext(indexedDbMasterVault, 'scid-rot', key(2), { events: [] });
      expect(plugin.stashes.get('scid-rot')).toEqual(current);
      const pending = await indexedDbMasterVault.next();
      if (!pending) throw new Error('the next key was not saved');
      await indexedDbMasterVault.exclusive((tx) => tx.dropNext(pending));
      expect(plugin.stashes.get('scid-rot')).toEqual(current);
      await sealNext(indexedDbMasterVault, 'scid-rot', key(3), { events: [3] });
      const again = await indexedDbMasterVault.next();
      if (!again) throw new Error('the next key was not saved');
      expect(plugin.stashes.get('scid-rot')).toEqual(current);
      expect(await indexedDbMasterVault.exclusive((tx) => tx.keepNext(again))).toBe(true);
      expect(plugin.stashes.get('scid-rot')).not.toEqual(current);
      expect(plugin.stashes.get('scid-rot')?.iv).toBeTruthy();
    } finally {
      await indexedDbMasterVault.exclusive((tx) => tx.clear());
      usePlugin(undefined);
    }
  });

  it('throws when the app has no native plugin, and does not seal a web key', async () => {
    const g = globalThis as { Capacitor?: unknown };
    g.Capacitor = { isNativePlatform: () => true, Plugins: {} };
    try {
      const kept = memoryMasterVault();
      await expect(sealMaster(kept.vault, 'scid-missing', key(1))).rejects.toThrow(
        'This phone has no key store. Coasys ID will not keep a key here.',
      );
      expect(kept.saved()).toBeUndefined();
    } finally {
      usePlugin(undefined);
    }
  });

  it('writes to IndexedDB only while holding the cross-tab lock', async () => {
    let during: boolean | undefined;
    await indexedDbMasterVault.exclusive(async () => {
      during = heldNames.has(MASTER_LOCK);
    });
    expect(during).toBe(true);
    expect(heldNames.has(MASTER_LOCK)).toBe(false);
  });
});
