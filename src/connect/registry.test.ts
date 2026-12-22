import { describe, expect, it } from 'vitest';
import { env as testEnv } from 'cloudflare:test';
import worker from '../index';
import { CONNECT_APPS, type ConnectApp } from './registry';
import { STAGING_CONNECT_APPS } from './registry.staging';
import { validateRegistry } from './registry-check';
import { REGISTRY_MAX_AGE, registryFor } from './routes';

const good: ConnectApp = { appId: 'demo-app', name: 'Demo', origins: ['https://demo.example'], firstParty: false };
const withOrigin = (...origins: string[]): ConnectApp => ({ ...good, origins });

describe('the real registries (this is the CI check)', () => {
  it('production registry is well formed', () => {
    expect(validateRegistry(CONNECT_APPS)).toEqual([]);
  });
  it('staging registry is well formed', () => {
    expect(validateRegistry(STAGING_CONNECT_APPS)).toEqual([]);
  });
  it('the two registries share no origin', () => {
    const prod = CONNECT_APPS.flatMap((a) => a.origins);
    expect(STAGING_CONNECT_APPS.flatMap((a) => a.origins).filter((o) => prod.includes(o))).toEqual([]);
  });
});

describe('validateRegistry', () => {
  it('accepts a good entry, with a port', () => {
    expect(validateRegistry([good, { ...good, appId: 'other', origins: ['https://localhost:8443'] }])).toEqual([]);
  });
  it.each([
    ['a wildcard', 'https://*.example', 'wildcard'],
    ['http', 'http://demo.example', 'not https'],
    ['a trailing slash', 'https://demo.example/', 'trailing slash'],
    ['a path', 'https://demo.example/app', 'not an exact origin'],
    ['a default port', 'https://demo.example:443', 'not an exact origin'],
    ['a space in the host', 'https://bad host', 'not a URL'],
  ])('refuses %s', (_n, origin, why) => {
    const problems = validateRegistry([withOrigin(origin)]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(why);
  });
  it('refuses a duplicate appId', () => {
    expect(validateRegistry([good, withOrigin('https://b.example')]).join()).toContain('duplicate appId');
  });
  it('refuses an origin held by two apps', () => {
    expect(validateRegistry([good, { ...good, appId: 'other' }]).join()).toContain('belongs to another app');
  });
  it('refuses a malformed appId, an empty name and no origins', () => {
    const problems = validateRegistry([{ ...good, appId: 'Bad Id', name: '', origins: [] }]);
    expect(problems.join()).toContain('malformed appId');
    expect(problems.join()).toContain('name missing');
    expect(problems.join()).toContain('origins must be non-empty');
  });
  it('refuses a firstParty that is not a boolean', () => {
    expect(validateRegistry([{ ...good, firstParty: 'yes' as unknown as boolean }]).join()).toContain('firstParty');
  });
});

describe('the environment split', () => {
  it('staging file only on staging', () => {
    expect(registryFor({ CONNECT_REGISTRY: 'staging' } as any)).toBe(STAGING_CONNECT_APPS);
    expect(registryFor({} as any)).toBe(CONNECT_APPS);
    expect(registryFor({ CONNECT_REGISTRY: 'production' } as any)).toBe(CONNECT_APPS);
  });
});

describe('GET /v1/connect/apps/{appId}', () => {
  const get = (path: string, vars: Record<string, string> = {}, init?: RequestInit) =>
    Promise.resolve(
      worker.fetch(new Request(`http://localhost/v1/connect/apps/${path}`, init), { ...testEnv, ...vars } as any, {} as any),
    );
  const first = CONNECT_APPS[0]!;

  it('answers a known app with its exact origins and the first-party flag', async () => {
    const res = await get(first.appId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      appId: first.appId,
      name: first.name,
      origins: first.origins,
      firstParty: true,
    });
  });
  it('can be cached for a short time and read from any origin', async () => {
    const res = await get(first.appId, {}, { headers: { Origin: 'https://anything.example' } });
    expect(res.headers.get('Cache-Control')).toBe(`public, max-age=${REGISTRY_MAX_AGE}`);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });
  it('answers 404 for an unknown app', async () => {
    const res = await get('nope');
    expect(res.status).toBe(404);
    expect(res.headers.get('Cache-Control') ?? '').not.toContain('max-age');
  });
  it('serves the staging registry on staging', async () => {
    const res = await get(first.appId, { CONNECT_REGISTRY: 'staging' });
    expect(((await res.json()) as ConnectApp).origins).toEqual(STAGING_CONNECT_APPS[0]!.origins);
  });
  it('answers a preflight for any origin', async () => {
    const res = await get(first.appId, {}, {
      method: 'OPTIONS',
      headers: { Origin: 'https://anything.example', 'Access-Control-Request-Method': 'GET' },
    });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });
});
