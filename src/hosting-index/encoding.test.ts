import { describe, expect, it } from 'vitest';
import { encodeEd25519Multikey } from '../vouch/note';
import {
  b64urlDecode,
  b64urlEncode,
  didKeyFromSeed,
  didKeyToMultikey,
  multikeyToDidKey,
  verifyEd25519,
} from './encoding';

// base58btc, JCS, signing bytes and multikeys are tested with their code in vouch/note.test.ts.

describe('did:key', () => {
  it('reads the multikey inside a did:key', () => {
    const mk = encodeEd25519Multikey(Uint8Array.from({ length: 32 }, (_, i) => i + 1));
    expect(didKeyToMultikey(multikeyToDidKey(mk))).toBe(mk);
    expect(didKeyToMultikey('did:web:x')).toBeNull();
    expect(didKeyToMultikey('did:key:z6Mkbad')).toBeNull();
  });
});

describe('base64url', () => {
  it('round-trips and refuses other characters', () => {
    const bytes = Uint8Array.from([0, 250, 255, 62, 63]);
    expect(b64urlDecode(b64urlEncode(bytes))).toEqual(bytes);
    expect(b64urlDecode('a+b')).toBeNull();
  });
});

describe('verifyEd25519', () => {
  it('accepts a good signature and refuses a bad or malformed one', async () => {
    const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const raw = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
    const mk = encodeEd25519Multikey(raw);
    const msg = new TextEncoder().encode('hello');
    const sig = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, msg));
    const { base58Encode } = await import('../vouch/note');
    expect(await verifyEd25519(mk, `z${base58Encode(sig)}`, msg)).toBe(true);
    expect(await verifyEd25519(mk, `z${base58Encode(sig)}`, new TextEncoder().encode('other'))).toBe(false);
    expect(await verifyEd25519(mk, 'nope', msg)).toBe(false);
  });
});

describe('didKeyFromSeed', () => {
  it('derives a stable did:key from a 32-byte seed and refuses other lengths', async () => {
    const seed = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
    const a = await didKeyFromSeed(seed);
    expect(a).toMatch(/^did:key:z6Mk/);
    expect(await didKeyFromSeed(seed)).toBe(a);
    expect(await didKeyFromSeed('AAEC')).toBeNull();
  });
});
