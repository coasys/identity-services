import { SELF } from 'cloudflare:test';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { AppEnv } from '../env';
import { corsForListedOrigins, corsOrigins } from './cors';

const APP = 'https://coasys-id.invalid';
const IOS = 'capacitor://coasys-id.invalid';

function app() {
  const a = new Hono<AppEnv>();
  a.use('*', corsForListedOrigins());
  a.post('/x', (c) => c.json({ ok: true }));
  a.delete('/x', (c) => c.json({ ok: true }));
  return a;
}
const call = (method: string, origin: string | undefined, list: string | undefined) =>
  app().request('/x', { method, headers: origin ? { Origin: origin } : {} }, { CORS_ORIGINS: list } as never);

describe('corsOrigins', () => {
  it('keeps exact https origins and drops everything else', () => {
    expect(corsOrigins(`${APP}, https://dev.coasys.id, ${IOS}`)).toEqual([APP, 'https://dev.coasys.id', IOS]);
    for (const bad of [
      '*',
      'https://*.coasys.id',
      'http://localhost',
      'https://localhost',
      'https://app.localhost',
      'capacitor://localhost',
      'capacitor://*',
      'capacitor://a.b/path',
      'capacitor://a.b:80',
      'capacitor://A.B',
      'ionic://coasys-id.invalid',
      'https://localhost:8443',
      'https://a.b/path',
      'https://u@a.b',
      'localhost',
      '',
    ]) {
      expect(corsOrigins(bad), bad).toEqual([]);
    }
    expect(corsOrigins(undefined)).toEqual([]);
  });
});

describe('corsForListedOrigins', () => {
  it('answers a listed origin with itself, Vary, and no credentials', async () => {
    const res = await call('POST', APP, APP);
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(APP);
    expect(res.headers.get('Vary')).toContain('Origin');
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull();
  });

  it('answers the iOS app origin with itself when it is listed', async () => {
    const res = await call('POST', IOS, `${APP},${IOS}`);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(IOS);
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull();
  });

  it('gives no header to an origin that is not listed, localhost included', async () => {
    for (const origin of ['https://localhost', 'capacitor://localhost', 'https://evil.example', 'http://localhost', APP + '.evil', 'capacitor://other.invalid']) {
      const res = await call('POST', origin, APP);
      expect(res.headers.get('Access-Control-Allow-Origin'), origin).toBeNull();
    }
  });

  it('allows no origin when the list is empty or unset', async () => {
    for (const list of [undefined, '', ' , ']) {
      const res = await call('POST', APP, list);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
    }
  });

  it('answers a preflight of a listed origin with GET and POST and Content-Type only', async () => {
    const res = await call('OPTIONS', APP, APP);
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(APP);
    expect(res.headers.get('Access-Control-Allow-Methods')).toBe('GET, POST, OPTIONS');
    expect(res.headers.get('Access-Control-Allow-Headers')).toBe('Content-Type');
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull();
  });

  it('does not answer a preflight of an unlisted origin', async () => {
    const res = await call('OPTIONS', 'https://localhost', APP);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});

describe('the Worker', () => {
  it('answers the listed origin on a vouch route with itself, and sends https://localhost nothing', async () => {
    const listed = await SELF.fetch('http://localhost/api/vouch/key', { headers: { Origin: APP } });
    expect(listed.headers.get('Access-Control-Allow-Origin')).toBe(APP);
    expect(listed.headers.get('Access-Control-Allow-Credentials')).toBeNull();
    const ios = await SELF.fetch('http://localhost/api/vouch/key', { headers: { Origin: IOS } });
    expect(ios.headers.get('Access-Control-Allow-Origin')).toBe(IOS);
    const local = await SELF.fetch('http://localhost/api/vouch/key', { headers: { Origin: 'https://localhost' } });
    expect(local.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(local.headers.get('Access-Control-Allow-Credentials')).toBeNull();
  });

  it('adds nothing to a route outside /api/vouch', async () => {
    const res = await SELF.fetch('http://localhost/api/health', { headers: { Origin: APP } });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});
