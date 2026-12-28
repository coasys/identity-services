import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../env';

/**
 * The origins that a browser may call a route from, in the environment variable `CORS_ORIGINS`: a
 * comma-separated list of exact origins. Only `https` origins without a path, a wildcard, a user name or a
 * port count. Anything else in the list never matches. A missing or empty list allows no origin.
 */
export function corsOrigins(value: string | undefined): string[] {
  const out: string[] = [];
  for (const raw of (value ?? '').split(',')) {
    const text = raw.trim();
    if (!text || text.includes('*')) continue;
    const url = URL.canParse(text) ? new URL(text) : undefined;
    if (!url || url.protocol !== 'https:' || url.origin !== text || url.port !== '') continue;
    out.push(url.origin);
  }
  return out;
}

/**
 * Lets a browser page of a listed origin read the answers of the routes below. It decides nothing about who
 * may do what: no route reads the origin, a request is checked by its body, its rate limit or its bearer.
 * An allowed origin is answered with itself (never `*`), `Vary: Origin`, and no `Allow-Credentials`: the
 * browser sends no cookie and no login to these routes. Only GET and POST and the header `Content-Type` are
 * offered: the operator's DELETE and the bearers stay out of a browser's reach.
 */
export const corsForListedOrigins = () =>
  createMiddleware<AppEnv>(async (c, next) => {
    const origin = c.req.header('origin');
    const allowed = origin !== undefined && corsOrigins(c.env.CORS_ORIGINS).includes(origin);
    if (allowed && c.req.method === 'OPTIONS') {
      return c.body(null, 204, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
      });
    }
    await next();
    c.res.headers.append('Vary', 'Origin');
    if (allowed) c.res.headers.set('Access-Control-Allow-Origin', origin);
  });
