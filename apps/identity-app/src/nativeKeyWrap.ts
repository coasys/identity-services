/**
 * NativeKeyWrap: the key that seals the master key lives in the phone's own key storage, not in the
 * WebView. iOS keeps it in the Keychain, Android in the Keystore. The plugin never gives a key out: it
 * seals and opens bytes with it. `masterVault` keeps its sealed copy and its transactions as today; only
 * the wrap key moves.
 *
 * Contract (iOS Swift and Android Kotlin implement exactly these calls):
 * - One AES-256-GCM key per `slot`. A slot is an identity's scid. The key is made on the first `seal`
 *   of the slot, is never exportable, stays on this device only (iOS: `ThisDeviceOnly`, not synchronizable;
 *   Android: Keystore, StrongBox when present, not in backups). No cloud copy of any kind.
 * - Phase 1 asks for no user authentication before `open`. Biometrics come later.
 * - `plain`, `iv` and `data` are standard base64. `iv` is 12 bytes. `data` is the ciphertext with its tag.
 * - `open` of a slot with no key, or of bytes the key did not seal, rejects. It never answers with
 *   other bytes.
 * - `forget` deletes the slot's key (and its stash). A slot with no key is not an error.
 * - `stash` / `unstash` keep a copy of the SEALED blob (never the plain secret) in the app's native
 *   no-backup storage, so a WebView storage reset does not lose the identity while the key survives.
 *   They are optional: the web fallback has neither. `unstash` answers `{}` when nothing is stashed.
 *   An `unstash` that finds a blob on a fresh install must not be used silently: the UI asks the person
 *   first ("This phone still holds an identity. Use it?").
 */

import { registerPlugin } from '@capacitor/core';

export type NativeKeyKind = 'keychain' | 'keystore' | 'none';

export interface Sealed {
  iv: string;
  data: string;
}

export interface NativeKeyWrapPlugin {
  available(): Promise<{ kind: NativeKeyKind }>;
  seal(options: { slot: string; plain: string }): Promise<Sealed>;
  open(options: { slot: string } & Sealed): Promise<{ plain: string }>;
  forget(options: { slot: string }): Promise<void>;
  stash?(options: { slot: string } & Sealed): Promise<void>;
  unstash?(options: { slot: string }): Promise<Partial<Sealed>>;
}

/** Where the web fallback keeps its non-extractable keys. IndexedDB in a page; a Map in tests. */
export interface WrapKeyStore {
  get(slot: string): Promise<CryptoKey | undefined>;
  put(slot: string, key: CryptoKey): Promise<void>;
  delete(slot: string): Promise<void>;
}

export const toBase64 = (bytes: Uint8Array): string => {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};

export const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

const IV_BYTES = 12;

/**
 * The web fallback, today's WebCrypto path: a non-extractable AES-GCM key per slot, kept in the WebView.
 * It reports `none`, because the key lives with the sealed copy and a WebView reset loses both.
 */
export function webKeyWrap(store: WrapKeyStore, subtle: SubtleCrypto = crypto.subtle): NativeKeyWrapPlugin {
  const keyFor = async (slot: string, make: boolean): Promise<CryptoKey> => {
    const known = await store.get(slot);
    if (known) return known;
    if (!make) throw new Error(`NativeKeyWrap: no key for slot ${slot}`);
    const key = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await store.put(slot, key);
    return key;
  };
  return {
    available: async () => ({ kind: 'none' }),
    async seal({ slot, plain }) {
      const key = await keyFor(slot, true);
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const data = new Uint8Array(
        await subtle.encrypt({ name: 'AES-GCM', iv }, key, fromBase64(plain) as BufferSource),
      );
      return { iv: toBase64(iv), data: toBase64(data) };
    },
    async open({ slot, iv, data }) {
      const key = await keyFor(slot, false);
      const plain = new Uint8Array(
        await subtle.decrypt(
          { name: 'AES-GCM', iv: fromBase64(iv) as BufferSource },
          key,
          fromBase64(data) as BufferSource,
        ),
      );
      return { plain: toBase64(plain) };
    },
    forget: ({ slot }) => store.delete(slot),
  };
}

const DB = 'coasys-native-key-wrap';
const STORE = 'keys';

function request<T>(mode: IDBTransactionMode, act: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open(DB, 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
    opening.onerror = () => reject(opening.error ?? new Error('IndexedDB open failed'));
    opening.onsuccess = () => {
      const db = opening.result;
      const tx = db.transaction(STORE, mode);
      const req = act(tx.objectStore(STORE));
      tx.oncomplete = () => (db.close(), resolve(req.result));
      tx.onerror = () => (db.close(), reject(tx.error ?? new Error('IndexedDB request failed')));
    };
  });
}

/** The fallback's keys in IndexedDB. CryptoKey objects go in by structured clone and are never exported. */
export const indexedDbWrapKeys: WrapKeyStore = {
  get: (slot) => request<CryptoKey | undefined>('readonly', (s) => s.get(slot)),
  put: async (slot, key) => void (await request('readwrite', (s) => s.put(key, slot))),
  delete: async (slot) => void (await request('readwrite', (s) => s.delete(slot))),
};

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  Plugins?: Record<string, unknown>;
}

/**
 * The plugin to use here: the native one inside the app, the web fallback in a browser.
 * `registerPlugin('NativeKeyWrap')` installs the bridge proxy when the page is native and nothing
 * has registered the plugin yet. A test can still put a fake on `Capacitor.Plugins.NativeKeyWrap`.
 */
export function nativeKeyWrap(fallback: () => NativeKeyWrapPlugin = () => webKeyWrap(indexedDbWrapKeys)): NativeKeyWrapPlugin {
  const capacitor = (globalThis as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!capacitor?.isNativePlatform?.()) return fallback();
  const existing = capacitor.Plugins?.NativeKeyWrap as NativeKeyWrapPlugin | undefined;
  if (existing) return existing;
  return registerPlugin<NativeKeyWrapPlugin>('NativeKeyWrap');
}
