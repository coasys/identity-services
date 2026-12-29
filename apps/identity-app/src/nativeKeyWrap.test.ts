import { describe, expect, it } from 'vitest';
import { fromBase64, nativeKeyWrap, toBase64, webKeyWrap, type NativeKeyWrapPlugin, type WrapKeyStore } from './nativeKeyWrap';

const memoryKeys = (): WrapKeyStore & { size: () => number } => {
  const keys = new Map<string, CryptoKey>();
  return {
    get: async (slot) => keys.get(slot),
    put: async (slot, key) => void keys.set(slot, key),
    delete: async (slot) => void keys.delete(slot),
    size: () => keys.size,
  };
};

const secret = toBase64(Uint8Array.from({ length: 32 }, (_, i) => i));

describe('the web fallback of NativeKeyWrap', () => {
  it('says it is not native storage', async () => {
    expect(await webKeyWrap(memoryKeys()).available()).toEqual({ kind: 'none' });
  });

  it('opens what it sealed, and the sealed bytes are not the secret', async () => {
    const wrap = webKeyWrap(memoryKeys());
    const sealed = await wrap.seal({ slot: 'scid-a', plain: secret });
    expect(fromBase64(sealed.iv)).toHaveLength(12);
    expect(sealed.data).not.toContain(secret);
    expect(await wrap.open({ slot: 'scid-a', ...sealed })).toEqual({ plain: secret });
  });

  it('makes one key per slot, on the first seal, and the key cannot be exported', async () => {
    const keys = memoryKeys();
    const wrap = webKeyWrap(keys);
    await wrap.seal({ slot: 'scid-a', plain: secret });
    await wrap.seal({ slot: 'scid-a', plain: secret });
    await wrap.seal({ slot: 'scid-b', plain: secret });
    expect(keys.size()).toBe(2);
    const key = await keys.get('scid-a');
    expect(key?.extractable).toBe(false);
  });

  it('refuses another slot, changed bytes and a slot it forgot', async () => {
    const wrap = webKeyWrap(memoryKeys());
    const sealed = await wrap.seal({ slot: 'scid-a', plain: secret });
    await wrap.seal({ slot: 'scid-b', plain: secret });
    await expect(wrap.open({ slot: 'scid-b', ...sealed })).rejects.toThrow();
    const bytes = fromBase64(sealed.data);
    bytes[0] ^= 1;
    await expect(wrap.open({ slot: 'scid-a', iv: sealed.iv, data: toBase64(bytes) })).rejects.toThrow();
    await wrap.forget({ slot: 'scid-a' });
    await expect(wrap.open({ slot: 'scid-a', ...sealed })).rejects.toThrow(/no key for slot/);
    await expect(wrap.forget({ slot: 'scid-a' })).resolves.toBeUndefined();
  });

  it('has no stash: that is native only', () => {
    const wrap = webKeyWrap(memoryKeys());
    expect(wrap.stash).toBeUndefined();
    expect(wrap.unstash).toBeUndefined();
  });
});

describe('choosing the plugin', () => {
  const native: NativeKeyWrapPlugin = {
    available: async () => ({ kind: 'keychain' }),
    seal: async () => ({ iv: '', data: '' }),
    open: async () => ({ plain: '' }),
    forget: async () => undefined,
  };

  it('takes the native plugin inside the app, and the fallback in a browser', async () => {
    const fallback = () => webKeyWrap(memoryKeys());
    const g = globalThis as { Capacitor?: unknown };
    try {
      g.Capacitor = { isNativePlatform: () => true, Plugins: { NativeKeyWrap: native } };
      expect(await nativeKeyWrap(fallback).available()).toEqual({ kind: 'keychain' });
      g.Capacitor = { isNativePlatform: () => false, Plugins: { NativeKeyWrap: native } };
      expect(await nativeKeyWrap(fallback).available()).toEqual({ kind: 'none' });
      delete g.Capacitor;
      expect(await nativeKeyWrap(fallback).available()).toEqual({ kind: 'none' });
    } finally {
      delete g.Capacitor;
    }
  });
});
