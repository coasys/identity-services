import { SELF } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';

describe('GET /api/health', () => {
  it('reports healthy with a connected database', async () => {
    const res = await SELF.fetch('http://localhost/api/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.status).toBe('healthy');
    expect(body.db).toBe('connected');
    expect(body.environment).toBe('development');
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
  });
});

describe('OpenAPI', () => {
  it('lists the routes', async () => {
    const res = await SELF.fetch('http://localhost/api/openapi.json');
    expect(res.status).toBe(200);
    const doc = (await res.json()) as any;
    expect(doc.openapi).toBe('3.1.0');
    expect(Object.keys(doc.paths)).toContain('/api/health');
    expect(doc.paths['/api/health'].get.responses['503']).toBeTruthy();
  });

  it('serves no reference page: no script from a CDN runs on this origin', async () => {
    const res = await SELF.fetch('http://localhost/api/docs');
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('<script');
  });
});

describe('unknown routes', () => {
  it('answer 404', async () => {
    const res = await SELF.fetch('http://localhost/nope');
    expect(res.status).toBe(404);
  });
});

describe('request bodies', () => {
  const big = JSON.stringify({ token: 't', did: 'did:x:1', pad: 'x'.repeat(1024 * 1024) });

  it('refuses a large body before any route reads it, also without a bearer', async () => {
    const res = await SELF.fetch('http://localhost/api/vouch/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: big,
    });
    expect(res.status).toBe(413);
    expect(((await res.json()) as any).error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('refuses a large body sent without a length', async () => {
    const res = await SELF.fetch('http://localhost/api/vouch/email/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: new Blob([big]).stream(),
      duplex: 'half',
    } as RequestInit);
    expect(res.status).toBe(413);
  });

  it('takes a body of the largest size a route allows', async () => {
    const res = await SELF.fetch('http://localhost/api/vouch/email/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `${'a'.repeat(64)}@example.org`, did: `did:${'é'.repeat(508)}`, code: '1'.repeat(32) }),
    });
    expect(res.status).toBe(410);
  });
});
