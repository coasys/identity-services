import { env as testEnv } from 'cloudflare:test';
import type { Env } from '../env';
import type { AllowListEntry } from './allowlist';
import type { IndexDeps } from './deps';
import { getIndexDid } from './deps';
import { multikeyToDidKey } from './encoding';
import { base58Encode, encodeEd25519Multikey, signingBytes } from '../vouch/note';
import type { JsonValue } from '../vouch/note';
import { createIndexRoutes } from './routes';
import type { KeyStatement } from './signin';
import { errorHandler } from '../middleware/error-handler';
import { resetRateLimitCounters } from '../middleware/rate-limit';
import { createOpenAPIApp } from '../openapi';

const INDEX_TABLES = ['index_challenges', 'index_sessions', 'listing_events', 'listings'];

/** Empty the hosting index tables (the test D1 is built once per file from migrations/). */
export async function resetIndexTables(): Promise<void> {
  await testEnv.DB.batch(INDEX_TABLES.map((t) => testEnv.DB.prepare(`DELETE FROM ${t}`)));
}

export const BASE = 'http://localhost/v1/index';
export const START = 1_800_000_000;

export interface Signer {
  multikey: string;
  did: string;
  sign(domain: string, value: Record<string, JsonValue>): Promise<string>;
  /** Sign exactly these bytes (no domain added). */
  signRaw(bytes: Uint8Array): Promise<string>;
}

export async function makeSigner(): Promise<Signer> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  const multikey = encodeEd25519Multikey(raw);
  const signRaw = async (bytes: Uint8Array) =>
    `z${base58Encode(new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, new Uint8Array(bytes))))}`;
  return {
    multikey,
    did: multikeyToDidKey(multikey),
    signRaw,
    sign: (domain, value) => signRaw(signingBytes(domain, value)),
  };
}

export const SCID = 'did:scid:coasys:1:operatorone0001';
export const SCID_B = 'did:scid:coasys:1:operatortwo0002';

export function entry(over: Partial<AllowListEntry> = {}): AllowListEntry {
  return {
    scid: SCID,
    label: 'Test operator',
    runByCoasys: false,
    maxListings: 2,
    approvalRef: 'identity-services#1',
    approvedOn: '2026-11-01',
    ...over,
  };
}

interface KeyRecord {
  scid: string;
  revoked?: number | null;
  expires?: number | null;
  bot?: unknown;
  paused?: boolean;
}

type HostAnswer = { status?: number; body?: unknown } | 'down';

/** A fake shared store, fake hosts and a clock, behind the `fetch` the index uses. */
export class World {
  now = START;
  storeDown = false;
  keys = new Map<string, KeyRecord>();
  hosts = new Map<string, HostAnswer>();
  storeCalls = 0;
  allowList: AllowListEntry[] = [];
  store!: Signer;
  env!: Env;

  static async create(): Promise<World> {
    const w = new World();
    w.store = await makeSigner();
    w.env = { ...(testEnv as unknown as Env), STORE_HEAD_KEYS: w.store.multikey };
    resetRateLimitCounters();
    return w;
  }

  deps: IndexDeps = {
    now: () => this.now,
    allowList: [],
    fetch: ((input: RequestInfo | URL, init?: RequestInit) => this.handle(String(input), init)) as typeof fetch,
  };

  /** Deps whose allow list follows `world.allowList` as it changes. */
  get liveDeps(): IndexDeps {
    return { ...this.deps, allowList: this.allowList };
  }

  setKey(signer: Signer, rec: KeyRecord) {
    this.keys.set(signer.multikey, rec);
  }

  /** Answer host.info for `url` the way a healthy executor would. */
  setHost(url: string, signer: Signer, scid: string, over: Record<string, unknown> = {}) {
    this.hosts.set(`${url}/api/v1/rpc`, {
      body: {
        result: {
          name: 'Host',
          operatorDid: scid,
          executorDid: signer.did,
          runByCoasys: false,
          multiUser: true,
          signup: 'anyone',
          admitsGuests: true,
          emailCheckRequired: true,
          freeAccess: true,
          full: false,
          version: '1.0.0',
          ...over,
        },
      },
    });
  }

  private async handle(url: string, _init?: RequestInit): Promise<Response> {
    if (url.startsWith('https://store.test/v1/keys/')) {
      this.storeCalls++;
      if (this.storeDown) return new Response('down', { status: 503 });
      const multikey = decodeURIComponent(url.split('/v1/keys/')[1]!);
      const rec = this.keys.get(multikey);
      if (!rec) return new Response('{}', { status: 404 });
      const unsigned = { scid: rec.scid, seq: 3, hash: 'zHash', time: this.now, store: this.store.did };
      const sig = await this.store.sign('coasys:head', unsigned);
      return Response.json({
        did: rec.scid,
        key_id: 'd1',
        added: 1,
        revoked: rec.revoked ?? null,
        bot: rec.bot ?? null,
        expires: rec.expires ?? null,
        paused: rec.paused ?? false,
        head: { ...unsigned, sig },
      });
    }
    const host = this.hosts.get(url);
    if (host === undefined || host === 'down') throw new TypeError('connection refused');
    return Response.json(host.body ?? {}, { status: host.status ?? 200 });
  }

  /** The index app, wired to this world. */
  app() {
    const app = createOpenAPIApp();
    app.onError(errorHandler);
    app.route('/v1/index', createIndexRoutes(() => this.liveDeps));
    return app;
  }

  async call(method: string, path: string, opts: { token?: string; body?: unknown; origin?: string } = {}): Promise<Response> {
    const headers: Record<string, string> = {};
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.origin) headers.Origin = opts.origin;
    return this.app().fetch(
      new Request(`${BASE}${path}`, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      }),
      this.env,
    );
  }

  async statement(signer: Signer, scid: string, over: Partial<KeyStatement> = {}, challenge?: string) {
    const ch = challenge ?? ((await (await this.call('POST', '/challenge', { body: { key: signer.multikey } })).json()) as any).challenge;
    const statement: KeyStatement = {
      v: 1,
      purpose: 'login',
      scid,
      key: signer.multikey,
      executor: await getIndexDid(this.env),
      challenge: ch,
      client: { kind: 'native' },
      issuedAt: this.now,
      ...over,
    };
    return { statement, sig: await signer.sign('coasys:session', statement as unknown as Record<string, JsonValue>) };
  }

  /** Full sign-in; returns the bearer token. */
  async signIn(signer: Signer, scid: string): Promise<string> {
    const res = await this.call('POST', '/session', { body: { proof: await this.statement(signer, scid) } });
    if (res.status !== 200) throw new Error(`sign-in failed: ${res.status} ${await res.text()}`);
    return ((await res.json()) as any).token;
  }
}

export const DRAFT = {
  name: 'Riverbank',
  description: 'A host',
  location: 'Melbourne, Australia',
  url: 'https://riverbank.example.org',
  aiModels: [{ name: 'llama', kind: 'llm' }],
  rates: [{ description: 'link write', priceInHOT: 0.25, unit: 'credits' }],
};
