import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, beforeEach } from 'vitest';
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { getClientIp, rateLimit, resetRateLimitCounters } from './rate-limit';
import { errorHandler } from './error-handler';

function makeApp(max: number, windowSeconds: number) {
  const app = new Hono<AppEnv>();
  app.onError(errorHandler);
  app.use(
    '/test',
    rateLimit({
      max,
      windowSeconds,
      keyFn: (c) => c.req.header('X-Test-Key') ?? 'default',
    }),
  );
  app.get('/test', (c) => c.json({ ok: true }));
  app.get('/ip', (c) => c.json({ ip: getClientIp(c) }));
  return app;
}

async function call(app: Hono<AppEnv>, path: string, headers: Record<string, string> = {}) {
  const ctx = createExecutionContext();
  const res = await app.fetch(new Request(`http://localhost${path}`, { headers }), env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

const hit = (app: Hono<AppEnv>, key: string) => call(app, '/test', { 'X-Test-Key': key });

beforeEach(() => resetRateLimitCounters());

describe('rateLimit', () => {
  it('allows requests up to the limit and rejects the next', async () => {
    const app = makeApp(2, 60);
    expect((await hit(app, 'a')).status).toBe(200);
    expect((await hit(app, 'a')).status).toBe(200);
    const res = await hit(app, 'a');
    expect(res.status).toBe(429);
    const body = (await res.json()) as any;
    expect(body.error.code).toBe('RATE_LIMITED');
  });

  it('counts keys independently', async () => {
    const app = makeApp(1, 60);
    expect((await hit(app, 'a')).status).toBe(200);
    expect((await hit(app, 'b')).status).toBe(200);
    expect((await hit(app, 'a')).status).toBe(429);
  });

  it('sends Retry-After within the window', async () => {
    const app = makeApp(1, 120);
    await hit(app, 'a');
    const res = await hit(app, 'a');
    const retryAfter = Number(res.headers.get('Retry-After'));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(120);
  });

  it('starts a new window once the old one expires', async () => {
    const app = makeApp(1, 1);
    expect((await hit(app, 'a')).status).toBe(200);
    expect((await hit(app, 'a')).status).toBe(429);
    await new Promise((r) => setTimeout(r, 1100));
    expect((await hit(app, 'a')).status).toBe(200);
  });

  it('resetRateLimitCounters clears the counts', async () => {
    const app = makeApp(1, 60);
    await hit(app, 'a');
    resetRateLimitCounters();
    expect((await hit(app, 'a')).status).toBe(200);
  });
});

describe('getClientIp', () => {
  const app = makeApp(1, 60);
  const ipOf = async (headers: Record<string, string>) =>
    ((await (await call(app, '/ip', headers)).json()) as any).ip;

  it('uses CF-Connecting-IP when present', async () => {
    expect(await ipOf({ 'CF-Connecting-IP': '1.2.3.4', 'X-Forwarded-For': '9.9.9.9' })).toBe('1.2.3.4');
  });

  it('prefers X-Forwarded-For over a loopback CF-Connecting-IP', async () => {
    expect(await ipOf({ 'CF-Connecting-IP': '127.0.0.1', 'X-Forwarded-For': '5.6.7.8, 10.0.0.1' })).toBe('5.6.7.8');
  });

  it('falls back to the loopback CF-Connecting-IP, then "unknown"', async () => {
    expect(await ipOf({ 'CF-Connecting-IP': '127.0.0.1' })).toBe('127.0.0.1');
    expect(await ipOf({ 'CF-Connecting-IP': '::1' })).toBe('0:0:0:0::/64');
    expect(await ipOf({})).toBe('unknown');
  });

  // An ISP or a cloud host hands one client a whole /64: counted per address, it would have 2^64 keys.
  it('counts an IPv6 client by its /64, however the address is written', async () => {
    const key = '2001:db8:1:2::/64';
    expect(await ipOf({ 'CF-Connecting-IP': '2001:db8:1:2::1' })).toBe(key);
    expect(await ipOf({ 'CF-Connecting-IP': '2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd' })).toBe(key);
    expect(await ipOf({ 'CF-Connecting-IP': '2001:DB8:1:2:FFFF::' })).toBe(key);
    expect(await ipOf({ 'CF-Connecting-IP': '2001:db8:1:3::1' })).toBe('2001:db8:1:3::/64');
    expect(await ipOf({ 'CF-Connecting-IP': '2001:db8::1:2:3:4' })).toBe('2001:db8:0:0::/64');
  });

  it('counts an IPv4-mapped IPv6 address as its IPv4 address', async () => {
    expect(await ipOf({ 'CF-Connecting-IP': '::ffff:1.2.3.4' })).toBe('1.2.3.4');
  });

  it('lets two addresses of one /64 share one limit', async () => {
    const limited = new Hono<AppEnv>();
    limited.onError(errorHandler);
    limited.use('/test', rateLimit({ max: 1, windowSeconds: 60, keyFn: (c) => `t:${getClientIp(c)}` }));
    limited.get('/test', (c) => c.json({ ok: true }));
    expect((await call(limited, '/test', { 'CF-Connecting-IP': '2001:db8:1:2::1' })).status).toBe(200);
    expect((await call(limited, '/test', { 'CF-Connecting-IP': '2001:db8:1:2::2' })).status).toBe(429);
  });
});
