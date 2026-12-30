import { createHash } from 'node:crypto';

import type { Pow, RangeSolver } from '../src/pow.ts';

/**
 * A reference for the store's proof of work, in plain TypeScript: the same rule as the store's, so that the
 * tests can solve and check at a low `bits` without the wasm export. The proof is a 16-byte nonce, base58btc
 * without a prefix, with `sha256("coasys:pow" ‖ scid ‖ nonce)` having `bits` leading zero bits. The nonce of
 * counter n is its 16 big-endian bytes.
 */
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function base58(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  let out = '';
  while (value > 0n) {
    out = ALPHABET[Number(value % 58n)] + out;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    out = `1${out}`;
  }
  return out;
}

export function unBase58(text: string): Uint8Array | undefined {
  let value = 0n;
  for (const char of text) {
    const digit = ALPHABET.indexOf(char);
    if (digit < 0) return undefined;
    value = value * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  for (; value > 0n; value >>= 8n) bytes.unshift(Number(value & 0xffn));
  const zeros = text.length - text.replace(/^1+/, '').length;
  return Uint8Array.from([...Array.from({ length: zeros }, () => 0), ...bytes]);
}

const leadingZeroBits = (hash: Uint8Array): number => {
  let bits = 0;
  for (const byte of hash) {
    if (byte === 0) {
      bits += 8;
      continue;
    }
    return bits + Math.clz32(byte) - 24;
  }
  return bits;
};

const digest = (scid: string, nonce: Uint8Array): Uint8Array =>
  createHash('sha256').update('coasys:pow').update(scid).update(nonce).digest();

const nonceOf = (counter: number): Uint8Array => {
  const bytes = new Uint8Array(16);
  new DataView(bytes.buffer).setBigUint64(8, BigInt(counter));
  return bytes;
};

/** The first nonce of counters `start` to `start + tries - 1` with `bits` zero bits, base58; or `undefined`. */
export const referenceSolver: RangeSolver = (scid, bits, start, tries) => {
  for (let n = start; n < start + tries; n++) {
    const nonce = nonceOf(n);
    if (leadingZeroBits(digest(scid, nonce)) >= bits) return base58(nonce);
  }
  return undefined;
};

/** Does `pow` hold for `scid`, with at least `bits` zero bits? What the real store answers `pow` for, when not. */
export function powHolds(scid: string, pow: Pow | undefined, bits: number): boolean {
  if (!pow || typeof pow.nonce !== 'string' || typeof pow.bits !== 'number' || pow.bits < bits) return false;
  const nonce = unBase58(pow.nonce);
  return nonce?.length === 16 && leadingZeroBits(digest(scid, nonce)) >= bits;
}
