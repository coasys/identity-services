import { withLock } from './locks';
import {
  forgetReplacedSlot,
  forgetSlot,
  fromBase64,
  markSecret,
  readNativeWrap,
  stashMaster,
  toBase64,
  UNREADABLE,
  type NativeWrap,
  type StashMeta,
} from './nativeWrap';

/**
 * The master key of an identity on this site: the current derived master key `{ index, secret }`
 * (a 32-byte Ed25519 secret), never the 16-byte entropy of the 12 words. It signs key-log events and
 * web sign-ins. Besides the desktop and phone apps, this is the only place a master key may live, so
 * it is sealed here: AES-GCM ciphertext in IndexedDB. In a browser the wrap key is a non-extractable
 * WebCrypto key in the same record. In the phone app the wrap key is `NativeKeyWrap` (Android Keystore,
 * iOS Keychain) and the record keeps `nativeSlot` instead. A script of this origin can ask for a
 * decryption but cannot read the wrap key. The plain secret lives in memory only for the length of one
 * call (`withMaster`), then is zeroed. Native storage protects the key at rest. It does not protect
 * the secret from a script that already runs in this page.
 *
 * The secret's bytes and their meaning come from `@coasys/identity-wasm`; this module only seals them.
 */
export interface SealedMaster {
  /** The identity this master key belongs to. */
  scid: string;
  /** Which master key of the identity this is (m0, m1, ...). Not secret. */
  index: number;
  /** WebCrypto wrap key. Absent when `nativeSlot` names the native key. Not extractable. */
  wrapKey?: CryptoKey;
  /** Slot of the native wrap key. The slot is this identity's scid. Absent in a browser. */
  nativeSlot?: string;
  wrapped: { iv: Uint8Array; data: Uint8Array };
  /** Unix ms. */
  createdAt: number;
}

/** A new master key whose change is on its way: sealed before anything is published, beside the old one. */
export interface SealedNext extends SealedMaster {
  /** The core's `Pending`: the events of the change. No secret. */
  pending: unknown;
}

export interface MasterTx {
  load(): Promise<SealedMaster | undefined>;
  /** Takes the place of the key that is here, and of a change on its way. */
  save(sealed: SealedMaster): Promise<void>;
  saveNext(next: SealedNext): Promise<void>;
  /**
   * The new key `settled` replaces the old one, in one step of the database. False, and nothing changes, when another
   * tab has put another one in its place since it was read.
   */
  keepNext(settled: SealedNext): Promise<boolean>;
  /** Forgets the change `refused`, unless another one has taken its place. */
  dropNext(refused: SealedNext): Promise<void>;
  clear(): Promise<void>;
}

export interface MasterVault {
  load(): Promise<SealedMaster | undefined>;
  /** The new key of a change that is not finished. */
  next(): Promise<SealedNext | undefined>;
  /** Every write is inside this step, under one lock shared by every tab of the origin. */
  exclusive<T>(work: (tx: MasterTx) => Promise<T>): Promise<T>;
}

export const MASTER_LOCK = 'coasys-master-key';
const DB = 'coasys-master-key';
const STORE = 'master';
const SLOT = 'current';
const NEXT = 'next';
/** Slots whose native key is still to be forgotten. Cleared only after `forget` succeeds. */
const FORGET = 'pending-forget';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
  });
}

/** Whether two reads are of the same sealed key: each seal has a random `iv` of its own. */
export const sameSeal = (a: SealedMaster, b: SealedMaster): boolean =>
  a.scid === b.scid && a.index === b.index && a.wrapped.iv.join() === b.wrapped.iv.join();

/** One transaction: all of `act` lands, or nothing. */
async function run<T>(mode: IDBTransactionMode, act: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = act(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request?.result as T);
      transaction.onerror = transaction.onabort = () =>
        reject(transaction.error ?? new Error('IndexedDB request failed'));
    });
  } finally {
    db.close();
  }
}

const read = <T>(slot: string) =>
  run<T | undefined>('readonly', (s) => s.get(slot) as IDBRequest<T | undefined>).then((found) => found ?? undefined);
const loadRaw = () => read<SealedMaster>(SLOT);
const nextRaw = () => read<SealedNext>(NEXT);

/**
 * An IndexedDB record that still holds a WebCrypto wrap key is sealed again under the native key.
 * The native copy is opened and its signature of a fixed message is compared with the WebCrypto copy.
 * Only then does the IndexedDB record lose `wrapKey`. A throw at any step leaves the WebCrypto copy.
 */
async function moveOne(slotName: string, sealed: SealedMaster, plugin: NativeWrap): Promise<void> {
  if (!sealed.wrapKey) return;
  const secret = await decryptWeb(sealed);
  try {
    const webMark = await markSecret(secret);
    const plain = toBase64(secret);
    const sealedBytes = await plugin.seal({ slot: sealed.scid, plain });
    const opened = await plugin.open({ slot: sealed.scid, iv: sealedBytes.iv, data: sealedBytes.data });
    const again = fromBase64(opened.plain);
    let nativeMark = '';
    try {
      nativeMark = await markSecret(again);
    } finally {
      again.fill(0);
    }
    if (nativeMark !== webMark) throw new Error(UNREADABLE);
    const nextRecord: SealedMaster = {
      scid: sealed.scid,
      index: sealed.index,
      nativeSlot: sealed.scid,
      wrapped: { iv: fromBase64(sealedBytes.iv), data: fromBase64(sealedBytes.data) },
      createdAt: sealed.createdAt,
      ...('pending' in sealed ? { pending: (sealed as SealedNext).pending } : {}),
    };
    await run<void>('readwrite', (s) => {
      const found = s.get(slotName) as IDBRequest<SealedMaster | undefined>;
      found.onsuccess = () => {
        if (!found.result?.wrapKey || !sameSeal(found.result, sealed)) return;
        s.put(nextRecord, slotName);
      };
    });
    // A pending key is not the current key. Its stash waits until keepNext.
    if (slotName === SLOT) {
      await stashMaster(plugin, {
        slot: sealed.scid,
        index: sealed.index,
        createdAt: sealed.createdAt,
        iv: sealedBytes.iv,
        data: sealedBytes.data,
      }).catch(() => undefined);
    }
  } finally {
    secret.fill(0);
  }
}

/**
 * Moves a WebCrypto wrap key to the phone, once there is a plugin. A failure leaves the old record.
 * `load` and `next` call this. The debug self-test calls it by name after it has seeded the old record.
 */
export async function adoptNative(): Promise<void> {
  const plugin = readNativeWrap();
  if (!plugin) return;
  for (const [slotName, found] of [
    [SLOT, await loadRaw()],
    [NEXT, await nextRaw()],
  ] as const) {
    if (!found?.wrapKey || found.nativeSlot) continue;
    try {
      await moveOne(slotName, found, plugin);
    } catch {
      /* The WebCrypto copy is still the record. The next read tries again. */
    }
  }
}

const load = async (): Promise<SealedMaster | undefined> => {
  await adoptNative();
  await flushForget();
  return loadRaw();
};
const next = async (): Promise<SealedNext | undefined> => {
  await adoptNative();
  await flushForget();
  return nextRaw();
};

export const indexedDbMasterVault: MasterVault = {
  load,
  next,
  exclusive: (work) =>
    withLock(MASTER_LOCK, () =>
      work({
        load,
        save: async (sealed) => {
          const native = Boolean(readNativeWrap());
          await run<void>('readwrite', (s) => {
            const found = s.get(SLOT) as IDBRequest<SealedMaster | undefined>;
            found.onsuccess = () => {
              s.put(sealed, SLOT);
              s.delete(NEXT);
              if (native) queueForget(s, found.result ?? undefined, sealed);
            };
          });
          await flushForget();
        },
        saveNext: (sealed) => run<void>('readwrite', (s) => void s.put(sealed, NEXT)),
        keepNext: async (settled) => {
          let kept = false;
          let current: SealedMaster | undefined;
          const native = Boolean(readNativeWrap());
          await run<void>('readwrite', (s) => {
            const prevReq = s.get(SLOT) as IDBRequest<SealedMaster | undefined>;
            prevReq.onsuccess = () => {
              const previous = prevReq.result ?? undefined;
              const found = s.get(NEXT) as IDBRequest<SealedNext | undefined>;
              found.onsuccess = () => {
                if (!found.result || !sameSeal(found.result, settled)) return;
                kept = true;
                const { pending: _done, ...sealed } = found.result;
                current = sealed;
                s.put(sealed, SLOT);
                s.delete(NEXT);
                if (native) queueForget(s, previous, sealed);
              };
            };
          });
          if (kept && current) {
            await flushForget();
            await remember(current);
          }
          return kept;
        },
        dropNext: (refused) =>
          run<void>('readwrite', (s) => {
            const found = s.get(NEXT) as IDBRequest<SealedNext | undefined>;
            found.onsuccess = () => {
              if (found.result && sameSeal(found.result, refused)) s.delete(NEXT);
            };
          }),
        clear: async () => {
          const plugin = readNativeWrap();
          const current = await loadRaw();
          const pending = await nextRaw();
          const owed = (await read<string[]>(FORGET)) ?? [];
          if (plugin) {
            const slots = new Set(
              [...owed, current?.nativeSlot, pending?.nativeSlot, current?.scid, pending?.scid].filter(
                (slot): slot is string => Boolean(slot),
              ),
            );
            for (const slot of slots) await forgetSlot(plugin, slot);
          }
          await run<void>('readwrite', (s) => {
            s.delete(SLOT);
            s.delete(NEXT);
            s.delete(FORGET);
          });
        },
      }),
    ),
};

/** A derived master key, as `@coasys/identity-wasm` makes and takes it. */
export interface MasterKey {
  index: number;
  /** 32 bytes. */
  secret: Uint8Array;
}

/**
 * Seals `master` for the identity `scid` and zeroes `master.secret`. It never replaces a master key
 * that is already here unless `replace` is set: a second creation in another tab must not destroy
 * the first. A restore or a rotation sets it, because the person gave the 12 words.
 */
export async function sealMaster(
  vault: MasterVault,
  scid: string,
  master: MasterKey,
  { replace = false, now = Date.now() }: { replace?: boolean; now?: number } = {},
): Promise<void> {
  try {
    const saved = await vault.exclusive(async (tx) => {
      // The slot leaves the list before seal, still under this lock. tx.load() flushes in between.
      await spareBeforeSeal(vault, scid);
      const sealed = await seal(scid, master, now);
      if (!replace && ((await tx.load()) || (await vault.next())))
        throw new Error('a master key is already sealed in this browser');
      await tx.save(sealed);
      return sealed;
    });
    await remember(saved);
  } finally {
    master.secret.fill(0);
  }
}

/**
 * Seals the new master key of a change with the words, beside the one that is here, and zeroes
 * `master.secret`. This runs before anything of the change is published: a page that closes after that
 * still has the key the log then names.
 */
export async function sealNext(vault: MasterVault, scid: string, master: MasterKey, pending: unknown): Promise<void> {
  try {
    await vault.exclusive(async (tx) => {
      await spareBeforeSeal(vault, scid);
      const sealed = await seal(scid, master, Date.now());
      await tx.saveNext({ ...sealed, pending });
    });
  } finally {
    master.secret.fill(0);
  }
}

async function decryptWeb(sealed: SealedMaster): Promise<Uint8Array> {
  if (!sealed.wrapKey) throw new Error(UNREADABLE);
  return new Uint8Array(
    await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: sealed.wrapped.iv as BufferSource },
      sealed.wrapKey,
      sealed.wrapped.data as BufferSource,
    ),
  );
}

async function openNative(sealed: SealedMaster): Promise<Uint8Array> {
  const plugin = readNativeWrap();
  if (!plugin || !sealed.nativeSlot) throw new Error(UNREADABLE);
  try {
    const opened = await plugin.open({
      slot: sealed.nativeSlot,
      iv: toBase64(sealed.wrapped.iv),
      data: toBase64(sealed.wrapped.data),
    });
    return fromBase64(opened.plain);
  } catch {
    throw new Error(UNREADABLE);
  }
}

/** Slots of a different identity. The same scid is a new key of the one that is already here. */
function replacedSlots(previous: SealedMaster | undefined, sealed: SealedMaster): string[] {
  if (!previous) return [];
  const slots = new Set<string>();
  if (previous.scid !== sealed.scid) slots.add(previous.scid);
  if (previous.nativeSlot && previous.nativeSlot !== sealed.scid) slots.add(previous.nativeSlot);
  return [...slots];
}

/**
 * Writes the old slot into this transaction as still to forget.
 * The new record and this list land together, so a failed `forget` can be retried after the save.
 */
function queueForget(s: IDBObjectStore, previous: SealedMaster | undefined, sealed: SealedMaster): void {
  const slots = replacedSlots(previous, sealed);
  if (slots.length === 0) return;
  const pending = s.get(FORGET) as IDBRequest<string[] | undefined>;
  pending.onsuccess = () => {
    const merged = [...new Set([...(pending.result ?? []), ...slots])];
    s.put(merged, FORGET);
  };
}

/** `scid` and `nativeSlot`: both are keystore slots a record can still be using. */
function namedSlots(record: SealedMaster | undefined): string[] {
  if (!record) return [];
  return [record.scid, record.nativeSlot].filter((slot): slot is string => Boolean(slot));
}

/**
 * Takes `slot` off the still-to-forget list before `plugin.seal` writes a key there.
 * Its own transaction, so a flush after that seal no longer names this slot.
 * The caller holds the master lock.
 */
async function spareSlot(slot: string): Promise<void> {
  await run<void>('readwrite', (s) => {
    const found = s.get(FORGET) as IDBRequest<string[] | undefined>;
    found.onsuccess = () => {
      const pending = found.result ?? [];
      if (!pending.includes(slot)) return;
      const left = pending.filter((name) => name !== slot);
      if (left.length === 0) s.delete(FORGET);
      else s.put([...left], FORGET);
    };
  });
}

/** A browser has no forget list. On the phone, the slot is spared under the caller's lock. */
async function spareBeforeSeal(vault: MasterVault, scid: string): Promise<void> {
  if (vault === indexedDbMasterVault && readNativeWrap()) await spareSlot(scid);
}

/**
 * Forgets every slot on the list, except one the current or the next record names (`scid` or `nativeSlot`).
 * That slot is taken off the list and its key stays: the id is in use again.
 * A failure leaves that slot on the list and does not fail the save.
 * `load` and `next` call this, so a later page load tries again.
 */
async function flushForget(): Promise<void> {
  const plugin = readNativeWrap();
  if (!plugin) return;
  const pending = await read<string[]>(FORGET);
  if (!pending?.length) return;
  const live = new Set([...namedSlots(await loadRaw()), ...namedSlots(await nextRaw())]);
  const drop = new Set<string>();
  for (const slot of pending) {
    if (live.has(slot)) {
      drop.add(slot);
      continue;
    }
    try {
      await forgetReplacedSlot(plugin, slot);
      drop.add(slot);
    } catch {
      /* Still to forget. The next page load tries again. */
    }
  }
  if (drop.size === 0) return;
  await run<void>('readwrite', (s) => {
    const found = s.get(FORGET) as IDBRequest<string[] | undefined>;
    found.onsuccess = () => {
      const left = (found.result ?? []).filter((slot) => !drop.has(slot));
      if (left.length === 0) s.delete(FORGET);
      else s.put([...left], FORGET);
    };
  });
}

/** Remembers the sealed blob in native storage after IndexedDB has it. A failure leaves the record. */
async function remember(sealed: SealedMaster): Promise<void> {
  const plugin = readNativeWrap();
  if (!plugin || !sealed.nativeSlot) return;
  await stashMaster(plugin, {
    slot: sealed.nativeSlot,
    index: sealed.index,
    createdAt: sealed.createdAt,
    iv: toBase64(sealed.wrapped.iv),
    data: toBase64(sealed.wrapped.data),
  }).catch(() => undefined);
}

/** Encrypts `master.secret` under a new key, and zeroes it. */
async function seal(scid: string, master: MasterKey, createdAt: number): Promise<SealedMaster> {
  try {
    const plugin = readNativeWrap();
    if (!plugin) {
      const wrapKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = new Uint8Array(
        await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrapKey, master.secret as BufferSource),
      );
      return { scid, index: master.index, wrapKey, wrapped: { iv, data }, createdAt };
    }
    const plain = toBase64(master.secret);
    const webMark = await markSecret(master.secret);
    const sealedBytes = await plugin.seal({ slot: scid, plain });
    const opened = await plugin.open({ slot: scid, iv: sealedBytes.iv, data: sealedBytes.data });
    const again = fromBase64(opened.plain);
    try {
      if ((await markSecret(again)) !== webMark) throw new Error(UNREADABLE);
    } finally {
      again.fill(0);
    }
    return {
      scid,
      index: master.index,
      nativeSlot: scid,
      wrapped: { iv: fromBase64(sealedBytes.iv), data: fromBase64(sealedBytes.data) },
      createdAt,
    };
  } finally {
    master.secret.fill(0);
  }
}

/**
 * Writes a stash the person agreed to use. It does not open the master secret first.
 * A record that is already here is left as it is.
 */
export async function keepStash(vault: MasterVault, meta: StashMeta): Promise<void> {
  await vault.exclusive(async (tx) => {
    if (await tx.load()) return;
    await tx.save({
      scid: meta.slot,
      index: meta.index,
      nativeSlot: meta.slot,
      wrapped: { iv: fromBase64(meta.iv), data: fromBase64(meta.data) },
      createdAt: meta.createdAt,
    });
  });
}

/** Runs `use` with the master key and zeroes its secret after, whether `use` returns or throws. */
export async function withMaster<T>(vault: MasterVault, use: (master: MasterKey) => Promise<T> | T): Promise<T> {
  const sealed = await vault.load();
  if (!sealed) throw new Error('no master key is sealed in this browser');
  return unsealed(sealed, use);
}

/** `withMaster` for a key that was read already. */
export async function unsealed<T>(sealed: SealedMaster, use: (master: MasterKey) => Promise<T> | T): Promise<T> {
  const secret = sealed.nativeSlot ? await openNative(sealed) : await decryptWeb(sealed);
  try {
    return await use({ index: sealed.index, secret });
  } finally {
    secret.fill(0);
  }
}
