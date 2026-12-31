import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bodyHash, initSync } from '@coasys/identity-wasm';
import wasm from '@coasys/identity-wasm/identity_bg.wasm';
import worker from '../index';
import wrangler from '../../wrangler.toml?raw';
import type { Env } from '../env';
import { errorHandler } from '../middleware/error-handler';
import { resetRateLimitCounters } from '../middleware/rate-limit';
import { createOpenAPIApp } from '../openapi';
import {
  canonicalJson,
  decodeEd25519Multikey,
  encodeProofValue,
  signingBytes,
  vouchingKeyFromSeed,
  type VouchingKey,
} from '../vouch/note';
import { emailHmac } from '../vouch/service';
import { agentPublicKey, decodeBase64Url, encodeBase64Url } from './agent-signature';
import { parseProvision, VERIFICATION_METHOD } from './joining';
import { createUnytRoutes, MAX_JOIN_BODY_BYTES } from './routes';

// ── Fixtures ───────────────────────────────────────────────────────

const testEnv = env as unknown as Env;
const NOW = 1_800_000_000; // unix seconds, the membrane's clock
const AUD = 'coasys.id';
const URL_JOIN = `https://${AUD}/api/unyt/join`;
const EMAIL = 'Person@Example.org';
const API_KEY = 'test-partner-api-key';
const ORIGIN = `https://${AUD}`;

/** An AgentPubKey `uhCAk…`: prefix, the 32-byte Ed25519 key, 4 location bytes. */
function agentKeyOf(publicKey: Uint8Array, prefix = [0x84, 0x20, 0x24]): string {
  return `u${encodeBase64Url(new Uint8Array([...prefix, ...publicKey, 1, 2, 3, 4]))}`;
}

/** Agent keys 1 to 9, each with the key pair that signs for it. */
let agents: Array<{ key: string; signer: VouchingKey }>;
const AGENT = (n: number) => agents[n]!.key;
const signerOf = (agentKey: string) => agents.find((agent) => agent?.key === agentKey)?.signer;

const encoder = new TextEncoder();
let store: VouchingKey;
let otherStore: VouchingKey;
let device: VouchingKey;
let DID_A: string;
let DID_B: string;

/** The settings of a configured Worker; a test overrides what it needs. */
let configured: Env;

beforeAll(async () => {
  initSync({ module: wasm });
  store = await vouchingKeyFromSeed('11'.repeat(32));
  otherStore = await vouchingKeyFromSeed('22'.repeat(32));
  device = await vouchingKeyFromSeed('33'.repeat(32));
  DID_A = `did:scid:coasys:1:${bodyHash(encoder.encode('alice'))}`;
  DID_B = `did:scid:coasys:1:${bodyHash(encoder.encode('bob'))}`;
  agents = [];
  for (let n = 1; n <= 9; n++) {
    const signer = await vouchingKeyFromSeed(`a${n}`.repeat(32));
    agents[n] = { key: agentKeyOf(decodeEd25519Multikey(signer.multikey)!), signer };
  }
  configured = {
    ...testEnv,
    STORE_KEYS: ` ${store.multikey} `,
    JOINING_SERVICE_URL: 'https://joining.example/',
    JOINING_SERVICE_PARTNER_ID: 'coasys',
    JOINING_SERVICE_API_KEY: API_KEY,
  };
});

const base64Url = (text: string) => encodeBase64Url(encoder.encode(text));

interface MembraneOptions {
  did?: string;
  aud?: string;
  path?: string;
  storeKey?: VouchingKey;
}

/** A membrane header as an executor makes it: a store-signed pass and the request signed by its device key. */
async function membrane(body: string, options: MembraneOptions = {}): Promise<string> {
  const pass = { did: options.did ?? DID_A, key: device.multikey, exp: NOW + 600 };
  const passSig = encodeProofValue(await (options.storeKey ?? store).sign(signingBytes('coasys:membrane-pass', pass)));
  const req = {
    aud: options.aud ?? AUD,
    method: 'POST',
    path: options.path ?? '/api/unyt/join',
    bodyHash: bodyHash(encoder.encode(body)),
    exp: NOW + 60,
  };
  const sig = encodeProofValue(await device.sign(signingBytes('coasys:membrane-request', req)));
  return base64Url(canonicalJson({ pass, passSig, req, sig }));
}

/** A fake joining service: records each call and answers from `answer`. */
interface Call {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}
let calls: Call[];
let answer: (call: Call) => Response;

const PROVISION = {
  roles: {
    unyt: { membrane_proof: 'proof-unyt', dna_modifiers: { network_seed: 'seed-1', properties: { a: 1 } } },
  },
  network_config: { bootstrap_url: 'https://bootstrap.example', relay_url: 'https://relay.example' },
  linker_urls: ['wss://linker.example'],
  happ_bundle_url: 'https://bundle.example/unyt.happ',
};
const PROOF = {
  membrane_proofs: { unyt: 'proof-unyt' },
  roles: PROVISION.roles,
  network_config: PROVISION.network_config,
  linker_urls: PROVISION.linker_urls,
};

const joiningService = (call: Call): Response => {
  if (call.method === 'POST' && call.url === 'https://joining.example/v1/join') {
    return Response.json({ status: 'ready', session: 'sess/1' });
  }
  if (call.method === 'GET' && call.url === 'https://joining.example/v1/join/sess%2F1/provision') {
    return Response.json(PROVISION);
  }
  return Response.json({ error: { code: 'not_found', message: 'no' } }, { status: 404 });
};

const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const call: Call = {
    url: String(input),
    method: init?.method ?? 'GET',
    headers: new Headers(init?.headers),
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  };
  calls.push(call);
  return answer(call);
}) as typeof fetch;

let app: ReturnType<typeof createOpenAPIApp>;

beforeEach(async () => {
  await testEnv.DB.batch(['unyt_agents', 'vouches'].map((t) => testEnv.DB.prepare(`DELETE FROM ${t}`)));
  resetRateLimitCounters();
  calls = [];
  answer = joiningService;
  app = createOpenAPIApp();
  app.onError(errorHandler);
  app.route('/api/unyt', createUnytRoutes(fetcher, () => NOW));
});

async function vouch(email: string, did: string) {
  await testEnv.DB.prepare('INSERT INTO vouches (email_hmac, did, note, created_at) VALUES (?, ?, ?, ?)')
    .bind(await emailHmac(testEnv.VOUCH_SECRET!, email), did, '{}', Date.now())
    .run();
}

async function provisioned(agentKey: string, did: string) {
  await testEnv.DB.prepare('INSERT INTO unyt_agents (agent_key, did, provision, created_at) VALUES (?, ?, ?, ?)')
    .bind(agentKey, did, JSON.stringify({ membrane_proofs: { unyt: `kept-${agentKey}` } }), Date.now())
    .run();
}

interface JoinInput {
  agentKey?: string;
  email?: string;
  /** The body's `did` (the membrane pass's DID unless given). */
  did?: string;
  /** The body's `audience` (the origin of the URL unless given). */
  audience?: string;
  issuedAt?: number;
}

interface JoinOptions extends MembraneOptions {
  header?: string | null;
  body?: string;
  useEnv?: Env;
  url?: string;
  /** The X-Unyt-Agent-Signature header: null leaves it out; by default `signer` signs the body. */
  signature?: string | null;
  /** The key that signs (the key pair of the body's agent key unless given). */
  signer?: VouchingKey;
  /** The body the agent key signs, when it is not the one sent. */
  signedBody?: string;
}

/** The JSON body of a join request as an executor makes it. */
function joinBody(input: JoinInput = {}, url = URL_JOIN, passDid = DID_A): string {
  return JSON.stringify({
    agentKey: input.agentKey ?? AGENT(1),
    email: input.email ?? EMAIL,
    did: input.did ?? passDid,
    audience: input.audience ?? new URL(url).origin,
    issuedAt: input.issuedAt ?? NOW,
  });
}

/**
 * POST /api/unyt/join with a membrane signed for exactly the body sent, and the body signed by the
 * key pair of its agent key (unless a test says otherwise).
 */
async function join(input: JoinInput = {}, options: JoinOptions = {}) {
  const url = options.url ?? URL_JOIN;
  const agentKey = input.agentKey ?? AGENT(1);
  const body = options.body ?? joinBody(input, url, options.did);
  const header = options.header === undefined ? await membrane(body, options) : options.header;
  const signer = options.signer ?? signerOf(agentKey) ?? agents[1]!.signer;
  const signature =
    options.signature === undefined
      ? encodeBase64Url(await signer.sign(encoder.encode(options.signedBody ?? body)))
      : options.signature;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (header !== null) headers['X-Coasys-Membrane'] = header;
  if (signature !== null) headers['X-Unyt-Agent-Signature'] = signature;
  const ctx = createExecutionContext();
  const res = await app.request(url, { method: 'POST', headers, body }, options.useEnv ?? configured, ctx);
  await waitOnExecutionContext(ctx);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, text };
}

const rows = async () => (await testEnv.DB.prepare('SELECT * FROM unyt_agents').all()).results;

// ── The membrane ───────────────────────────────────────────────────

describe('POST /api/unyt/join: the membrane', () => {
  beforeEach(() => vouch(EMAIL, DID_A));

  it('answers 401 membrane-required without the header, and with an empty one', async () => {
    for (const header of [null, '']) {
      const res = await join({}, { header });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('membrane-required');
      expect(res.body.correlationId).toBeDefined();
    }
    expect(calls).toHaveLength(0);
  });

  it('answers 401 membrane-invalid for a header that is not a membrane', async () => {
    const res = await join({}, { header: 'not-a-membrane' });
    expect(res.status).toBe(401);
    expect(res.body.error).toMatchObject({ code: 'membrane-invalid' });
    expect(res.body.error.message).toMatch(/^malformed: /);
  });

  it('refuses a request signed for another service (aud)', async () => {
    const res = await join({}, { aud: 'staging.coasys.id' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('membrane-invalid');
    expect(res.body.error.message).toMatch(/^audience: /);
  });

  it('takes the port into aud when the URL has one', async () => {
    expect((await join({}, { url: 'http://localhost:8787/api/unyt/join', aud: 'localhost' })).body.error.message).toMatch(
      /^audience: /,
    );
    expect((await join({}, { url: 'http://localhost:8787/api/unyt/join', aud: 'localhost:8787' })).status).toBe(200);
  });

  it('refuses a request signed for another path', async () => {
    const res = await join({}, { path: '/api/vouch/redeem' });
    expect(res.body.error.message).toMatch(/^path: /);
  });

  it('refuses a body other than the one signed', async () => {
    const signed = joinBody();
    const res = await join({}, { header: await membrane(signed), body: joinBody({ agentKey: AGENT(2) }) });
    expect(res.status).toBe(401);
    expect(res.body.error.message).toMatch(/^body: /);
    expect(calls).toHaveLength(0);
  });

  it('refuses a pass that no store key of this universe signed', async () => {
    const res = await join({}, { storeKey: otherStore });
    expect(res.status).toBe(401);
    expect(res.body.error.message).toMatch(/^pass-signature: /);
  });

  it('refuses every membrane when STORE_KEYS is empty or unset', async () => {
    for (const STORE_KEYS of ['', ' , ', undefined]) {
      const res = await join({}, { useEnv: { ...configured, STORE_KEYS } });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('membrane-invalid');
    }
    expect(calls).toHaveLength(0);
  });

  it('checks the membrane before the body: a bad body with no header is 401', async () => {
    const res = await join({}, { header: null, body: '{"agentKey": 1}' });
    expect(res.status).toBe(401);
  });

  it('answers 400 for a signed body that is not {agentKey, email, did, audience, issuedAt}', async () => {
    const res = await join({ agentKey: 'not-a-key' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    for (const body of [
      JSON.stringify({ agentKey: AGENT(1), email: EMAIL }),
      JSON.stringify({ agentKey: AGENT(1), email: EMAIL, did: DID_A, audience: ORIGIN, issuedAt: NOW + 0.5 }),
    ]) {
      expect((await join({}, { body })).body.error.code).toBe('VALIDATION');
    }
    expect(calls).toHaveLength(0);
  });
});

// ── The agent signature ────────────────────────────────────────────

describe('POST /api/unyt/join: the agent key signs the body', () => {
  beforeEach(() => vouch(EMAIL, DID_A));

  /** A refusal: 403 agent-signature-invalid naming `check`, and nothing kept or asked upstream. */
  async function refused(res: Awaited<ReturnType<typeof join>>, check: string) {
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('agent-signature-invalid');
    expect(res.body.error.message).toMatch(new RegExp(`^${check}: `));
    expect(res.body.correlationId).toBeDefined();
    expect(calls).toHaveLength(0);
    expect(await rows()).toHaveLength(0);
  }

  it('joins a body signed by its agent key, for this identity, this origin and now', async () => {
    const res = await join();
    expect(res.status).toBe(200);
    expect(res.body).toEqual(PROOF);
    expect(await rows()).toMatchObject([{ agent_key: AGENT(1), did: DID_A }]);
  });

  it('refuses a request without the header, or with an empty one', async () => {
    for (const signature of [null, '']) await refused(await join({}, { signature }), 'signature-header');
  });

  it('refuses a header that is not a 64-byte signature in base64url, and never echoes it', async () => {
    const good = encodeBase64Url(await agents[1]!.signer.sign(encoder.encode(joinBody())));
    const cases = [
      'not base64url!',
      `${good}==`, // padding
      good.slice(0, -2), // 63 bytes
      encodeBase64Url(new Uint8Array(65)),
    ];
    for (const signature of cases) {
      const res = await join({}, { signature });
      await refused(res, 'signature-header');
      expect(res.text).not.toContain(signature);
    }
  });

  it('refuses a signature by another key', async () => {
    await refused(await join({}, { signer: agents[2]!.signer }), 'signature');
  });

  it("refuses a language that joins an agent key of its own with the person's membrane", async () => {
    // The language signs with a key it holds, but asks for an agent key it does not hold.
    await refused(await join({ agentKey: AGENT(3) }, { signer: agents[4]!.signer }), 'signature');
  });

  it('refuses a body changed after signing', async () => {
    for (const signedBody of [joinBody({ email: 'other@example.org' }), joinBody({ issuedAt: NOW - 1 }), `${joinBody()} `]) {
      await refused(await join({}, { signedBody }), 'signature');
    }
  });

  it('verifies the raw bytes, not the parsed JSON: the same fields in another order and spacing join', async () => {
    const body = JSON.stringify({ issuedAt: NOW, audience: ORIGIN, did: DID_A, email: EMAIL, agentKey: AGENT(1) }, null, 2);
    expect((await join({}, { body })).status).toBe(200);
  });

  it('refuses a body that names another identity than the membrane pass', async () => {
    await vouch('bob@example.org', DID_B);
    await refused(await join({ did: DID_B }), 'did');
    // Another identity cannot reuse a body signed for the first either.
    await refused(await join({}, { did: DID_B, body: joinBody() }), 'did');
  });

  it('refuses a body for another audience', async () => {
    for (const audience of ['https://staging.coasys.id', `${ORIGIN}/`, `${ORIGIN}/api/unyt/join`, 'coasys.id', 'http://coasys.id']) {
      await refused(await join({ audience }), 'audience');
    }
  });

  it('takes the port into the audience when the URL has one', async () => {
    const url = 'http://localhost:8787/api/unyt/join';
    await refused(await join({ audience: 'http://localhost' }, { url, aud: 'localhost:8787' }), 'audience');
    expect((await join({}, { url, aud: 'localhost:8787' })).status).toBe(200);
  });

  it('refuses issuedAt more than 300 s in the past or the future, and takes the edges', async () => {
    await refused(await join({ issuedAt: NOW - 301 }), 'issued-at');
    await refused(await join({ issuedAt: NOW + 301 }), 'issued-at');
    expect((await join({ issuedAt: NOW - 300 })).status).toBe(200);
    expect((await join({ issuedAt: NOW + 300 })).status).toBe(200);
  });

  it('checks the signature before the vouch: an unvouched identity without one gets 403 agent-signature-invalid', async () => {
    await testEnv.DB.prepare('DELETE FROM vouches').run();
    await refused(await join({}, { signature: null }), 'signature-header');
  });

  it('a replay within the window by the same identity gets the kept answer', async () => {
    const body = joinBody();
    const signature = encodeBase64Url(await agents[1]!.signer.sign(encoder.encode(body)));
    const first = await join({}, { body, signature });
    expect(first.status).toBe(200);
    calls = [];
    const again = await join({}, { body, signature });
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    expect(calls).toHaveLength(0);
  });
});

describe('agent keys and base64url', () => {
  it('reads the Ed25519 key of an AgentPubKey, and refuses another prefix or length', () => {
    const key = new Uint8Array(32).fill(7);
    expect(Array.from(agentPublicKey(agentKeyOf(key))!)).toEqual(Array.from(key));
    expect(agentPublicKey(agentKeyOf(key, [0x84, 0x21, 0x24]))).toBeNull(); // a DNA hash
    expect(agentPublicKey(agentKeyOf(key, [0x84, 0x20]))).toBeNull();
    expect(agentPublicKey(agentKeyOf(key).slice(1))).toBeNull(); // no multibase u
    expect(agentPublicKey(`${agentKeyOf(key)}AAAA`)).toBeNull();
  });

  it('decodes only canonical base64url without padding', () => {
    expect(Array.from(decodeBase64Url('AQID')!)).toEqual([1, 2, 3]);
    expect(Array.from(decodeBase64Url('-_8')!)).toEqual([0xfb, 0xff]);
    for (const text of ['AQ==', 'A', 'AR', '+/8', 'AQ I']) expect(decodeBase64Url(text), text).toBeNull();
  });
});

// ── The address ────────────────────────────────────────────────────

describe('POST /api/unyt/join: the address must vouch the identity of the pass', () => {
  it('answers 403 email-not-vouched when the address vouches nothing', async () => {
    const res = await join();
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('email-not-vouched');
    expect(calls).toHaveLength(0);
  });

  it('answers 403 email-not-vouched when the address vouches another identity', async () => {
    await vouch(EMAIL, DID_B);
    const res = await join();
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('email-not-vouched');
    expect(calls).toHaveLength(0);
  });

  it('takes an alias of the vouched mailbox (the same key as vouching), and sends the address as given', async () => {
    await vouch('person@example.org', DID_A);
    const res = await join({ email: '  Person@Example.org ' });
    expect(res.status).toBe(200);
    expect((calls[0]!.body as { claims: { email: string } }).claims.email).toBe('Person@Example.org');
  });
});

// ── Joining, the cache and the cap ─────────────────────────────────

describe('POST /api/unyt/join: joining', () => {
  beforeEach(() => vouch(EMAIL, DID_A));

  it('joins through delegated verification and answers the provision', async () => {
    const before = Date.now();
    const res = await join();
    expect(res.status).toBe(200);
    expect(res.body).toEqual(PROOF);

    expect(calls).toHaveLength(2);
    const [joinCall, provisionCall] = calls as [Call, Call];
    expect(joinCall.url).toBe('https://joining.example/v1/join');
    expect(joinCall.headers.get('X-Partner-Api-Key')).toBe(API_KEY);
    expect(joinCall.headers.get('Content-Type')).toBe('application/json');
    const sent = joinCall.body as {
      agent_key: string;
      claims: { email: string };
      delegated_verification: Record<string, unknown>;
    };
    expect(sent).toEqual({
      agent_key: AGENT(1),
      claims: { email: EMAIL },
      delegated_verification: {
        partner_id: 'coasys',
        verified_at: expect.any(String),
        verification_method: VERIFICATION_METHOD,
        reference_id: DID_A,
        attested_claims: { email: EMAIL },
      },
    });
    expect(VERIFICATION_METHOD).toBe('coasys_id_vouch');
    const verifiedAt = Date.parse(sent.delegated_verification.verified_at as string);
    expect(verifiedAt).toBeGreaterThanOrEqual(before - 1000);
    expect(verifiedAt).toBeLessThanOrEqual(Date.now());
    expect(provisionCall.method).toBe('GET');
    expect(provisionCall.headers.get('X-Partner-Api-Key')).toBeNull();
  });

  it('keeps the provision by agent key, with no address', async () => {
    await join();
    const kept = await rows();
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ agent_key: AGENT(1), did: DID_A });
    expect(JSON.parse((kept[0] as { provision: string }).provision)).toEqual(PROOF);
    expect(JSON.stringify(kept).toLowerCase()).not.toContain('example.org');
  });

  it('answers a kept agent key from the cache, without calling the joining service', async () => {
    const first = await join();
    calls = [];
    answer = () => {
      throw new Error('the joining service must not be called');
    };
    const again = await join();
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    expect(calls).toHaveLength(0);
  });

  it('answers 409 agent-already-joined for a key kept for another identity, without calling upstream', async () => {
    await provisioned(AGENT(1), DID_B);
    const res = await join();
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('agent-already-joined');
    expect(calls).toHaveLength(0);
  });

  it('answers 409 agent-limit at MAX_AGENTS_PER_IDENTITY (default 3) provisioned keys, and still serves the kept ones', async () => {
    for (const n of [1, 2, 3]) await provisioned(AGENT(n), DID_A);
    await provisioned(AGENT(9), DID_B); // another identity's keys do not count
    const res = await join({ agentKey: AGENT(4) });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('agent-limit');
    expect(calls).toHaveLength(0);

    const kept = await join({ agentKey: AGENT(2) });
    expect(kept.status).toBe(200);
    expect(kept.body).toEqual({ membrane_proofs: { unyt: `kept-${AGENT(2)}` } });
  });

  it('takes MAX_AGENTS_PER_IDENTITY from the env, and refuses one that is not a whole number', async () => {
    await provisioned(AGENT(1), DID_A);
    const one = await join({ agentKey: AGENT(2) }, { useEnv: { ...configured, MAX_AGENTS_PER_IDENTITY: '1' } });
    expect(one.body.error.code).toBe('agent-limit');
    const bad = await join({ agentKey: AGENT(2) }, { useEnv: { ...configured, MAX_AGENTS_PER_IDENTITY: 'three' } });
    expect(bad.status).toBe(503);
    expect(bad.body.error.code).toBe('joining-unconfigured');
    expect(calls).toHaveLength(0);
  });

  it('maps upstream 409 agent_already_joined to 409 agent-already-joined, and keeps nothing', async () => {
    answer = () => Response.json({ error: { code: 'agent_already_joined', message: 'taken' } }, { status: 409 });
    const res = await join();
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('agent-already-joined');
    expect(await rows()).toHaveLength(0);
  });

  it('answers 502 joining-failed with the upstream code and status, never the address or the key', async () => {
    answer = () =>
      Response.json({ error: { code: 'claim_not_allowed', message: `bad ${EMAIL} ${API_KEY}` } }, { status: 422 });
    const res = await join();
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('joining-failed');
    expect(res.body.error.message).toContain('claim_not_allowed');
    expect(res.body.error.message).toContain('422');
    expect(res.text).not.toContain(EMAIL);
    expect(res.text).not.toContain(API_KEY);
    expect(await rows()).toHaveLength(0);
  });

  it('answers 502 joining-failed for another upstream 409, a join that is not ready, or no answer, and keeps nothing', async () => {
    const cases: Array<[(call: Call) => Response, string]> = [
      [() => Response.json({ error: { code: 'conflict' } }, { status: 409 }), 'conflict (HTTP 409)'],
      [() => Response.json({ status: 'pending', session: 's' }), 'status-pending'],
      [() => { throw new TypeError('network'); }, 'network-error'],
    ];
    for (const [respond, message] of cases) {
      answer = respond;
      const res = await join();
      expect(res.status, message).toBe(502);
      expect(res.body.error.code).toBe('joining-failed');
      expect(res.body.error.message).toContain(message);
      expect(await rows()).toHaveLength(0);
    }
  });

  it('answers 502 joining-failed for a provision error or an empty provision, and keeps the session', async () => {
    const cases: Array<[Response, string]> = [
      [new Response('down', { status: 500 }), 'provision_failed (HTTP 500)'],
      [Response.json({ roles: {} }), 'empty-provision'],
    ];
    for (const [provision, message] of cases) {
      await testEnv.DB.prepare('DELETE FROM unyt_agents').run();
      answer = (call) => (call.method === 'GET' ? provision : joiningService(call));
      const res = await join();
      expect(res.status, message).toBe(502);
      expect(res.body.error.code).toBe('joining-failed');
      expect(res.body.error.message).toContain(message);
      expect(await rows()).toEqual([
        { agent_key: AGENT(1), did: DID_A, session: 'sess/1', provision: null, created_at: expect.any(Number) },
      ]);
    }
  });

  it('after a failed provision, a second request gets the proof with no second join', async () => {
    answer = (call) => (call.method === 'GET' ? new Response('down', { status: 500 }) : joiningService(call));
    expect((await join()).status).toBe(502);
    expect(calls.map((call) => call.method)).toEqual(['POST', 'GET']);

    calls = [];
    answer = joiningService;
    const again = await join();
    expect(again.status).toBe(200);
    expect(again.body).toEqual(PROOF);
    expect(calls.map((call) => call.url)).toEqual(['https://joining.example/v1/join/sess%2F1/provision']);
    expect(JSON.parse((await rows())[0]!.provision as string)).toEqual(PROOF);
  });

  it('a failed join deletes its reservation: the cap slot is free again', async () => {
    const useEnv = { ...configured, MAX_AGENTS_PER_IDENTITY: '1' };
    answer = () => Response.json({ error: { code: 'claim_not_allowed' } }, { status: 422 });
    expect((await join({ agentKey: AGENT(1) }, { useEnv })).status).toBe(502);
    expect(await rows()).toHaveLength(0);

    answer = joiningService;
    const next = await join({ agentKey: AGENT(2) }, { useEnv });
    expect(next.status).toBe(200);
    expect(await rows()).toMatchObject([{ agent_key: AGENT(2), did: DID_A }]);
  });

  it('joins a key whose reservation has no session (a request that ended before the join answered)', async () => {
    await testEnv.DB.prepare('INSERT INTO unyt_agents (agent_key, did, created_at) VALUES (?, ?, ?)')
      .bind(AGENT(1), DID_A, Date.now())
      .run();
    const res = await join();
    expect(res.status).toBe(200);
    expect(calls.map((call) => call.method)).toEqual(['POST', 'GET']);
    expect(await rows()).toHaveLength(1);
  });

  it('counts reserved and joined keys toward the cap', async () => {
    await testEnv.DB.batch([
      testEnv.DB.prepare('INSERT INTO unyt_agents (agent_key, did, created_at) VALUES (?, ?, ?)').bind(AGENT(1), DID_A, 1),
      testEnv.DB.prepare('INSERT INTO unyt_agents (agent_key, did, session, created_at) VALUES (?, ?, ?, ?)').bind(AGENT(2), DID_A, 's', 1),
    ]);
    await provisioned(AGENT(3), DID_A);
    const res = await join({ agentKey: AGENT(4) });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('agent-limit');
    expect(calls).toHaveLength(0);
  });

  it('holds the cap for parallel requests for new keys', async () => {
    const results = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => join({ agentKey: AGENT(n) })));
    const statuses = results.map((res) => res.status).sort();
    expect(statuses).toEqual([200, 200, 200, 409, 409, 409]);
    expect(results.filter((res) => res.status === 409).every((res) => res.body.error.code === 'agent-limit')).toBe(true);
    expect(await rows()).toHaveLength(3);
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(3);
  });

  it('answers 413 body-too-large for a body over 16 KB, before the membrane, and takes one of exactly 16 KB', async () => {
    const sized = (bytes: number) => {
      const body = { agentKey: AGENT(1), email: EMAIL, did: DID_A, audience: ORIGIN, issuedAt: NOW, pad: '' };
      body.pad = 'x'.repeat(bytes - JSON.stringify(body).length);
      return JSON.stringify(body);
    };
    const over = await join({}, { header: null, body: sized(MAX_JOIN_BODY_BYTES + 1) });
    expect(over.status).toBe(413);
    expect(over.body.error.code).toBe('body-too-large');
    expect(over.body.correlationId).toBeDefined();

    // Without a Content-Length the limit counts the bytes of the stream.
    const stream = new Blob([sized(MAX_JOIN_BODY_BYTES + 1)]).stream();
    const ctx = createExecutionContext();
    const streamed = await app.request(URL_JOIN, { method: 'POST', body: stream, duplex: 'half' } as RequestInit, configured, ctx);
    await waitOnExecutionContext(ctx);
    expect(streamed.status).toBe(413);
    expect(((await streamed.json()) as { error: { code: string } }).error.code).toBe('body-too-large');

    expect((await join({}, { body: sized(MAX_JOIN_BODY_BYTES) })).status).toBe(200);
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
  });

  it('answers 503 joining-unconfigured, naming what is missing, before any upstream call', async () => {
    const res = await join({}, { useEnv: { ...configured, JOINING_SERVICE_URL: '', JOINING_SERVICE_API_KEY: undefined } });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('joining-unconfigured');
    expect(res.body.error.message).toBe('not configured: JOINING_SERVICE_URL, JOINING_SERVICE_API_KEY');
    expect(calls).toHaveLength(0);
  });

  it('answers 503 joining-unconfigured without a usable VOUCH_SECRET', async () => {
    const res = await join({}, { useEnv: { ...configured, VOUCH_SECRET: 'short' } });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('joining-unconfigured');
  });

  it('limits each identity to 20 requests an hour', async () => {
    for (let i = 0; i < 20; i++) expect((await join()).status).toBe(200);
    const limited = await join();
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
  });
});

describe('parseProvision', () => {
  it('reads the legacy membrane_proofs shape', () => {
    expect(parseProvision({ membrane_proofs: { dna1: 'p1', bad: 3 }, linker_urls: ['wss://l'] })).toEqual({
      membrane_proofs: { dna1: 'p1' },
      linker_urls: ['wss://l'],
    });
  });

  it('reads roles, and keeps a legacy proof over a role proof of the same name', () => {
    expect(
      parseProvision({
        membrane_proofs: { unyt: 'legacy' },
        roles: { unyt: { membrane_proof: 'role' }, other: { membrane_proof: 'p2', dna_modifiers: { network_seed: 's' } }, junk: 1 },
      }),
    ).toEqual({
      membrane_proofs: { unyt: 'legacy', other: 'p2' },
      roles: { unyt: { membrane_proof: 'role' }, other: { membrane_proof: 'p2', dna_modifiers: { network_seed: 's' } } },
    });
  });

  it('answers empty proofs for a body that is not a provision', () => {
    expect(parseProvision(null)).toEqual({ membrane_proofs: {} });
    expect(parseProvision({ linker_urls: [1] })).toEqual({ membrane_proofs: {} });
  });
});

describe('the deployed wiring (worker.fetch)', () => {
  it('mounts the route at /api/unyt/join, behind the membrane', async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(URL_JOIN, { method: 'POST', body: '{}' }), configured, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('membrane-required');
  });

  it('describes the route in /api/openapi.json', async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request('https://coasys.id/api/openapi.json'), configured, ctx);
    const doc = (await res.json()) as {
      paths: Record<string, { post?: { parameters?: Array<{ name: string; in: string }> } }>;
      components: { schemas: Record<string, { required?: string[] }> };
    };
    const post = doc.paths['/api/unyt/join']?.post;
    expect(post).toBeDefined();
    expect(post!.parameters).toContainEqual(expect.objectContaining({ name: 'x-unyt-agent-signature', in: 'header' }));
    expect(doc.components.schemas.UnytJoinBody?.required?.sort()).toEqual(['agentKey', 'audience', 'did', 'email', 'issuedAt']);
  });
});

describe('the Unyt settings of each environment (vars are not inherited by [env.*])', () => {
  const vars = (name: string) => {
    const start = wrangler.indexOf(`[env.${name}.vars]`);
    const next = wrangler.indexOf('\n[', start + 1);
    return wrangler.slice(start, next === -1 ? undefined : next).split('\n');
  };
  const STORE_KEYS: Record<string, string> = {
    dev: 'z6Mkgy6ktQoSb5o5gmCs2Z9Pbd5nADKiAb2iQnjg1SV1e166', // ad4m seeds/development.json
    staging: 'z6MkqKssg6vN33QzZxxa2uAoFk7QCtoHgCtYk6QJDSeKobBN', // ad4m seeds/staging.json
    production: '', // ad4m seeds/production.json has none yet
  };
  it.each(Object.keys(STORE_KEYS))('%s', (name) => {
    const lines = vars(name);
    expect(lines).toContain(`STORE_KEYS = "${STORE_KEYS[name]}"`);
    expect(lines).toContain('MAX_AGENTS_PER_IDENTITY = "3"');
    expect(lines.some((l) => l.startsWith('JOINING_SERVICE_URL ='))).toBe(true);
    expect(lines.some((l) => l.startsWith('JOINING_SERVICE_PARTNER_ID ='))).toBe(true);
    expect(lines.some((l) => l.startsWith('JOINING_SERVICE_API_KEY'))).toBe(false);
  });
});
