/**
 * A universe's own joining signer (`JOINING_MODE=self`: dev, and staging once it has one).
 *
 * The ad4m development seed trusts one joining signer (`unytTrustedSigners`), the key of the private
 * dev network, not Unyt's. This issues the proof that signer would: the membrane proof of
 * `rust-executor/src/unyt_join.rs` `make_proof`, `testnet_provision` (the Rust CLI
 * `ad4m unyt testnet-provision` and the hosting index's test-signer mode ran it before). The proof is the base64 of the
 * msgpack envelope `{signature, data: {for_agent, dna_hash, timestamp, nonce}, signer}`; the signature
 * is Ed25519 over the msgpack bytes of `data`. The executor checks the signer, the signature, the agent
 * key and the DNA hash (`verify_proof`); `self.test.ts` holds a proof of the Rust signer that this must
 * reproduce byte for byte.
 *
 * The DNA hash is a setting, not computed here: it is the hash of the alliance DNA with the modifiers
 * (network seed, progenitor, signer), and only the Rust build can compute it (`ad4m unyt
 * testnet-provision` prints it as `dnaHash`). Take it again when the bundled DNA changes.
 *
 * The signer key is a secret (dev: a line of `dev.vars` on the dev host; a Worker on Cloudflare:
 * `wrangler secret put UNYT_SIGNER_KEY --env <env>`; the dev one is a dev secret, a staging one is made and set
 * by a person). Production refuses the mode, and nothing here puts the key in a
 * log, an answer or an error.
 */
import type { Env } from '../env';
import { base64UrlDecode, decodeEd25519Multikey, hexToBytes, vouchingKeyFromSeed, type Bytes } from '../vouch/note';
import { parseProvision, UnytJoinError, type JoiningProof } from './joining';

/**
 * The `ENVIRONMENT` values that may sign: the deployed dev Worker, a local `wrangler dev`, and staging
 * (a network of our own, once a person has made its signer; `wrangler.toml` sets nothing for staging yet).
 * Production joins through Unyt's MainNet joining service and never signs.
 */
const SELF_ENVIRONMENTS = ['dev', 'development', 'staging'];

/** The role of the alliance DNA in a provision (the executor reads `roles.alliance`). */
const ROLE = 'alliance';

/** The joining service (default), or this Worker's own signer; the latter in dev and staging, never in production. */
export function joiningMode(env: Env): 'service' | 'self' {
  const mode = env.JOINING_MODE?.trim() ?? '';
  if (mode === '' || mode === 'service') return 'service';
  if (mode !== 'self') throw new UnytJoinError(503, 'joining-unconfigured', 'JOINING_MODE must be "service" or "self"');
  if (!SELF_ENVIRONMENTS.includes(env.ENVIRONMENT)) {
    throw new UnytJoinError(503, 'joining-mode-refused', 'JOINING_MODE=self is for the dev and staging environments only');
  }
  return 'self';
}

export interface SelfConfig {
  sign(bytes: Bytes): Promise<Bytes>;
  /** The signer's 39 raw bytes (the part of an agent key after `u`, base64url). */
  signer: Bytes;
  signerKey: string;
  dnaHash: Bytes;
  networkSeed: string;
  progenitor: string;
}

/** The 39 raw bytes of a Holochain key string (`u` + base64url) with the 3-byte `prefix`, or null. */
function holoBytes(text: string, prefix: readonly number[]): Bytes | null {
  if (!/^u[A-Za-z0-9_-]{52}$/.test(text)) return null;
  const bytes = base64UrlDecode(text.slice(1));
  return bytes.length === 39 && prefix.every((b, i) => bytes[i] === b) ? bytes : null;
}
const AGENT_PREFIX = [0x84, 0x20, 0x24]; // `uhCAk…`
const DNA_PREFIX = [0x84, 0x2d, 0x24]; // `uhC0k…`
const agentBytes = (text: string) => holoBytes(text, AGENT_PREFIX);

const bad = (message: string) => new UnytJoinError(503, 'joining-unconfigured', message);

/** The signer's settings, or `503 joining-unconfigured` naming what is missing or wrong (never a value). */
export async function selfConfig(env: Env): Promise<SelfConfig> {
  const values = {
    UNYT_SIGNER_KEY: env.UNYT_SIGNER_KEY?.trim() ?? '',
    UNYT_SIGNER: env.UNYT_SIGNER?.trim() ?? '',
    UNYT_DNA_HASH: env.UNYT_DNA_HASH?.trim() ?? '',
    UNYT_NETWORK_SEED: env.UNYT_NETWORK_SEED?.trim() ?? '',
    UNYT_PROGENITOR: env.UNYT_PROGENITOR?.trim() ?? '',
  };
  const missing = Object.entries(values)
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length) throw bad(`not configured: ${missing.join(', ')}`);

  const signer = agentBytes(values.UNYT_SIGNER);
  if (!signer) throw bad('UNYT_SIGNER must be an agent key (uhCAk…)');
  if (!agentBytes(values.UNYT_PROGENITOR)) throw bad('UNYT_PROGENITOR must be an agent key (uhCAk…)');
  const dnaHash = holoBytes(values.UNYT_DNA_HASH, DNA_PREFIX);
  if (!dnaHash) throw bad('UNYT_DNA_HASH must be a DNA hash (uhC0k…)');
  const seed = hexToBytes(values.UNYT_SIGNER_KEY);
  if (!seed || seed.length !== 32) throw bad('UNYT_SIGNER_KEY must be 64 hex characters');

  const key = await vouchingKeyFromSeed(values.UNYT_SIGNER_KEY);
  const publicKey = decodeEd25519Multikey(key.multikey);
  // An agent key is 3 prefix bytes, the 32-byte public key, and 4 location bytes.
  if (!publicKey || !publicKey.every((b, i) => signer[3 + i] === b)) {
    throw bad('UNYT_SIGNER_KEY is not the key of UNYT_SIGNER');
  }
  return {
    sign: key.sign,
    signer,
    signerKey: values.UNYT_SIGNER,
    dnaHash,
    networkSeed: values.UNYT_NETWORK_SEED,
    progenitor: values.UNYT_PROGENITOR,
  };
}

// ── msgpack, the few forms the proof uses (the shortest ones, as rmpv writes them) ──

const text = new TextEncoder();
const join = (parts: Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
/** A string of at most 255 ASCII bytes: fixstr below 32, else str8. */
const str = (value: string): Bytes => {
  const bytes = text.encode(value);
  return join([new Uint8Array(bytes.length < 32 ? [0xa0 | bytes.length] : [0xd9, bytes.length]), bytes]);
};
/** Binary of at most 255 bytes: bin8. */
const bin = (bytes: Uint8Array): Bytes => join([new Uint8Array([0xc4, bytes.length]), bytes]);
/** A map of fewer than 16 entries (fixmap). */
const map = (entries: [string, Bytes][]): Bytes =>
  join([new Uint8Array([0x80 | entries.length]), ...entries.flatMap(([key, value]) => [str(key), value])]);

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

/**
 * The provision of the dev network for the executor with `agentKey`, in the shape `parseProvision`
 * reads. It names no network (`network_config`): the dev seed carries the bootstrap and relay URLs.
 * `now` and `nonce` are for tests.
 */
export async function provisionSelf(
  config: SelfConfig,
  agentKey: string,
  options: { now?: Date; nonce?: Uint8Array } = {},
): Promise<JoiningProof> {
  const forAgent = agentBytes(agentKey);
  if (!forAgent) throw new Error('agent key must be a Holochain agent key (uhCAk…)');
  const nonce = options.nonce ?? crypto.getRandomValues(new Uint8Array(16));
  const data = map([
    ['for_agent', bin(forAgent)],
    ['dna_hash', bin(config.dnaHash)],
    ['timestamp', str((options.now ?? new Date()).toISOString())],
    ['nonce', str(hex(nonce))],
  ]);
  const signature = await config.sign(data);
  const proof = base64(map([['signature', bin(signature)], ['data', data], ['signer', bin(config.signer)]]));
  return parseProvision({
    roles: {
      [ROLE]: {
        membrane_proof: proof,
        dna_modifiers: {
          network_seed: config.networkSeed,
          properties: { progenitor_pubkey: config.progenitor, joining_server_signer: config.signerKey },
        },
      },
    },
  });
}
