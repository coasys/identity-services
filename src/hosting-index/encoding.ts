/**
 * What the hosting index needs on top of the shared identity encoding in
 * `vouch/note.ts` (base58btc, multikeys, JCS, signing bytes, Ed25519
 * verification, seed-derived keys): base64url, hex, hashing, and the
 * `did:key` <-> multikey step (AR-01 4.1, 4.2).
 */

import {
  base64UrlDecode,
  decodeEd25519Multikey,
  decodeProofValue,
  ed25519KeyFromSeed,
  verifyBytes,
} from '../vouch/note';
import type { Bytes } from '../vouch/note';

/** The identity of a bare SCID: `did:scid:coasys:1:<scid>` (ad4m_identity_core::did_of). */
export const DID_PREFIX = 'did:scid:coasys:1:';
export function didOf(scid: string): string {
  return `${DID_PREFIX}${scid}`;
}

export function b64urlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Decode base64url; null for a character outside the alphabet or bad padding. */
export function b64urlDecode(text: string): Bytes | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    return base64UrlDecode(text);
  } catch {
    return null;
  }
}

export function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomBytes(n: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(n));
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))));
}

export function multikeyToDidKey(multikey: string): string {
  return `did:key:${multikey}`;
}

/** The signing multikey inside a did:key, or null. */
export function didKeyToMultikey(did: string): string | null {
  if (!did.startsWith('did:key:')) return null;
  const multikey = did.slice('did:key:'.length);
  return decodeEd25519Multikey(multikey) ? multikey : null;
}

/** Verify a multibase-base58btc Ed25519 signature `sig` made by `multikey`. */
export async function verifyEd25519(multikey: string, sig: string, message: Bytes): Promise<boolean> {
  const signature = decodeProofValue(sig);
  if (!signature) return false;
  try {
    return await verifyBytes(message, multikey, signature);
  } catch {
    return false;
  }
}

/** The index's own did:key, derived from the base64url 32-byte seed `INDEX_SIGNING_KEY`. */
export async function didKeyFromSeed(seedB64url: string): Promise<string | null> {
  const seed = b64urlDecode(seedB64url);
  if (!seed || seed.length !== 32) return null;
  return (await ed25519KeyFromSeed(seed)).did;
}
