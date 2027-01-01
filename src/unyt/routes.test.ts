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
import { canonicalJson, encodeProofValue, signingBytes, vouchingKeyFromSeed, type VouchingKey } from '../vouch/note';
import { emailHmac } from '../vouch/service';
import { parseProvision, VERIFICATION_METHOD } from './joining';
import { createUnytRoutes, MAX_JOIN_BODY_BYTES } from './routes';

// ── Fixtures ───────────────────────────────────────────────────────

const testEnv = env as unknown as Env;
const NOW = 1_800_000_000; // unix seconds, the membrane's clock
const AUD = 'coasys.id';
const URL_JOIN = `https://${AUD}/api/unyt/join`;
const EMAIL = 'Person@Example.org';
const API_KEY = 'test-partner-api-key';
const AGENT = (n: number) => `uhCAk${String(n).padStart(48, 'A')}`;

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
  configured = {
    ...testEnv,
    STORE_KEYS: ` ${store.multikey} `,
    JOINING_SERVICE_URL: 'https://joining.example/',
    JOINING_SERVICE_PARTNER_ID: 'coasys',
    JOINING_SERVICE_API_KEY: API_KEY,
  };
});

function base64Url(text: string): string {
  let binary = '';
  for (const byte of encoder.encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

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

interface JoinOptions extends MembraneOptions {
  header?: string | null;
  body?: string;
  useEnv?: Env;
  url?: string;
}

/** POST /api/unyt/join with a membrane signed for exactly the body sent (unless a test says otherwise). */
async function join(input: { agentKey?: string; email?: string } = {}, options: JoinOptions = {}) {
  const body = options.body ?? JSON.stringify({ agentKey: input.agentKey ?? AGENT(1), email: input.email ?? EMAIL });
  const header = options.header === undefined ? await membrane(body, options) : options.header;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (header !== null) headers['X-Coasys-Membrane'] = header;
  const ctx = createExecutionContext();
  const res = await app.request(options.url ?? URL_JOIN, { method: 'POST', headers, body }, options.useEnv ?? configured, ctx);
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
    const signed = JSON.stringify({ agentKey: AGENT(1), email: EMAIL });
    const res = await join({}, { header: await membrane(signed), body: JSON.stringify({ agentKey: AGENT(2), email: EMAIL }) });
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

  it('answers 400 for a signed body that is not {agentKey, email}', async () => {
    const res = await join({ agentKey: 'not-a-key' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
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
      const body = { agentKey: AGENT(1), email: EMAIL, pad: '' };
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
    const doc = (await res.json()) as { paths: Record<string, Record<string, unknown>> };
    expect(doc.paths['/api/unyt/join']?.post).toBeDefined();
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

// ── The dev universe's own signer (JOINING_MODE=self) ──────────────

describe('POST /api/unyt/join: JOINING_MODE=self (the dev signer)', () => {
  const SELF_SIGNER = 'uhCAk6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iycnBzo';
  const self = (over: Partial<Env> = {}): Env =>
    ({
      ...configured,
      ENVIRONMENT: 'dev',
      JOINING_MODE: 'self',
      JOINING_SERVICE_URL: '',
      JOINING_SERVICE_PARTNER_ID: '',
      JOINING_SERVICE_API_KEY: undefined,
      UNYT_SIGNER_KEY: '07'.repeat(32),
      UNYT_SIGNER: SELF_SIGNER,
      UNYT_DNA_HASH: 'uhC0keZucLe8jiXyxUiQ_yumv80Scvu02U-YKWVxqOEl-m_StzoG1',
      UNYT_NETWORK_SEED: 'coasys-dev-hf-1',
      UNYT_PROGENITOR: 'uhCAkRaI6Ncw-eT3g2egvADdzC2DYELcuJmdKN2nIqgR_MVVPXFib',
      ...over,
    }) as Env;
  // A real agent key (the checksum is not checked here, the shape is).
  const KEY = (n: number) => AGENT(n);

  beforeEach(() => vouch(EMAIL, DID_A));

  it('signs the proof itself: no call to a joining service, the dev signer in the answer', async () => {
    const res = await join({ agentKey: KEY(1) }, { useEnv: self() });
    expect(res.status).toBe(200);
    expect(calls).toEqual([]);
    expect(Object.keys(res.body.membrane_proofs)).toEqual(['alliance']);
    expect(res.body.roles.alliance.membrane_proof).toBe(res.body.membrane_proofs.alliance);
    expect(res.body.roles.alliance.dna_modifiers.properties.joining_server_signer).toBe(SELF_SIGNER);
    expect(res.text).not.toContain('0707');
  });

  const proofOf = (res: { body: { roles: { alliance: { membrane_proof: string } } } }) =>
    Uint8Array.from(atob(res.body.roles.alliance.membrane_proof), (ch) => ch.charCodeAt(0));
  const dnaBytes = (hash: string) => Uint8Array.from(atob(hash.slice(1).replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
  const holds = (haystack: Uint8Array, needle: Uint8Array) =>
    haystack.some((_, i) => needle.every((b, j) => haystack[i + j] === b));

  it('keeps only the place of the key under the cap and signs again at each request', async () => {
    const first = await join({ agentKey: KEY(1) }, { useEnv: self() });
    const again = await join({ agentKey: KEY(1) }, { useEnv: self() });
    expect(again.status).toBe(200);
    expect(again.body.roles.alliance.membrane_proof).not.toBe(first.body.roles.alliance.membrane_proof);
    expect((await rows()).map((r) => [r.agent_key, r.provision, r.session])).toEqual([[KEY(1), null, null]]);
    expect((await join({ agentKey: KEY(2) }, { useEnv: self() })).status).toBe(200);
    expect((await join({ agentKey: KEY(3) }, { useEnv: self() })).status).toBe(200);
    const over = await join({ agentKey: KEY(4) }, { useEnv: self() });
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('agent-limit');
    expect((await join({ agentKey: KEY(1) }, { useEnv: self() })).status).toBe(200);
  });

  it('gives a proof for the new DNA hash to a key that joined before it changed', async () => {
    const before = self();
    const after = self({ UNYT_DNA_HASH: `uhC0k${'B'.repeat(48)}` });
    const first = await join({ agentKey: KEY(1) }, { useEnv: before });
    expect(holds(proofOf(first), dnaBytes(before.UNYT_DNA_HASH!))).toBe(true);
    const second = await join({ agentKey: KEY(1) }, { useEnv: after });
    expect(second.status).toBe(200);
    expect(holds(proofOf(second), dnaBytes(after.UNYT_DNA_HASH!))).toBe(true);
    expect(holds(proofOf(second), dnaBytes(before.UNYT_DNA_HASH!))).toBe(false);
  });

  it('signs for itself a key kept from the joining service, and the joining service ignores a key of this signer', async () => {
    await provisioned(KEY(1), DID_A);
    const signed = await join({ agentKey: KEY(1) }, { useEnv: self() });
    expect(signed.status).toBe(200);
    expect(signed.body.roles.alliance.dna_modifiers.properties.joining_server_signer).toBe(SELF_SIGNER);
    expect(signed.text).not.toContain('kept-');
    // A key that only held its place in self mode joins through the service when the mode is off.
    await join({ agentKey: KEY(2) }, { useEnv: self() });
    calls = [];
    const service = await join({ agentKey: KEY(2) });
    expect(service.status).toBe(200);
    expect(service.body).toEqual(PROOF);
    expect(calls).toHaveLength(2);
  });

  it('keeps a place that was there before when a signing fails, and frees one this request took', async () => {
    await join({ agentKey: KEY(1) }, { useEnv: self() });
    const failing = self({ UNYT_SIGNER_KEY: '08'.repeat(32) });
    expect((await join({ agentKey: KEY(1) }, { useEnv: failing })).status).toBe(503);
    expect((await rows()).map((r) => r.agent_key)).toEqual([KEY(1)]);
    expect((await join({ agentKey: KEY(2) }, { useEnv: failing })).status).toBe(503);
    expect((await rows()).map((r) => r.agent_key)).toEqual([KEY(1)]);
  });

  it('still checks the membrane, the vouch and the key of another identity', async () => {
    expect((await join({}, { useEnv: self(), header: null })).status).toBe(401);
    expect((await join({ email: 'nobody@example.org' }, { useEnv: self() })).body.error.code).toBe('email-not-vouched');
    await vouch('bob@example.org', DID_B);
    await join({ agentKey: KEY(1) }, { useEnv: self() });
    const taken = await join({ agentKey: KEY(1), email: 'bob@example.org' }, { useEnv: self(), did: DID_B });
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe('agent-already-joined');
  });

  it.each(['production', 'development-x', '', 'prod'])('refuses the mode in the environment %j: nothing is signed or kept', async (environment) => {
    const res = await join({ agentKey: KEY(1) }, { useEnv: self({ ENVIRONMENT: environment }) });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('joining-mode-refused');
    expect(res.text).not.toContain('membrane_proof');
    expect(calls).toEqual([]);
    expect(await rows()).toEqual([]);
  });

  it('refuses it in production even when a proof for the key is already kept', async () => {
    await join({ agentKey: KEY(1) }, { useEnv: self() });
    const res = await join({ agentKey: KEY(1) }, { useEnv: self({ ENVIRONMENT: 'production' }) });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('joining-mode-refused');
  });

  it('is ready for staging: signs there once a person has set the staging values, and says what is missing before', async () => {
    const unset = { UNYT_SIGNER_KEY: undefined, UNYT_SIGNER: undefined, UNYT_DNA_HASH: undefined, UNYT_NETWORK_SEED: undefined, UNYT_PROGENITOR: undefined };
    const missing = await join({ agentKey: KEY(1) }, { useEnv: self({ ENVIRONMENT: 'staging', ...unset }) });
    expect(missing.status).toBe(503);
    expect(missing.body.error.message).toBe(
      'not configured: UNYT_SIGNER_KEY, UNYT_SIGNER, UNYT_DNA_HASH, UNYT_NETWORK_SEED, UNYT_PROGENITOR',
    );
    expect((await join({ agentKey: KEY(1) }, { useEnv: self({ ENVIRONMENT: 'staging' }) })).status).toBe(200);
    expect(calls).toEqual([]);
  });

  it('answers 503 joining-unconfigured for a missing or wrong signer setting, and keeps nothing', async () => {
    const missing = await join({ agentKey: KEY(1) }, { useEnv: self({ UNYT_SIGNER_KEY: undefined }) });
    expect(missing.status).toBe(503);
    expect(missing.body.error).toMatchObject({ code: 'joining-unconfigured', message: 'not configured: UNYT_SIGNER_KEY' });
    const wrong = await join({ agentKey: KEY(1) }, { useEnv: self({ UNYT_SIGNER_KEY: '08'.repeat(32) }) });
    expect(wrong.status).toBe(503);
    expect(wrong.text).not.toContain('0808');
    expect(await rows()).toEqual([]);
  });

  it('JOINING_MODE unset is the joining service as before', async () => {
    const res = await join({ agentKey: KEY(1) }, { useEnv: { ...configured, ENVIRONMENT: 'dev' } as Env });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(2);
  });
});

describe('JOINING_MODE=self in wrangler.toml', () => {
  const section = (name: string) => {
    const start = wrangler.indexOf(`[env.${name}.vars]`);
    const next = wrangler.indexOf('\n[', start + 1);
    return wrangler.slice(start, next === -1 ? undefined : next);
  };
  it('is set in env.dev only: staging and production set no mode and no signer value', () => {
    expect(section('dev')).toContain('JOINING_MODE = "self"');
    for (const name of ['staging', 'production']) {
      expect(section(name)).not.toMatch(/JOINING_MODE|UNYT_/);
    }
    expect(wrangler.slice(0, wrangler.indexOf('[env.dev]'))).not.toContain('JOINING_MODE');
  });
  it('keeps no key in the file', () => {
    expect(wrangler).not.toMatch(/UNYT_SIGNER_KEY\s*=/);
  });
});
