import { createMiddleware } from 'hono/factory';
import type { Context } from 'hono';
import type { AppEnv } from '../env';
import { RateLimitError } from '../lib/errors';

interface RateLimitConfig {
  /** Maximum requests within the window. */
  max: number;
  /** Window duration in seconds. */
  windowSeconds: number;
  /** Key function: what to count against. */
  keyFn: (c: Context<AppEnv>) => string;
}

/**
 * Per-isolate fixed-window rate limiter.
 *
 * Counts live in a module-scoped Map, so each Worker isolate counts on its
 * own. For a limit that holds across isolates, move the counter to a
 * Durable Object or KV.
 */
const counters = new Map<string, { count: number; resetAt: number }>();

/** Clear all counters. Use in test setup. */
export function resetRateLimitCounters(): void {
  counters.clear();
}

function checkLimit(key: string, max: number, windowSeconds: number): void {
  const now = Date.now();
  const entry = counters.get(key);

  if (!entry || entry.resetAt <= now) {
    counters.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
    return;
  }

  entry.count++;
  if (entry.count > max) {
    throw new RateLimitError(Math.ceil((entry.resetAt - now) / 1000));
  }
}

// Evict expired entries at most once a minute to bound memory.
let lastEviction = 0;
function evictExpired() {
  const now = Date.now();
  if (now - lastEviction < 60_000) return;
  lastEviction = now;
  for (const [key, entry] of counters) {
    if (entry.resetAt <= now) counters.delete(key);
  }
}

export function rateLimit(config: RateLimitConfig) {
  return createMiddleware<AppEnv>(async (c, next) => {
    evictExpired();
    checkLimit(config.keyFn(c), config.max, config.windowSeconds);
    await next();
  });
}

/** Client IP: CF-Connecting-IP, then X-Forwarded-For, then 'unknown'. */
export function getClientIp(c: Context): string {
  const cfIp = c.req.header('CF-Connecting-IP');
  // Behind Cloudflare, CF-Connecting-IP is the real client IP. In wrangler
  // dev, workerd sets it to loopback, so skip that and let X-Forwarded-For
  // (useful for local tests) take precedence.
  if (cfIp && !cfIp.startsWith('127.') && cfIp !== '::1') {
    return cfIp;
  }
  return (
    c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() ??
    cfIp ??
    'unknown'
  );
}
