/**
 * The phone's wrap key, when this page runs inside the Coasys ID app.
 * The plugin is `NativeKeyWrap` (`apps/identity-app/src/nativeKeyWrap.ts`). A browser has no plugin:
 * the wrap key stays a non-extractable WebCrypto key in the sealed record.
 * Nothing here writes a secret to a log, a console message or an error.
 */

export interface NativeSealed {
  iv: string;
  data: string;
}

export interface NativeWrap {
  available(): Promise<{ kind: string }>;
  seal(options: { slot: string; plain: string }): Promise<NativeSealed>;
  open(options: { slot: string } & NativeSealed): Promise<{ plain: string }>;
  forget(options: { slot: string }): Promise<void>;
  stash?(options: { slot: string } & NativeSealed): Promise<void>;
  unstash?(options: { slot: string }): Promise<Partial<NativeSealed>>;
}

/** Shown when the native key cannot be opened. The recovery phrase is the way back. No secret in the text. */
export const UNREADABLE = 'The key on this phone cannot be opened. Restore your ID with your recovery phrase.';

/** The app is running and the native plugin is not there. A web key must not stand in for it. */
export const NATIVE_MISSING = 'This phone has no key store. Coasys ID will not keep a key here.';

/** The person must agree before a stash from a fresh WebView is used. */
export const STASH_QUESTION = 'This phone still holds an identity. Use it?';

const INDEX_SLOT = 'coasys-stash-index';

export const toBase64 = (bytes: Uint8Array): string => {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};

export const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  Plugins?: { NativeKeyWrap?: NativeWrap };
}

/** True inside the app. Platform detection uses `androidBridge`, which the fail-closed path removes. */
function runningInApp(cap: CapacitorGlobal | undefined): boolean {
  if (cap?.isNativePlatform?.()) return true;
  return typeof (globalThis as { WEBVIEW_SERVER_URL?: unknown }).WEBVIEW_SERVER_URL === 'string';
}

/**
 * The native plugin, or undefined in a browser and in tests that do not set one.
 * Inside the app a missing plugin is an error: the page must not seal a web key instead.
 */
export function readNativeWrap(): NativeWrap | undefined {
  const cap = (globalThis as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!runningInApp(cap)) return undefined;
  const plugin = cap?.Plugins?.NativeKeyWrap;
  if (!plugin?.seal || !plugin.open || !plugin.forget) throw new Error(NATIVE_MISSING);
  return plugin;
}

const ED25519_PKCS8 = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

/**
 * Verify the opened copy against the original slot secret, never a public key supplied
 * by the plugin. WebKit can produce different valid signatures for identical input.
 */
export async function verifyNativeCopy(expected: Uint8Array, plain: string): Promise<void> {
  const { getPublicKeyAsync } = await import('@noble/ed25519');
  const raw = await getPublicKeyAsync(expected);
  const publicKey = await crypto.subtle.importKey('raw', new Uint8Array(raw), 'Ed25519', false, ['verify']);
  const opened = fromBase64(plain);
  const pkcs8 = new Uint8Array(ED25519_PKCS8.length + 32);
  try {
    if (opened.length !== 32) throw new Error(UNREADABLE);
    pkcs8.set(ED25519_PKCS8);
    pkcs8.set(opened, ED25519_PKCS8.length);
    const key = await crypto.subtle.importKey('pkcs8', pkcs8, 'Ed25519', false, ['sign']);
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const signature = await crypto.subtle.sign('Ed25519', key, challenge);
    if (!(await crypto.subtle.verify('Ed25519', publicKey, signature, challenge))) throw new Error(UNREADABLE);
  } finally {
    opened.fill(0);
    pkcs8.fill(0);
  }
}

export interface StashMeta {
  slot: string;
  index: number;
  createdAt: number;
  iv: string;
  data: string;
}

const textBytes = (value: string) => new TextEncoder().encode(value);

async function sealedMeta(plugin: NativeWrap, slot: string, plain: string): Promise<void> {
  const sealed = await plugin.seal({ slot, plain });
  const opened = await plugin.open({ slot, ...sealed });
  if (opened.plain !== plain) throw new Error(UNREADABLE);
  await plugin.stash?.({ slot, ...sealed });
}

/** Keeps the sealed blob, and the index of the key, so a WebView reset can ask to bring it back. */
export async function stashMaster(plugin: NativeWrap, meta: StashMeta): Promise<void> {
  if (!plugin.stash) return;
  await plugin.stash({ slot: meta.slot, iv: meta.iv, data: meta.data });
  const body = JSON.stringify({ index: meta.index, createdAt: meta.createdAt });
  await sealedMeta(plugin, `${meta.slot}#meta`, toBase64(textBytes(body)));
  await sealedMeta(plugin, INDEX_SLOT, toBase64(textBytes(meta.slot)));
}

/**
 * A sealed master key that survived in native storage while IndexedDB did not.
 * Undefined when there is nothing to ask about. Does not open the master secret.
 */
export async function pendingStash(plugin: NativeWrap | undefined = readNativeWrap()): Promise<StashMeta | undefined> {
  if (!plugin?.unstash) return undefined;
  const index = await plugin.unstash({ slot: INDEX_SLOT });
  if (!index.iv || !index.data) return undefined;
  let slot = '';
  try {
    const opened = await plugin.open({ slot: INDEX_SLOT, iv: index.iv, data: index.data });
    slot = new TextDecoder().decode(fromBase64(opened.plain));
  } catch {
    return undefined;
  }
  if (!slot) return undefined;
  const blob = await plugin.unstash({ slot });
  const metaBlob = await plugin.unstash({ slot: `${slot}#meta` });
  if (!blob.iv || !blob.data || !metaBlob.iv || !metaBlob.data) return undefined;
  try {
    const opened = await plugin.open({ slot: `${slot}#meta`, iv: metaBlob.iv, data: metaBlob.data });
    const parsed = JSON.parse(new TextDecoder().decode(fromBase64(opened.plain))) as {
      index?: number;
      createdAt?: number;
    };
    if (typeof parsed.index !== 'number' || typeof parsed.createdAt !== 'number') return undefined;
    return { slot, index: parsed.index, createdAt: parsed.createdAt, iv: blob.iv, data: blob.data };
  } catch {
    return undefined;
  }
}

/** A slot that was never there. Any other failure must reach the caller. */
function missingItem(error: unknown): boolean {
  const message = error instanceof Error ? error.message : '';
  return /missing item/i.test(message);
}

async function forgetOne(plugin: NativeWrap, slot: string): Promise<void> {
  try {
    await plugin.forget({ slot });
  } catch (error) {
    if (missingItem(error)) return;
    throw error;
  }
}

/** Drops the native key and its stash. A missing slot is not an error. Any other error is. */
export async function forgetSlot(plugin: NativeWrap, slot: string): Promise<void> {
  await forgetOne(plugin, slot);
  await forgetOne(plugin, `${slot}#meta`);
  await forgetOne(plugin, INDEX_SLOT);
}

/**
 * Drops a replaced identity's key and its meta.
 * The stash index is left alone: it names whichever key is current, and a later retry must not erase it.
 */
export async function forgetReplacedSlot(plugin: NativeWrap, slot: string): Promise<void> {
  await forgetOne(plugin, slot);
  await forgetOne(plugin, `${slot}#meta`);
}
