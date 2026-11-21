import { createRoute, z } from '@hono/zod-openapi';
import { cors } from 'hono/cors';
import type { Env } from '../env';
import { NotFoundError } from '../lib/errors';
import { createOpenAPIApp } from '../openapi';
import { CONNECT_APPS, type ConnectApp } from './registry';
import { STAGING_CONNECT_APPS } from './registry.staging';

/** Browsers and executors may cache an answer this long (seconds). */
export const REGISTRY_MAX_AGE = 300;

/** The registry compiled into the running Worker: staging's only when `CONNECT_REGISTRY=staging`. */
export function registryFor(env: Env): readonly ConnectApp[] {
  return env.CONNECT_REGISTRY === 'staging' ? STAGING_CONNECT_APPS : CONNECT_APPS;
}

const AppSchema = z.object({
  appId: z.string(),
  name: z.string(),
  origins: z.array(z.string()),
  firstParty: z.boolean(),
});

const getApp = createRoute({
  method: 'get',
  path: '/apps/{appId}',
  tags: ['Connect'],
  summary: 'A registered Connect app: its exact origins and whether it is first party',
  request: { params: z.object({ appId: z.string().min(1).max(64) }) },
  responses: {
    200: { content: { 'application/json': { schema: AppSchema } }, description: 'The app' },
  },
});

/** The Connect route group (identity slice 4.A), mounted at /v1/connect. Public; any origin may read it. */
export function createConnectRoutes() {
  const app = createOpenAPIApp();
  app.use('/apps/*', cors({ origin: '*', allowMethods: ['GET', 'OPTIONS'], maxAge: 86400 }));
  app.openapi(getApp, (c) => {
    const found = registryFor(c.env).find((a) => a.appId === c.req.valid('param').appId);
    if (!found) throw new NotFoundError('Connect app');
    c.header('Cache-Control', `public, max-age=${REGISTRY_MAX_AGE}`);
    return c.json(found, 200);
  });
  return app;
}
