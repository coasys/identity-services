import type { ErrorHandler } from 'hono';
import { AppError, RateLimitError } from '../lib/errors';
import type { AppEnv } from '../env';

export const errorHandler: ErrorHandler<AppEnv> = (err, c) => {
  const correlationId = c.get('correlationId') ?? 'unknown';

  if (err instanceof RateLimitError) {
    c.header('Retry-After', String(err.retryAfter));
    return c.json(
      {
        error: { code: err.code, message: err.message },
        correlationId,
      },
      429,
    );
  }

  if (err instanceof AppError) {
    return c.json(
      {
        error: { code: err.code, message: err.message },
        correlationId,
      },
      err.status as any,
    );
  }

  console.error(`[${correlationId}] Unhandled:`, err);
  return c.json(
    {
      error: { code: 'INTERNAL', message: 'Internal server error' },
      correlationId,
    },
    500,
  );
};
