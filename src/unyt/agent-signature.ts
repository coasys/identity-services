/**
 * The agent signature of a join request: the executor signs the exact body bytes with the private
 * key of the agent key it asks to join, in the header `X-Unyt-Agent-Signature`. The membrane proves
 * only the identity (and the executor adds it to every language's writes); this proves the caller
 * holds the agent key, and the body binds it to the identity (`did`), to this service (`audience`)
 * and to a time (`issuedAt`). A contract with the ad4m executor.
 */
import { verifyEd25519, type Bytes } from '../vouch/note';
import { UnytJoinError } from './joining';

export const AGENT_SIGNATURE_HEADER = 'X-Unyt-Agent-Signature';
/** How far `issuedAt` may lie from the route's clock, either way, in seconds. */
export const AGENT_SIGNATURE_WINDOW_SECONDS = 300;
/** The prefix of a Holochain AgentPubKey: the type `0x84 0x20` and `0x24` (the hash length, 36). */
const AGENT_KEY_PREFIX = [0x84, 0x20, 0x24];

/** `403 agent-signature-invalid`; the message names the failed check. */
export class AgentSignatureError extends UnytJoinError {
  constructor(check: string, detail: string) {
    super(403, 'agent-signature-invalid', `${check}: ${detail}`);
    this.name = 'AgentSignatureError';
  }
}

/** Strict base64url without padding; null for anything else (padding, other characters, stray bits). */
export function decodeBase64Url(text: string): Bytes | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  // Only the canonical text of the bytes: no unused bits set in the last character.
  return encodeBase64Url(out) === text ? out : null;
}

export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The 32-byte Ed25519 public key of an AgentPubKey `uhCAk…` (39 bytes: prefix, key, location); null for anything else. */
export function agentPublicKey(agentKey: string): Bytes | null {
  if (!agentKey.startsWith('u')) return null;
  const bytes = decodeBase64Url(agentKey.slice(1));
  if (!bytes || bytes.length !== 39) return null;
  if (AGENT_KEY_PREFIX.some((byte, i) => bytes[i] !== byte)) return null;
  return bytes.slice(3, 35);
}

export interface SignedJoin {
  /** The header's value, if any. */
  header: string | undefined;
  /** The raw request body: what the agent key signed. */
  raw: Bytes;
  /** The body as parsed from `raw`. */
  body: { agentKey: string; did: string; audience: string; issuedAt: number };
  /** The DID of the membrane pass. */
  passDid: string;
  /** The origin of the request URL. */
  origin: string;
  /** The route's clock, unix seconds. */
  now: number;
}

/** Throws `403 agent-signature-invalid` unless the request passes the six checks, in order. */
export async function checkAgentSignature(join: SignedJoin): Promise<void> {
  if (!join.header) throw new AgentSignatureError('signature-header', `the ${AGENT_SIGNATURE_HEADER} header is missing`);
  const signature = decodeBase64Url(join.header);
  if (!signature || signature.length !== 64) {
    throw new AgentSignatureError('signature-header', 'not the base64url of a 64-byte Ed25519 signature');
  }
  const publicKey = agentPublicKey(join.body.agentKey);
  if (!publicKey) throw new AgentSignatureError('agent-key', 'not a Holochain agent key (39 bytes, uhCAk…)');
  let valid = false;
  try {
    valid = await verifyEd25519(join.raw, publicKey, signature);
  } catch {
    // A key WebCrypto refuses to import verifies nothing.
  }
  if (!valid) throw new AgentSignatureError('signature', 'the agent key did not sign this body');
  if (join.body.did !== join.passDid) throw new AgentSignatureError('did', 'the body names another identity than the membrane pass');
  if (join.body.audience !== join.origin) throw new AgentSignatureError('audience', `the body is not for ${join.origin}`);
  if (Math.abs(join.now - join.body.issuedAt) > AGENT_SIGNATURE_WINDOW_SECONDS) {
    throw new AgentSignatureError('issued-at', `issuedAt is more than ${AGENT_SIGNATURE_WINDOW_SECONDS} s from now`);
  }
}
