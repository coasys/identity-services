import { createRoute, z } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import { purgeCaptcha } from './captcha/check';
import { captchaPageHost } from './captcha/page';
import { getDb } from './db';
import { errorHandler } from './middleware/error-handler';
import { corsForListedOrigins } from './middleware/cors';
import { loggerMiddleware } from './middleware/logger';
import { createOpenAPIApp } from './openapi';
import { createUnytRoutes } from './unyt/routes';
import { createVouchRoutes } from './vouch/routes';
import { purgeVouching } from './vouch/service';
import type { Env } from './env';
import { sql } from 'drizzle-orm';

const app = createOpenAPIApp();

app.use('*', loggerMiddleware());
app.onError(errorHandler);

// Before any route reads a body, also before a bearer is checked. The largest body a route takes is a few KiB.
app.use(
  '*',
  bodyLimit({
    maxSize: 64 * 1024,
    onError: (c) =>
      c.json(
        {
          error: { code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large' },
          correlationId: c.get('correlationId'),
        },
        413,
      ),
  }),
);

// The captcha widget page has a host of its own, which serves nothing else.
app.use('*', captchaPageHost());

const HealthResponseSchema = z
  .object({
    status: z.enum(['healthy', 'unhealthy']),
    db: z.enum(['connected', 'error']),
    environment: z.string(),
    timestamp: z.string(),
  })
  .openapi('HealthResponse');

const healthRoute = createRoute({
  method: 'get',
  path: '/api/health',
  tags: ['Health'],
  summary: 'Health check',
  description: 'Reports whether the Worker can reach its D1 database.',
  responses: {
    200: {
      description: 'Healthy',
      content: { 'application/json': { schema: HealthResponseSchema } },
    },
    503: {
      description: 'The database is unreachable',
      content: { 'application/json': { schema: HealthResponseSchema } },
    },
  },
});

app.openapi(healthRoute, async (c) => {
  let db: 'connected' | 'error' = 'connected';
  try {
    await getDb(c.env.DB).run(sql`SELECT 1`);
  } catch (err) {
    console.error('Health check: database error', err);
    db = 'error';
  }
  const body = {
    status: db === 'connected' ? ('healthy' as const) : ('unhealthy' as const),
    db,
    environment: c.env.ENVIRONMENT,
    timestamp: new Date().toISOString(),
  };
  return db === 'connected' ? c.json(body, 200) : c.json(body, 503);
});

// Every route sits under /api: the Worker serves only that path of coasys.id, so the
// rest of the domain (the DID context under /ns, the offer page /o) stays free.
app.use('/api/vouch/*', corsForListedOrigins());
app.route('/api/vouch', createVouchRoutes());
// Server to server (the executor), behind the membrane: no CORS.
app.route('/api/unyt', createUnytRoutes());

app.doc31('/api/openapi.json', {
  openapi: '3.1.0',
  info: {
    title: 'Coasys Identity Services API',
    version: '0.1.0',
    description: 'Public services of the Coasys identity stack.',
  },
  tags: [
    { name: 'Health', description: 'Service health' },
    { name: 'Vouch', description: 'Email checks and vouching notes for identities' },
    { name: 'Unyt', description: 'The Unyt (HoloFuel) joining proof of a vouched identity' },
  ],
  servers: [
    { url: 'http://localhost:8787', description: 'Local development' },
    { url: 'https://dev.coasys.id', description: 'Development' },
    { url: 'https://staging.coasys.id', description: 'Staging' },
    { url: 'https://coasys.id', description: 'Production' },
  ],
});

export default {
  fetch: app.fetch,
  // Cron: drop expired checks, unredeemed expired tokens, old send counters and used captcha tokens.
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(purgeVouching(env));
    ctx.waitUntil(purgeCaptcha(env));
  },
};
