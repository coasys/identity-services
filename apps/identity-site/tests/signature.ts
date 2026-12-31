const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** The bytes of a `z` (base58btc) multibase text: a multikey or a proof value. */
export function multibase(text: string): Uint8Array {
  if (!text.startsWith('z')) throw new Error(`not base58btc: ${text}`);
  const digits = text.slice(1);
  let number = 0n;
  for (const char of digits) {
    const digit = BASE58.indexOf(char);
    if (digit < 0) throw new Error(`not base58: ${char}`);
    number = number * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  for (; number > 0n; number >>= 8n) bytes.unshift(Number(number & 0xffn));
  const zeros = digits.length - digits.replace(/^1+/, '').length;
  return Uint8Array.from([...Array<number>(zeros).fill(0), ...bytes]);
}

/** Whether `proof` is an Ed25519 signature of `bytes` by the `z6Mk…` multikey `key`. */
export async function verifies(key: string, proof: string, bytes: Uint8Array): Promise<boolean> {
  const raw = multibase(key);
  if (raw.length !== 34 || raw[0] !== 0xed || raw[1] !== 0x01) throw new Error(`not an Ed25519 multikey: ${key}`);
  const publicKey = await crypto.subtle.importKey('raw', raw.slice(2), { name: 'Ed25519' }, false, ['verify']);
  return crypto.subtle.verify({ name: 'Ed25519' }, publicKey, multibase(proof) as BufferSource, bytes as BufferSource);
}
