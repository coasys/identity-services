import { createRoute, z } from '@hono/zod-openapi';
import { apiReference } from '@scalar/hono-api-reference';
import { getDb } from './db';
import { errorHandler } from './middleware/error-handler';
import { loggerMiddleware } from './middleware/logger';
import { createOpenAPIApp } from './openapi';
import { createConnectRoutes } from './connect/routes';
import { defaultIndexDeps } from './hosting-index/deps';
import { runHealthChecks } from './hosting-index/health';
import { createIndexRoutes } from './hosting-index/routes';
import { createVouchRoutes } from './vouch/routes';
import { purgeVouching } from './vouch/service';
import type { Env } from './env';
import { sql } from 'drizzle-orm';

const app = createOpenAPIApp();

app.use('*', loggerMiddleware());
app.onError(errorHandler);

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
  path: '/health',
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

// Feature routes are mounted here.
app.route('/v1/index', createIndexRoutes(defaultIndexDeps));
app.route('/v1/connect', createConnectRoutes());
app.route('/api/vouch', createVouchRoutes());

app.doc31('/openapi.json', {
  openapi: '3.1.0',
  info: {
    title: 'Coasys Identity Services API',
    version: '0.1.0',
    description: 'Public services of the Coasys identity stack.',
  },
  tags: [
    { name: 'Health', description: 'Service health' },
    {
      name: 'Connect',
      description: 'The Connect app registry: which origins may ask a person to connect (/v1/connect)',
    },
    {
      name: 'Hosting index',
      description:
        'Operator sign-in by device key, listings, and the host list for Coasys app origins (/v1/index)',
    },
    { name: 'Vouch', description: 'Email checks and vouching notes for identities' },
  ],
  servers: [
    { url: 'http://localhost:8787', description: 'Local development' },
    { url: 'https://api-staging.coasys.app', description: 'Staging' },
    { url: 'https://api.coasys.app', description: 'Production' },
  ],
});

app.get('/docs', apiReference({ spec: { url: '/openapi.json' }, theme: 'default' }));

export default {
  fetch: app.fetch,
  // Cron: health-check each listed host; drop expired vouching checks, unredeemed
  // expired tokens and old send counters.
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      runHealthChecks(env, defaultIndexDeps(env)).catch((err) =>
        console.error('Hosting index health run failed:', err),
      ),
    );
    ctx.waitUntil(purgeVouching(env));
  },
};
