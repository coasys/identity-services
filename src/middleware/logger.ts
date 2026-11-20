import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../env';

export const loggerMiddleware = () =>
  createMiddleware<AppEnv>(async (c, next) => {
    const correlationId = crypto.randomUUID();
    c.set('correlationId', correlationId);

    const start = Date.now();
    const method = c.req.method;
    const path = c.req.path;

    await next();

    const elapsed = Date.now() - start;
    const status = c.res.status;

    console.log(
      JSON.stringify({
        correlationId,
        method,
        path,
        status,
        elapsed,
        timestamp: new Date().toISOString(),
      }),
    );
  });
