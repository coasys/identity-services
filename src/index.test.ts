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
