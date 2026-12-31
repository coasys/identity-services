/**
 * Vouching notes: the platform's signed statement that it checked one email
 * address for an identity (decisions 23.1 and 23.2 of the identity architecture).
 *
 * The wire shape and the signature scheme match `ad4m-identity-core::vouch`
 * byte for byte, so the identity store's `verify_note` accepts what we sign:
 *
 * - The note is `{did, method, time, voucher, sig}`; `voucher` is the
 *   `did:key:` of the vouching key, `sig` its proof value
 *   (`z` + base58btc of the 64-byte Ed25519 signature).
 * - The signed bytes are `JCS({did, method, time, voucher} + {"domain": "coasys:vouch"})`
 *   (RFC 8785 restricted to strings, safe integers, arrays and objects —
 *   `ad4m-hash-chain::canonical_json`).
 * - Keys are multikeys: `z` + base58btc(0xed 0x01 ‖ 32-byte public key), `z6Mk…`.
 */

/** Bytes backed by a plain ArrayBuffer (what WebCrypto takes). */
export type Bytes = Uint8Array<ArrayBuffer>;

/** The signing domain of vouching notes. */
export const VOUCH_DOMAIN = 'coasys:vouch';
/** The method of an email check. */
export const METHOD_EMAIL = 'email';

export interface VouchNote {
  did: string;
  method: string;
  time: number;
  voucher: string;
  sig: string;
}

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

// ── JCS (RFC 8785, no floats) ───────────────────────────────────────

/**
 * The canonical JSON text of `value`: no whitespace, members sorted by the
 * UTF-16 code units of their names, strings escaped as `JSON.stringify`
 * escapes them, integers in plain decimal. Floats and integers outside
 * ±(2^53 − 1) have no canonical form here, as in the Rust core.
 */
export function canonicalJson(value: JsonValue): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new Error(`no canonical form for the number ${value}`);
    }
    // -0 is an integer that JSON writes as 0.
    return Object.is(value, -0) ? '0' : String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  // Default sort compares UTF-16 code units, which is what JCS asks for.
  const names = Object.keys(value).sort();
  return `{${names
    .map((name) => `${JSON.stringify(name)}:${canonicalJson(value[name] as JsonValue)}`)
    .join(',')}}`;
}

/**
 * The bytes a key signs under a domain-field scheme domain:
 * `JCS(value + {"domain": domain})`. A value that already has a `domain`
 * member is refused, as in the Rust core.
 */
export function signingBytes(domain: string, value: { [key: string]: JsonValue }): Bytes {
  if (Object.prototype.hasOwnProperty.call(value, 'domain')) {
    throw new Error('the signed value already has a domain member');
  }
  return new TextEncoder().encode(canonicalJson({ ...value, domain }));
}

/** The bytes the vouching key signs for `note` (its `sig` is not signed). */
export function noteSigningBytes(note: Omit<VouchNote, 'sig'>): Bytes {
  return signingBytes(VOUCH_DOMAIN, {
    did: note.did,
    method: note.method,
    time: note.time,
    voucher: note.voucher,
  });
}

// ── base58btc, multikeys, proof values ─────────────────────────────

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const ED25519_PUB_PREFIX = [0xed, 0x01];

export function base58Encode(bytes: Bytes): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  // Base-58 digits, least significant first.
  const digits: number[] = [];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i] as number;
    for (let j = 0; j < digits.length; j++) {
      carry += (digits[j] as number) << 8;
      digits[j] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let out = '1'.repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) out += BASE58_ALPHABET[digits[i] as number];
  return out;
}

export function base58Decode(text: string): Bytes | null {
  let zeros = 0;
  while (zeros < text.length && text[zeros] === '1') zeros++;
  // Bytes, least significant first.
  const bytes: number[] = [];
  for (let i = zeros; i < text.length; i++) {
    const value = BASE58_ALPHABET.indexOf(text[i] as string);
    if (value < 0) return null;
    let carry = value;
    for (let j = 0; j < bytes.length; j++) {
      carry += (bytes[j] as number) * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  const out = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[out.length - 1 - i] = bytes[i] as number;
  return out;
}

/** The multikey of an Ed25519 public key: `z6Mk…`. */
export function encodeEd25519Multikey(publicKey: Bytes): string {
  if (publicKey.length !== 32) throw new Error('an Ed25519 public key has 32 bytes');
  const bytes = new Uint8Array(34);
  bytes.set(ED25519_PUB_PREFIX, 0);
  bytes.set(publicKey, 2);
  return `z${base58Encode(bytes)}`;
}

/** The Ed25519 public key inside a multikey; null for anything else. */
export function decodeEd25519Multikey(multikey: string): Bytes | null {
  if (!multikey.startsWith('z')) return null;
  const bytes = base58Decode(multikey.slice(1));
  if (!bytes || bytes.length !== 34 || bytes[0] !== 0xed || bytes[1] !== 0x01) return null;
  return bytes.slice(2);
}

/** A proof value: `z` + base58btc(64-byte signature). */
export function encodeProofValue(signature: Bytes): string {
  if (signature.length !== 64) throw new Error('an Ed25519 signature has 64 bytes');
  return `z${base58Encode(signature)}`;
}

export function decodeProofValue(value: string): Bytes | null {
  if (!value.startsWith('z')) return null;
  const bytes = base58Decode(value.slice(1));
  return bytes && bytes.length === 64 ? bytes : null;
}

// ── The vouching key ────────────────────────────────────────────────

/** PKCS#8 header of an Ed25519 private key; the 32-byte seed follows it. */
const PKCS8_ED25519_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

export function hexToBytes(hex: string): Bytes | null {
  const clean = hex.trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function base64UrlDecode(text: string): Bytes {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** The vouching key: signs notes; its multikey is published at `GET /api/vouch/key`. */
export interface VouchingKey {
  /** `z6Mk…` */
  multikey: string;
  /** `did:key:z6Mk…` */
  did: string;
  sign(bytes: Bytes): Promise<Bytes>;
}

/**
 * The vouching key from its 32-byte Ed25519 seed (64 hex characters, the
 * `VOUCH_SIGNING_KEY` secret). The same seed gives the same key as
 * `ed25519_dalek::SigningKey::from_bytes` in the Rust core.
 */
export async function vouchingKeyFromSeed(seedHex: string): Promise<VouchingKey> {
  const seed = hexToBytes(seedHex);
  if (!seed || seed.length !== 32) {
    throw new Error('VOUCH_SIGNING_KEY must be 64 hex characters (a 32-byte Ed25519 seed)');
  }
  const pkcs8 = new Uint8Array(PKCS8_ED25519_PREFIX.length + 32);
  pkcs8.set(PKCS8_ED25519_PREFIX, 0);
  pkcs8.set(seed, PKCS8_ED25519_PREFIX.length);
  const privateKey = (await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, true, [
    'sign',
  ])) as CryptoKey;
  const jwk = (await crypto.subtle.exportKey('jwk', privateKey)) as JsonWebKey;
  if (!jwk.x) throw new Error('the Ed25519 key has no public part');
  const multikey = encodeEd25519Multikey(base64UrlDecode(jwk.x));
  return {
    multikey,
    did: `did:key:${multikey}`,
    async sign(bytes: Bytes): Promise<Bytes> {
      const sig = await crypto.subtle.sign({ name: 'Ed25519' }, privateKey, bytes);
      return new Uint8Array(sig);
    },
  };
}

/** A note for `did` checked by `method` at `time` (unix seconds), signed by `key`. */
export async function signNote(
  did: string,
  method: string,
  time: number,
  key: VouchingKey,
): Promise<VouchNote> {
  const unsigned = { did, method, time, voucher: key.did };
  const sig = await key.sign(noteSigningBytes(unsigned));
  return { ...unsigned, sig: encodeProofValue(sig) };
}

/** Ed25519 verification of `signature` over `bytes` by the multikey `key`. */
export async function verifyBytes(
  bytes: Bytes,
  key: string,
  signature: Bytes,
): Promise<boolean> {
  const publicKey = decodeEd25519Multikey(key);
  if (!publicKey) return false;
  return verifyEd25519(bytes, publicKey, signature);
}

/** Ed25519 verification of `signature` over `bytes` by the 32-byte public key `publicKey`. */
export async function verifyEd25519(
  bytes: Bytes,
  publicKey: Bytes,
  signature: Bytes,
): Promise<boolean> {
  if (publicKey.length !== 32 || signature.length !== 64) return false;
  const imported = (await crypto.subtle.importKey('raw', publicKey, { name: 'Ed25519' }, false, [
    'verify',
  ])) as CryptoKey;
  return crypto.subtle.verify({ name: 'Ed25519' }, imported, signature, bytes);
}

/**
 * The TypeScript twin of `ad4m_identity_core::verify_note`: true when
 * `note.sig` is the signature of the key `note.voucher` names over the note,
 * and that key is one of `trusted` (multikeys).
 */
export async function verifyNote(note: VouchNote, trusted: string[]): Promise<boolean> {
  if (!note.voucher.startsWith('did:key:')) return false;
  const key = note.voucher.slice('did:key:'.length);
  if (!trusted.includes(key)) return false;
  const sig = decodeProofValue(note.sig);
  if (!sig) return false;
  let bytes: Bytes;
  try {
    bytes = noteSigningBytes(note);
  } catch {
    return false;
  }
  return verifyBytes(bytes, key, sig);
}
