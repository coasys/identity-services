import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { loggerMiddleware } from '../middleware/logger';
import { errorHandler } from '../middleware/error-handler';
import { createOpenAPIApp } from '../openapi';
import { z, createRoute } from '@hono/zod-openapi';
import {
  AuthError,
  ForbiddenError,
  NotFoundError,
  RateLimitError,
  ValidationError,
} from './errors';

function makeApp(throwFn: () => never) {
  const app = new Hono<AppEnv>();
  app.use('*', loggerMiddleware());
  app.onError(errorHandler);
  app.get('/test', () => throwFn());
  return app;
}

async function call(app: Hono<AppEnv>, path = '/test', init?: RequestInit) {
  const ctx = createExecutionContext();
  const res = await app.fetch(new Request(`http://localhost${path}`, init), env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe('error handler', () => {
  const cases: [string, () => never, number, string, string?][] = [
    ['AuthError', () => { throw new AuthError(); }, 401, 'AUTH_ERROR', 'Unauthorized'],
    ['ForbiddenError', () => { throw new ForbiddenError('no access'); }, 403, 'FORBIDDEN', 'no access'],
    ['NotFoundError', () => { throw new NotFoundError('App'); }, 404, 'NOT_FOUND', 'App not found'],
    ['ValidationError', () => { throw new ValidationError('email required'); }, 400, 'VALIDATION_ERROR', 'email required'],
    ['unknown error', () => { throw new Error('kaboom'); }, 500, 'INTERNAL', 'Internal server error'],
  ];

  for (const [name, fn, status, code, message] of cases) {
    it(`maps ${name} to ${status} with the JSON shape`, async () => {
      const res = await call(makeApp(fn));
      expect(res.status).toBe(status);
      const body = (await res.json()) as any;
      expect(body.error).toEqual({ code, message });
      expect(typeof body.correlationId).toBe('string');
      expect(body.correlationId).not.toBe('unknown');
    });
  }

  it('maps RateLimitError to 429 with Retry-After', async () => {
    const res = await call(makeApp(() => { throw new RateLimitError(42); }));
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('42');
    const body = (await res.json()) as any;
    expect(body.error.code).toBe('RATE_LIMITED');
  });

  it('uses "unknown" as correlation id when the logger did not run', async () => {
    const app = new Hono<AppEnv>();
    app.onError(errorHandler);
    app.get('/test', () => { throw new Error('x'); });
    const body = (await (await call(app)).json()) as any;
    expect(body.correlationId).toBe('unknown');
  });
});

describe('createOpenAPIApp validation hook', () => {
  it('formats validation failures as { error: { code, message } }', async () => {
    const app = createOpenAPIApp();
    app.openapi(
      createRoute({
        method: 'get',
        path: '/test',
        request: { query: z.object({ n: z.string().min(2) }) },
        responses: { 200: { description: 'ok' } },
      }),
      (c) => c.json({ ok: true }, 200),
    );
    const res = await call(app as unknown as Hono<AppEnv>, '/test?n=a');
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.error.code).toBe('VALIDATION');
    expect(body.error.message).toContain('n:');
  });
});
