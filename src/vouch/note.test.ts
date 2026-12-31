import { describe, it, expect } from 'vitest';
import {
  base58Decode,
  base58Encode,
  canonicalJson,
  decodeEd25519Multikey,
  decodeProofValue,
  encodeEd25519Multikey,
  hexToBytes,
  noteSigningBytes,
  signingBytes,
  signNote,
  verifyBytes,
  verifyNote,
  vouchingKeyFromSeed,
  VOUCH_DOMAIN,
} from './note';
import { DOMAIN_VECTOR, RUST_NOTES } from './test-vectors';

const decoder = new TextDecoder();

describe('canonicalJson (JCS)', () => {
  it('sorts members by UTF-16 code units, recursively, without whitespace', () => {
    expect(canonicalJson({ b: 1, a: [true, null, 'x'], c: { z: 0, y: -0 } })).toBe(
      '{"a":[true,null,"x"],"b":1,"c":{"y":0,"z":0}}',
    );
    // "é" (U+00E9) sorts after "z"; a surrogate pair sorts by its code units.
    expect(canonicalJson({ é: 1, z: 2, '\u{1F600}': 3, '￿': 4 })).toBe(
      '{"z":2,"é":1,"\u{1F600}":3,"￿":4}',
    );
  });

  it('escapes strings as JSON.stringify does', () => {
    expect(canonicalJson('a"b\\c\n\u0001')).toBe('"a\\"b\\\\c\\n\\u0001"');
  });

  it('refuses floats and integers outside ±(2^53 − 1)', () => {
    expect(() => canonicalJson(1.5)).toThrow();
    expect(() => canonicalJson(2 ** 53)).toThrow();
    expect(canonicalJson(2 ** 53 - 1)).toBe('9007199254740991');
  });

  it('builds the domain vector of ad4m-identity-core byte for byte and verifies its signature', async () => {
    const bytes = signingBytes(DOMAIN_VECTOR.domain, DOMAIN_VECTOR.value);
    expect(decoder.decode(bytes)).toBe(DOMAIN_VECTOR.signingBytes);
    const sig = hexToBytes(DOMAIN_VECTOR.signatureHex)!;
    expect(await verifyBytes(bytes, DOMAIN_VECTOR.key, sig)).toBe(true);
    // The same value under another domain does not verify.
    expect(await verifyBytes(signingBytes('coasys:head', DOMAIN_VECTOR.value), DOMAIN_VECTOR.key, sig)).toBe(false);
  });

  it('refuses a value that already carries a domain', () => {
    expect(() => signingBytes(VOUCH_DOMAIN, { domain: 'x' })).toThrow();
  });
});

describe('base58btc and multikeys', () => {
  it('round-trips bytes with leading zeros', () => {
    const bytes = new Uint8Array([0, 0, 1, 2, 255, 0]);
    const text = base58Encode(bytes);
    expect(text.startsWith('11')).toBe(true);
    expect(Array.from(base58Decode(text)!)).toEqual(Array.from(bytes));
    expect(base58Decode('0OIl')).toBeNull();
  });

  it('encodes Ed25519 multikeys as z6Mk… and refuses other keys', () => {
    const key = new Uint8Array(32).fill(7);
    const multikey = encodeEd25519Multikey(key);
    expect(multikey.startsWith('z6Mk')).toBe(true);
    expect(Array.from(decodeEd25519Multikey(multikey)!)).toEqual(Array.from(key));
    expect(decodeEd25519Multikey('z' + base58Encode(new Uint8Array(34)))).toBeNull();
    expect(decodeEd25519Multikey('m' + multikey.slice(1))).toBeNull();
    expect(decodeProofValue('znot-a-signature')).toBeNull();
  });
});

describe('vouching notes, interop with ad4m-identity-core', () => {
  it('derives the same multikey from a seed as ed25519_dalek', async () => {
    for (const vector of RUST_NOTES) {
      const key = await vouchingKeyFromSeed(vector.seedHex);
      expect(key.multikey).toBe(vector.multikey);
      expect(key.did).toBe(`did:key:${vector.multikey}`);
    }
  });

  it('signs notes identical to the Rust sign_note (so verify_note accepts them)', async () => {
    for (const vector of RUST_NOTES) {
      const key = await vouchingKeyFromSeed(vector.seedHex);
      const note = await signNote(vector.note.did, 'email', vector.note.time, key);
      expect(decoder.decode(noteSigningBytes(note))).toBe(vector.signingBytes);
      expect(note).toEqual(vector.note);
      expect(await verifyNote(vector.note, [vector.multikey])).toBe(true);
    }
  });

  it('verifies a note only under its trusted voucher and with every member covered', async () => {
    const [vector, other] = [RUST_NOTES[0]!, RUST_NOTES[2]!];
    const note = vector.note;
    expect(await verifyNote(note, [other.multikey, vector.multikey])).toBe(true);
    expect(await verifyNote(note, [other.multikey])).toBe(false);
    expect(await verifyNote(note, [])).toBe(false);
    expect(await verifyNote({ ...note, did: note.did + 'x' }, [vector.multikey])).toBe(false);
    expect(await verifyNote({ ...note, method: 'phone' }, [vector.multikey])).toBe(false);
    expect(await verifyNote({ ...note, time: note.time + 1 }, [vector.multikey])).toBe(false);
    expect(
      await verifyNote({ ...note, voucher: `did:key:${other.multikey}` }, [vector.multikey, other.multikey]),
    ).toBe(false);
    expect(await verifyNote({ ...note, voucher: vector.multikey }, [vector.multikey])).toBe(false);
    expect(await verifyNote({ ...note, sig: 'znot-a-signature' }, [vector.multikey])).toBe(false);
  });

  it('refuses a seed that is not 32 bytes of hex', async () => {
    await expect(vouchingKeyFromSeed('abcd')).rejects.toThrow(/64 hex/);
    await expect(vouchingKeyFromSeed('zz'.repeat(32))).rejects.toThrow(/64 hex/);
  });
});
